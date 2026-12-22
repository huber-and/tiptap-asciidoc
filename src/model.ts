/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Source-preserving AsciiDoc <-> ProseMirror JSON.
//
// The source is cut into segments along Asciidoctor's block structure (sourcemap line numbers).
// Each segment keeps its exact source: `prefix` (block attribute, anchor and title lines), `body`
// and `gap` (whatever follows until the next segment: blank lines, comments, attribute entries,
// preprocessor directives). Only segments in the supported subset become editable nodes; all
// others are opaque `asciidocRaw` islands. On serialisation an editable node that the author did
// not change emits its original source byte for byte; a changed one regenerates only its body.
// Unchanged documents therefore round-trip exactly, and edits stay local in the diff.

import { htmlToInline, matchForms, protectXrefs, wrap, inlineToAsciiDoc, type TextNode } from './inline.ts'
import { parseTable, tableCells, writeTable, type TableSource } from './table.ts'

export type SourceAttrs = {
  /** Original source lines before the body (block attributes, anchors, titles). */
  prefix: string
  body: string
  gap: string
  /** Fingerprint of the node content as parsed; a different fingerprint means "edited". */
  fingerprint: string
  /** Max line length of the original body, for wrapping regenerated paragraphs. */
  width: number
  /** Tables: cell positions and the cells' AsciiDoc as parsed, for in-place cell edits. */
  table?: TableSource & { before: string[][] }
  /** Compound blocks: the opening and closing delimiter lines, kept verbatim. */
  open?: string
  close?: string
}

export type PMNode = { type: string; attrs?: Record<string, any>; content?: PMNode[]; text?: string; marks?: any[] }

type Asciidoctor = { load (src: string, opts: Record<string, unknown>): any }

const META_LINE = /^(\[.*\]|\.[^.\s].*)\s*$/
const LIST_ITEM = /^(\*|-|\.)\s+(\S.*)$/

export function parse (asciidoctor: Asciidoctor, source: string): PMNode {
  const lines = source.split('\n')
  const doc = asciidoctor.load(source, { sourcemap: true, safe: 'secure', attributes: { 'attribute-missing': 'skip' } })

  // 1. Segment starts in document order: section titles, and top-level non-section blocks.
  const starts: Start[] = []
  const visit = (parent: any) => {
    for (const block of parent.getBlocks()) {
      const ctx = block.getContext()
      const line = block.getSourceLocation?.()?.getLineNumber?.()
      if (ctx === 'preamble') visit(block)
      else if (ctx === 'section') {
        if (line) starts.push({ line, block, kind: 'heading' })
        visit(block)
      } else if (line) starts.push({ line, block, kind: 'block' })
    }
  }
  visit(doc)
  starts.sort((a, b) => a.line - b.line)

  // 2. Cut the source. Everything before the first segment (document header) is one raw island.
  return { type: 'doc', content: cut(asciidoctor, lines, 0, lines.length, starts) }
}

type Start = { line: number; block: any; kind: 'heading' | 'block' }

/**
 * Cuts lines [from, to) into segments at `starts` (1-based source lines inside that range). Lines
 * before the first segment become one raw island.
 */
function cut (asciidoctor: Asciidoctor, lines: string[], from: number, to: number, starts: Start[]): PMNode[] {
  const nodes: PMNode[] = []
  const firstStart = starts.length ? metaStart(lines, starts[0].line - 1, from) : to
  if (firstStart > from) nodes.push(raw(lines.slice(from, firstStart).join('\n'), '', ''))
  starts.forEach((s, i) => {
    const begin = metaStart(lines, s.line - 1, from)
    const end = i + 1 < starts.length ? metaStart(lines, starts[i + 1].line - 1, from) : to
    nodes.push(segment(asciidoctor, s, lines.slice(begin, s.line - 1), lines.slice(s.line - 1, end), lines, s.line - 1))
  })
  return nodes
}

/** Index of the first metadata line (attributes, anchor, title) directly above line index `i`. */
function metaStart (lines: string[], i: number, floor = 0): number {
  let j = i
  while (j > floor && META_LINE.test(lines[j - 1]) && !/^\/\//.test(lines[j - 1])) j--
  return j
}

/** Contexts that hold other blocks between two equal delimiter lines. */
const COMPOUND: Record<string, RegExp> = {
  example: /^={4,}$/,
  sidebar: /^\*{4,}$/,
  quote: /^_{4,}$/,
  open: /^--$/,
  admonition: /^={4,}$/,
}

/**
 * A delimited compound block whose content is cut into segments like the document itself, so its
 * paragraphs, lists and tables are editable. The delimiter lines and the metadata above stay as
 * written. Accepted only if it serialises back to its exact source.
 */
function compound (asciidoctor: Asciidoctor, block: any, prefix: string, rest: string[], lines: string[], at: number): PMNode | null {
  const ctx = block.getContext()
  const delimiter = COMPOUND[ctx]
  if (!delimiter || block.content_model !== 'compound' || !delimiter.test(rest[0] ?? '')) return null
  const close = rest.indexOf(rest[0], 1)
  if (close < 0) return null
  const children: Start[] = []
  for (const b of block.getBlocks()) {
    const line = b.getSourceLocation?.()?.getLineNumber?.()
    if (!line || line - 1 <= at || line - 1 >= at + close) return null
    children.push({ line, block: b, kind: 'block' })
  }
  if (!children.length) return null
  const content = cut(asciidoctor, lines, at + 1, at + close, children)
  let end = close + 1
  const gapLines = rest.slice(end)
  const kind = ctx === 'admonition' ? String(block.getAttribute('name') ?? 'note').toUpperCase() : ctx
  const node: PMNode = {
    type: 'asciidocBlock',
    attrs: {
      kind,
      title: block.getTitle?.() ?? null,
      src: { prefix, body: '', gap: gapLines.length ? '\n' + gapLines.join('\n') : '', fingerprint: '', width: 0, open: rest[0], close: rest[close] },
    },
    content,
  }
  const expected = prefix + rest.join('\n')
  return serializeNodes([node]) === expected ? node : null
}

/** Splits `rest` into body (the block's own lines) and gap; builds the node. */
function segment (asciidoctor: Asciidoctor, s: { block: any; kind: string }, prefixLines: string[], rest: string[], lines: string[], at: number): PMNode {
  const prefix = prefixLines.length ? prefixLines.join('\n') + '\n' : ''
  if (s.kind === 'heading') {
    const m = rest[0].match(/^(={2,6})\s+(.+?)\s*$/)
    const inline = m && inlineOf(asciidoctor, m[2])
    if (m && inline) {
      return withSource({ type: 'heading', attrs: { level: m[1].length - 1 }, content: inline }, prefix, [rest[0]], rest.slice(1))
    }
    return raw(prefix + rest[0], rest.length > 1 ? '\n' + rest.slice(1).join('\n') : '', '')
  }
  const ctx = s.block.getContext()
  const box = compound(asciidoctor, s.block, prefix, rest, lines, at)
  if (box) return box
  if (ctx === 'table') {
    const close = rest.findIndex((l, i) => i > 0 && l.trim() === '|===')
    if (close > 0) {
      const tBody = rest.slice(0, close + 1)
      const parsed = parseTable(tBody, s.block, (t) => inlineOf(asciidoctor, t))
      if (parsed) {
        const node = withSource(parsed.node, prefix, tBody, rest.slice(close + 1))
        node.attrs!.src.table = { ...parsed.table, before: tableCells(parsed.node, cellText) }
        return node
      }
    }
  }
  // Body = up to the first blank line (paragraphs, simple lists); must equal what Asciidoctor read.
  let end = 0
  while (end < rest.length && rest[end].trim() !== '') end++
  const body = rest.slice(0, end)
  const gap = rest.slice(end)
  if (ctx === 'paragraph' && !s.block.getTitle() && sameLines(s.block.lines, body)) {
    const inline = inlineOf(asciidoctor, body.join('\n'))
    if (inline) return withSource({ type: 'paragraph', content: inline }, prefix, body, gap)
  }
  if (ctx === 'admonition' && s.block.content_model === 'simple' && !s.block.getTitle()) {
    const m = body[0]?.match(/^(NOTE|TIP|IMPORTANT|WARNING|CAUTION):\s+(.*)$/)
    if (m && sameLines(s.block.lines, [m[2], ...body.slice(1)])) {
      const inline = inlineOf(asciidoctor, [m[2], ...body.slice(1)].join('\n'))
      if (inline) return withSource({ type: 'admonition', attrs: { kind: m[1] }, content: inline }, prefix, body, gap)
    }
  }
  if (ctx === 'dlist' && !s.block.getTitle()) {
    const dl = parseDlist(asciidoctor, body, s.block)
    if (dl) return withSource(dl, prefix, body, gap)
  }
  if ((ctx === 'ulist' || ctx === 'olist') && !s.block.getTitle()) {
    const list = parseList(asciidoctor, body, s.block)
    if (list) return withSource(list, prefix, body, gap)
  }
  // An island keeps the whole block (delimited blocks and tables contain blank lines); only the
  // trailing blank lines become its gap.
  let last = rest.length
  while (last > 0 && rest[last - 1].trim() === '') last--
  return raw(prefix + rest.slice(0, last).join('\n'), last < rest.length ? '\n' + rest.slice(last).join('\n') : '', '')
}

const ITEM = /^(\*{1,5}|-|\.{1,5}|\d+\.)\s+(\S.*)$/

/**
 * A list whose items are text only: one line per item or wrapped continuation lines, nesting by
 * marker (Asciidoctor's rule: a marker seen before closes back to its level, a new one nests).
 * Anything else (list continuation `+`, attached blocks, attribute lines) keeps the list an island.
 */
function parseList (asciidoctor: Asciidoctor, body: string[], block: any): PMNode | null {
  type Item = { marker: string; text: string; children: Item[] }
  const root: Item = { marker: '', text: '', children: [] }
  const stack: Item[] = [root]
  const markers: string[] = []
  let current: Item | null = null
  for (const line of body) {
    const m = line.match(ITEM)
    if (m) {
      const marker = /^\d+\.$/.test(m[1]) ? 'N.' : m[1]
      const level = markers.indexOf(marker)
      if (level >= 0) {
        markers.length = level + 1
        stack.length = level + 1
      } else {
        if (current && markers.length) stack.push(current)
        else if (markers.length) return null
        markers.push(marker)
      }
      current = { marker, text: m[2], children: [] }
      stack[stack.length - 1].children.push(current)
    } else if (current && line.trim() && !/^(\+|\[|\/\/|-{4,}|\.{4,}|={4,}|\*{4,}|\|===)/.test(line.trim())) {
      current.text += ' ' + line.trim()
    } else return null
  }
  const count = (items: Item[]): number => items.reduce((n, it) => n + 1 + count(it.children), 0)
  const countAst = (b: any): number =>
    b.getItems().reduce((n: number, it: any) => {
      const nested = it.getBlocks().filter((x: any) => ['ulist', 'olist'].includes(x.getContext()))
      if (it.getBlocks().length !== nested.length) return NaN
      return n + 1 + nested.reduce((k: number, x: any) => k + countAst(x), 0)
    }, 0)
  if (count(root.children) !== countAst(block)) return null
  const toNode = (items: Item[]): PMNode | null => {
    const marker = items[0].marker
    const ordered = marker.startsWith('.') || marker === 'N.'
    const content: PMNode[] = []
    for (const it of items) {
      if (it.marker !== marker) return null
      const inline = inlineOf(asciidoctor, it.text)
      if (!inline) return null
      const li: PMNode = { type: 'listItem', content: [{ type: 'paragraph', content: inline }] }
      if (it.children.length) {
        const nested = toNode(it.children)
        if (!nested) return null
        li.content!.push(nested)
      }
      content.push(li)
    }
    return { type: ordered ? 'orderedList' : 'bulletList', attrs: { marker }, content }
  }
  return toNode(root.children)
}

const DLIST_TERM = /^(\S.*?)::(?:\s+(\S.*))?$/

/**
 * A description list of `term:: text` entries, the text on the same line or indented below.
 * Several terms per entry, nested lists, other delimiters (`:::`, `;;`) keep it an island.
 */
function parseDlist (asciidoctor: Asciidoctor, body: string[], block: any): PMNode | null {
  type Entry = { term: string; desc: string[] }
  const entries: Entry[] = []
  for (const line of body) {
    const m = !/^\s/.test(line) ? line.match(DLIST_TERM) : null
    if (m && !m[1].endsWith(':') && !m[1].includes('::')) entries.push({ term: m[1], desc: m[2] ? [m[2]] : [] })
    else if (entries.length && /^\s+\S/.test(line) && !/^\s*(\+|\*|-|\.|\d+\.)(\s|$)/.test(line)) entries[entries.length - 1].desc.push(line.trim())
    else return null
  }
  const items = block.getItems()
  if (items.length !== entries.length) return null
  const content: PMNode[] = []
  for (let i = 0; i < entries.length; i++) {
    const [terms, dd] = items[i]
    // A term without text has Opal's nil, not null, as its description.
    if (terms.length !== 1 || typeof dd?.getBlocks !== 'function' || dd.getBlocks().length || !entries[i].desc.length) return null
    const term = inlineOf(asciidoctor, entries[i].term)
    const desc = inlineOf(asciidoctor, entries[i].desc.join('\n'))
    if (!term || !desc) return null
    content.push({
      type: 'descriptionItem',
      content: [
        { type: 'descriptionTerm', content: term },
        { type: 'descriptionDetails', content: desc },
      ],
    })
  }
  return { type: 'descriptionList', content }
}

function sameLines (a: string[] | undefined, b: string[]): boolean {
  return !!a && a.length === b.length && a.every((l, i) => l === b[i])
}

/**
 * Inline content in the subset, or null. Accepted only if regenerating it gives back the source
 * (whitespace-normalised), so an edit elsewhere in the paragraph never rewrites this markup.
 */
function inlineOf (asciidoctor: Asciidoctor, text: string): TextNode[] | null {
  // Inline substitutions only (no block parsing: "1. Introduction" is a title, not a list), and
  // without typographic replacements or attribute references, which are not marks: they stay text,
  // so `'`, `--` and `{name}` survive regeneration unchanged.
  const html = inlineDoc(asciidoctor).$apply_subs(protectXrefs(text), ['specialcharacters', 'quotes', 'macros'])
  const nodes = htmlToInline(html)
  if (!nodes || !nodes.length) return null
  return matchForms(nodes, text.replace(/\s*\n\s*/g, ' ').trim()) ? nodes : null
}

const inlineDocs = new WeakMap<object, any>()
function inlineDoc (asciidoctor: Asciidoctor): any {
  let doc = inlineDocs.get(asciidoctor)
  if (!doc) inlineDocs.set(asciidoctor, (doc = asciidoctor.load('', { safe: 'secure' })))
  return doc
}

function withSource (node: PMNode, prefix: string, body: string[], gap: string[]): PMNode {
  const src: SourceAttrs = {
    prefix,
    body: body.join('\n'),
    gap: gap.length ? '\n' + gap.join('\n') : '',
    fingerprint: fingerprint(node),
    width: Math.max(40, ...body.map((l) => l.length)),
  }
  return { ...node, attrs: { ...(node.attrs ?? {}), src } }
}

function raw (sourceText: string, gap: string, _unused: string): PMNode {
  return { type: 'asciidocRaw', attrs: { source: sourceText, gap } }
}

/**
 * What the node says in AsciiDoc terms, independent of how an editor splits text nodes or which
 * default attributes it adds to marks (Tiptap adds target/rel to links, for example).
 */
export function fingerprint (node: PMNode): string {
  const inline = (n?: PMNode) => inlineToAsciiDoc(((n?.content ?? []) as TextNode[]).map(normaliseText))
  switch (node.type) {
    case 'heading':
      return JSON.stringify(['h', node.attrs?.level, inline(node)])
    case 'paragraph':
      return JSON.stringify(['p', inline(node)])
    case 'bulletList':
    case 'orderedList':
      return JSON.stringify(listLines(node, 0))
    case 'admonition':
      return JSON.stringify(['a', node.attrs?.kind, inline(node)])
    case 'descriptionList':
      return JSON.stringify(dlistLines(node))
    case 'table':
      return JSON.stringify(tableCells(node, cellText))
    default:
      return JSON.stringify(node)
  }
}

/** A table cell's text as one line of inline AsciiDoc (several paragraphs are joined). */
function cellText (cell: PMNode): string {
  return (cell.content ?? [])
    .map((p) => inlineToAsciiDoc(((p.content ?? []) as TextNode[]).map(normaliseText)))
    .filter(Boolean)
    .join(' ')
}

/** A description list as AsciiDoc lines: `term:: text`, one entry per line. */
function dlistLines (node: PMNode): string[] {
  return (node.content ?? []).map((item) => {
    const [term, desc] = item.content ?? []
    const t = inlineToAsciiDoc(((term?.content ?? []) as TextNode[]).map(normaliseText))
    const d = inlineToAsciiDoc(((desc?.content ?? []) as TextNode[]).map(normaliseText))
    return `${t}:: ${d}`
  })
}

/** A list as AsciiDoc lines; nested lists get the next marker of their kind if they have none. */
function listLines (node: PMNode, depth: number): string[] {
  const ordered = node.type === 'orderedList'
  const marker: string = node.attrs?.marker ?? (ordered ? '.'.repeat(depth + 1) : '*'.repeat(depth + 1))
  const lines: string[] = []
  ;(node.content ?? []).forEach((li, i) => {
    const [para, ...rest] = li.content ?? []
    const text = inlineToAsciiDoc(((para?.content ?? []) as TextNode[]).map(normaliseText))
    lines.push(`${marker === 'N.' ? `${i + 1}.` : marker} ${text}`)
    for (const child of rest) if (child.type === 'bulletList' || child.type === 'orderedList') lines.push(...listLines(child, depth + 1))
  })
  return lines
}

function normaliseText (t: any): TextNode {
  const marks = (t.marks ?? []).map((m: any) =>
    m.type === 'link' ? { type: 'link', attrs: { href: m.attrs?.href } }
      : m.type === 'xref' ? { type: 'xref', attrs: { target: m.attrs?.target, form: m.attrs?.form } }
        : m.attrs?.unconstrained ? { type: m.type, attrs: { unconstrained: true } } : { type: m.type })
  return marks.length ? { type: 'text', text: t.text ?? '', marks } : { type: 'text', text: t.text ?? '' }
}

/** ProseMirror JSON -> AsciiDoc. Unchanged segments are emitted verbatim. */
export function serialize (doc: PMNode): string {
  return serializeNodes(doc.content ?? [])
}

const OPEN: Record<string, string> = { example: '====', sidebar: '****', quote: '____', open: '--' }

function serializeNodes (nodes: PMNode[], inner = false): string {
  const parts: string[] = []
  // A new block needs a blank line before it (if the one before has none) and after it (unless
  // it is the last block inside a compound block, right before the closing delimiter).
  const lead = () => (parts.length && !/(^|\n)$/.test(parts[parts.length - 1]) ? '\n' : '')
  const trail = (i: number) => (inner && i === nodes.length - 1 ? '' : '\n')
  for (const [i, node] of nodes.entries()) {
    if (node.type === 'asciidocBlock') {
      // The wrapper is never regenerated: delimiters and metadata as written, the content by the
      // same rules as the document. An empty compound block keeps an empty line.
      const src: SourceAttrs | undefined = node.attrs?.src
      const kind = String(node.attrs?.kind ?? 'example')
      const open = src?.open ?? OPEN[kind] ?? '===='
      const prefix = src?.prefix ?? (OPEN[kind] ? '' : `[${kind}]\n`)
      const content = serializeNodes(node.content ?? [], true)
      parts.push(`${src ? '' : lead()}${prefix}${open}\n${content ? content + '\n' : ''}${src?.close ?? open}${src ? src.gap : trail(i)}`)
      continue
    }
    if (node.type === 'asciidocRaw') {
      parts.push(node.attrs!.source + (node.attrs!.gap ?? ''))
      continue
    }
    const src: SourceAttrs | undefined = node.attrs?.src
    if (src && fingerprint(node) === src.fingerprint) {
      parts.push(src.prefix + src.body + src.gap)
      continue
    }
    // New or edited node: regenerate the body, keep the original prefix and gap. An empty
    // paragraph has no AsciiDoc form (editors add one at the end of the document, for example).
    const body =
      node.type === 'table'
        ? src?.table
          ? writeTable(src.body.split('\n'), src.table, tableCells(node, cellText), src.table.before).join('\n')
          : writeTable(['|===', '|==='], { cells: [], shape: [], header: true }, tableCells(node, cellText), []).join('\n')
        : regenerate(node, src)
    if (!body.trim()) {
      if (src) parts.push(src.prefix.replace(/\n$/, '') + src.gap.replace(/^\n/, ''))
      continue
    }
    parts.push(src ? src.prefix + body + src.gap : lead() + body + trail(i))
  }
  return parts.join('\n')
}

function regenerate (node: PMNode, src?: SourceAttrs): string {
  const inline = (n: PMNode) => inlineToAsciiDoc(((n.content ?? []) as TextNode[]).map(normaliseText))
  const width = src?.width ?? 100
  switch (node.type) {
    case 'heading':
      return `${'='.repeat((node.attrs?.level ?? 1) + 1)} ${inline(node)}`
    case 'paragraph':
      return src ? rewrap(src.body, inline(node), width).join('\n') : wrap(inline(node), width).join('\n')
    case 'bulletList':
    case 'orderedList':
      return listLines(node, 0).join('\n')
    case 'admonition': {
      const text = `${node.attrs?.kind ?? 'NOTE'}: ${inline(node)}`
      return src ? rewrap(src.body, text, width).join('\n') : wrap(text, width).join('\n')
    }
    case 'descriptionList':
      return dlistLines(node).join('\n')
    default:
      throw new Error(`Cannot serialise node type ${node.type}`)
  }
}

/**
 * Lays out edited text along the original lines, so that the diff shows only the lines that
 * really changed: a line break of the original is kept after every word that is still there
 * (matched by a longest common subsequence of words). Only a line that grew past `width` is
 * wrapped again, on its own.
 */
export function rewrap (original: string, text: string, width: number): string[] {
  const oldLines = original.split('\n').map((l) => l.trim().split(/\s+/).filter(Boolean))
  const oldWords = oldLines.flat()
  const breakAfter = new Set<number>()
  let k = 0
  for (const line of oldLines) {
    k += line.length
    if (line.length) breakAfter.add(k - 1)
  }
  const newWords = text.split(' ').filter(Boolean)
  // LCS table, words of one paragraph: small enough for O(n·m).
  const n = oldWords.length
  const m = newWords.length
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = oldWords[i] === newWords[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const breaks = new Set<number>()
  for (let i = 0, j = 0; i < n && j < m;) {
    if (oldWords[i] === newWords[j]) {
      if (breakAfter.has(i)) breaks.add(j)
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  const lines: string[] = []
  let current: string[] = []
  newWords.forEach((w, j) => {
    current.push(w)
    if (breaks.has(j) && j < m - 1) {
      lines.push(current.join(' '))
      current = []
    }
  })
  if (current.length) lines.push(current.join(' '))
  return lines.flatMap((l) => (l.length > width ? wrap(l, width) : [l]))
}

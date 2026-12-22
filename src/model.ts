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

import { parseInline, wrap, words, inlineToAsciiDoc, type InlineNode } from './inline.ts'
import { blockFingerprint, growDelimiter, parseBlock, splitHeader, textPrefix, writeBlock } from './blocks.ts'
import { escapeCell, escapeSource, parseTable, tableCells, tableFingerprint, writeTable, TABLE_DELIMITER, type TableSource } from './table.ts'
import { detached, leadOf, listText, markItems, readList, type ListWriter } from './lists.ts'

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
  /** Children of list items: the separator lines before the block (`+`, blank lines, comments). */
  lead?: string
}

export type PMNode = { type: string; attrs?: Record<string, any>; content?: PMNode[]; text?: string; marks?: any[] }

type Asciidoctor = { load (src: string, opts: Record<string, unknown>): any }

const META_LINE = /^(\[.*\]|\.[^.\s].*)\s*$/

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
  const content = cut(asciidoctor, lines, 0, lines.length, starts)
  if (doc.hasHeader() && content[0]?.type === 'asciidocRaw') content[0] = header(asciidoctor, content[0], doc.header.title)
  return { type: 'doc', content }
}

/** The document header with its title editable; the raw node itself if that is not possible. */
function header (asciidoctor: Asciidoctor, node: PMNode, title: unknown): PMNode {
  const parts = splitHeader(node.attrs!.source + node.attrs!.gap, title)
  const inline = parts && inlineOf(asciidoctor, parts.title)
  if (!inline) return node
  return withSource({ type: 'asciidocHeader', content: inline }, parts.before.map((l) => l + '\n').join(''), [parts.line], parts.after)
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
  // `[plantuml]` and the like with `--`: the lines inside are no text.
  if (ctx === 'open' && ![undefined, 'open', 'abstract', 'partintro'].includes(block.getStyle())) return null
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
  const own = parseBlock(s.block, prefix, rest)
  if (own) return withSource(own.node, prefix, rest.slice(0, own.length), rest.slice(own.length))
  if (ctx === 'table') {
    const close = TABLE_DELIMITER.test(rest[0].trimEnd()) ? rest.findIndex((l, i) => i > 0 && l.trimEnd() === rest[0].trimEnd()) : -1
    if (close > 0) {
      const tBody = rest.slice(0, close + 1)
      const parsed = parseTable(tBody, s.block, (t) => inlineOf(asciidoctor, t), prefix)
      if (parsed) {
        const node = withSource(parsed.node, prefix, tBody, rest.slice(close + 1))
        node.attrs!.src.table = { ...parsed.table, before: tableCells(parsed.node, cellText).map((row) => row.map((c) => c.text)) }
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
  if (ctx === 'dlist' || ctx === 'ulist' || ctx === 'olist') {
    const list = parseList(asciidoctor, s.block, lines, at, at + rest.length)
    if (list) return withSource(list.node, prefix, rest.slice(0, list.end - at), rest.slice(list.end - at))
  }
  // An island keeps the whole block (delimited blocks and tables contain blank lines); only the
  // trailing blank lines become its gap.
  let last = rest.length
  while (last > 0 && rest[last - 1].trim() === '') last--
  return raw(prefix + rest.slice(0, last).join('\n'), last < rest.length ? '\n' + rest.slice(last).join('\n') : '', '')
}

/** A list in the supported subset, or null. Accepted only if writing it gives back its exact source. */
function parseList (asciidoctor: Asciidoctor, block: any, lines: string[], from: number, to: number): { node: PMNode; end: number } | null {
  const list = readList({
    inlineOf: (text) => inlineOf(asciidoctor, text),
    segment: (b, prefix, body, at) => segment(asciidoctor, { block: b, kind: 'block' }, prefix, body, lines, at),
  }, block, lines, from, to)
  if (!list) return null
  // The line after the list must not be one that Asciidoctor could have read as part of it.
  if (list.end < to && !/^(\s*|\+\s*|\/\/([^/].*)?)$/.test(lines[list.end])) return null
  markItems(listWriter, list.node)
  return listText(listWriter, list.node) === lines.slice(from, list.end).join('\n') ? list : null
}

function sameLines (a: string[] | undefined, b: string[]): boolean {
  return !!a && a.length === b.length && a.every((l, i) => l === b[i])
}

/**
 * Inline content in the subset, or null. Accepted only if regenerating it gives back the source
 * (whitespace-normalised), so an edit elsewhere in the paragraph never rewrites this markup.
 */
function inlineOf (asciidoctor: Asciidoctor, text: string): InlineNode[] | null {
  // Inline substitutions only (no block parsing: "1. Introduction" is a title, not a list), and
  // without typographic replacements or attribute references, which are not marks: they stay text,
  // so `'`, `--` and `{name}` survive regeneration unchanged.
  return parseInline(text, (s) => String(inlineDoc(asciidoctor).$apply_subs(s, ['specialcharacters', 'quotes', 'macros'])))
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
  const inline = (n?: PMNode) => inlineToAsciiDoc(((n?.content ?? []) as InlineNode[]).map(normaliseText))
  switch (node.type) {
    case 'heading':
      return JSON.stringify(['h', node.attrs?.level, inline(node)])
    case 'asciidocHeader':
      return JSON.stringify(['t', inline(node)])
    case 'paragraph':
      return JSON.stringify(['p', inline(node)])
    case 'bulletList':
    case 'orderedList':
    case 'descriptionList':
      return listText(listWriter, node)
    case 'admonition':
      return JSON.stringify(['a', node.attrs?.kind, inline(node)])
    case 'table':
      return JSON.stringify(tableFingerprint(tableCells(node, cellText)))
    default:
      return blockFingerprint(node) ?? JSON.stringify(node)
  }
}

/**
 * A table cell's content as AsciiDoc with escaped separators. Paragraphs become one line of inline
 * AsciiDoc (several are joined); a protected cell is its source; anything else is written as
 * blocks, which need an AsciiDoc cell (`a|`).
 */
function cellText (cell: PMNode): { text: string; raw: boolean; blocks: boolean } {
  const content = cell.content ?? []
  const inline = (p: PMNode) => escapeCell(inlineToAsciiDoc(((p.content ?? []) as InlineNode[]).map(normaliseText)))
  if (content.every((n) => n.type === 'paragraph')) return { text: content.map(inline).filter(Boolean).join(' '), raw: false, blocks: false }
  const text = content
    .map((n) => (n.type === 'asciidocRaw' ? escapeSource(n.attrs?.source ?? '') : n.type === 'paragraph' ? inline(n) : escapeCell(serializeNodes([n], true).trimEnd())))
    .filter(Boolean)
    .join('\n\n')
  return { text, raw: true, blocks: !(content.length === 1 && cell.attrs?.cell?.raw) }
}

const listWriter: ListWriter = {
  inline: (n) => inlineToAsciiDoc(((n?.content ?? []) as InlineNode[]).map(normaliseText)),
  block: (n) => serializeNodes([n], true),
  rewrap: (original, text, width) => rewrap(original, text, width),
}

function normaliseText (t: any): InlineNode {
  const marks = (t.marks ?? []).map((m: any) =>
    m.type === 'link' ? { type: 'link', attrs: { href: m.attrs?.href } }
      : m.type === 'xref' ? { type: 'xref', attrs: { target: m.attrs?.target, form: m.attrs?.form } }
        : { type: m.type, attrs: { ...(m.attrs?.unconstrained && { unconstrained: true }), ...(m.attrs?.literal && { literal: true }) } })
  if (t.type === 'hardBreak') return { type: 'hardBreak', marks }
  if (t.type === 'asciidocInline') return { type: 'asciidocInline', attrs: { source: String(t.attrs?.source ?? '') }, marks }
  return marks.length ? { type: 'text', text: t.text ?? '', marks } : { type: 'text', text: t.text ?? '' }
}

/** ProseMirror JSON -> AsciiDoc. Unchanged segments are emitted verbatim. */
export function serialize (doc: PMNode): string {
  // The document header is only one at the top: blocks put before it go below it.
  const nodes = doc.content ?? []
  const top = nodes.findIndex(isHeader)
  return serializeNodes(top > 0 ? [nodes[top], ...nodes.slice(0, top), ...nodes.slice(top + 1)] : nodes)
}

const isHeader = (node: PMNode) => node.type === 'asciidocHeader' && !!node.attrs?.src

const OPEN: Record<string, string> = { example: '====', sidebar: '****', quote: '____', open: '--' }

function serializeNodes (nodes: PMNode[], inner = false): string {
  const parts: string[] = []
  // A new block needs a blank line before it (if the one before has none) and after it (unless
  // it is the last block inside a compound block, right before the closing delimiter).
  const lead = () => (parts.length && !/(^|\n)$/.test(parts[parts.length - 1]) ? '\n' : '')
  const trail = (i: number) => (inner && i === nodes.length - 1 ? '' : '\n')
  for (const [i, given] of nodes.entries()) {
    let node = given
    if (node.type === 'asciidocHeader' && (inner || i > 0)) {
      // A copy of the title further down is a section title.
      node = { type: 'heading', attrs: { level: 1 }, content: node.content }
    } else if (node.type !== 'asciidocHeader' && /^= /.test(node.attrs?.src?.body ?? '') && node.attrs!.src.fingerprint.startsWith('["t"')) {
      // The title was turned into another block: the lines around it stay the header.
      const { prefix, gap } = node.attrs!.src as SourceAttrs
      const rest = (prefix + gap.replace(/^\n/, '')).trim()
      if (rest) parts.push(rest + '\n')
      node = { ...node, attrs: { ...node.attrs, src: null } }
    }
    if (leadOf(node) !== null) {
      // Moved out of a list item: its source has no blank lines around it.
      const text = serializeNodes([detached(node)], true)
      if (text) parts.push(lead() + text + trail(i))
      continue
    }
    if (node.type === 'asciidocBlock') {
      // The wrapper is never regenerated: delimiters and metadata as written, the content by the
      // same rules as the document. An empty compound block keeps an empty line. The delimiters
      // only get longer if a line of edited content would close the block (`--` has no longer form).
      const src: SourceAttrs | undefined = node.attrs?.src
      const kind = String(node.attrs?.kind ?? 'example')
      const prefix = src?.prefix ?? (OPEN[kind] ? '' : `[${kind}]\n`)
      let content = serializeNodes(node.content ?? [], true)
      const written = src?.open ?? OPEN[kind] ?? '===='
      // Open blocks cannot nest. A `--` line in here can only be one that a changed list needed.
      if (written === '--') content = content.replace(/^--$/gm, '======')
      const open = written === '--' ? written : growDelimiter(written, content.split('\n'))
      parts.push(`${src ? '' : lead()}${prefix}${open}\n${content ? content + '\n' : ''}${open === written ? src?.close ?? open : open}${src ? src.gap : trail(i)}`)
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
    const own = writeBlock(node, src)
    if (own !== null) {
      if (own) parts.push(src ? own + src.gap : lead() + own + trail(i))
      continue
    }
    // New or edited node: regenerate the body, keep the original prefix and gap. An empty
    // paragraph has no AsciiDoc form (editors add one at the end of the document, for example).
    let prefix = src ? textPrefix(src) : ''
    let body: string
    if (node.type === 'table') {
      const cells = tableCells(node, cellText)
      const written = src?.table
        ? writeTable(prefix, src.body.split('\n'), src.table, cells, src.table.before)
        : writeTable('', ['|===', '|==='], { cells: [], shape: [], header: true, styles: [], cols: null, tail: [] }, cells, [])
      prefix = written.prefix
      body = written.body
    } else body = regenerate(node, src)
    if (!body.trim()) {
      if (src) parts.push(src.prefix.replace(/\n$/, '') + src.gap.replace(/^\n/, ''))
      continue
    }
    parts.push(src ? prefix + body + src.gap : lead() + body + trail(i))
  }
  return parts.join('\n')
}

function regenerate (node: PMNode, src?: SourceAttrs): string {
  const inline = (n: PMNode) => inlineToAsciiDoc(((n.content ?? []) as InlineNode[]).map(normaliseText))
  const width = src?.width ?? 100
  switch (node.type) {
    case 'heading':
      // A title is one line: it has no hard breaks.
      return `${'='.repeat((node.attrs?.level ?? 1) + 1)} ${inline(node).replace(/ \+\n/g, ' ')}`
    case 'asciidocHeader': {
      const title = inline(node).replace(/ \+\n/g, ' ')
      return title.trim() && `= ${title}`
    }
    case 'paragraph':
      return src ? rewrap(src.body, inline(node), width).join('\n') : wrap(inline(node), width).join('\n')
    case 'bulletList':
    case 'orderedList':
    case 'descriptionList':
      return listText(listWriter, node)
    case 'admonition': {
      const text = `${node.attrs?.kind ?? 'NOTE'}: ${inline(node)}`
      return src ? rewrap(src.body, text, width).join('\n') : wrap(text, width).join('\n')
    }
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
  // The end of the text is no line break: words added there continue the last line.
  breakAfter.delete(k - 1)
  const forced = new Set<number>()
  const newWords = words(text).map((w, j) => (w === '+\n' ? (forced.add(j), '+') : w))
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
    // Only a hard break may leave a plus sign at the end of a line.
    if (forced.has(j) || (breaks.has(j) && w !== '+' && j < m - 1)) {
      lines.push(current.join(' '))
      current = []
    }
  })
  if (current.length) lines.push(current.join(' '))
  // A line that is too long keeps its own hard break when it is wrapped.
  return lines.flatMap((l) => (l.length > width ? wrap(/ \+$/.test(l) ? l + '\n' : l, width) : [l]))
}

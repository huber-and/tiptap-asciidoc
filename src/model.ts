// Source-preserving AsciiDoc <-> ProseMirror JSON.
//
// The source is cut into segments along Asciidoctor's block structure (sourcemap line numbers).
// Each segment keeps its exact source: `prefix` (block attribute, anchor and title lines), `body`
// and `gap` (whatever follows until the next segment: blank lines, comments, attribute entries,
// preprocessor directives). Only segments in the supported subset become editable nodes; all
// others are opaque `asciidocRaw` islands. On serialisation an editable node that the author did
// not change emits its original source byte for byte; a changed one regenerates only its body.
// Unchanged documents therefore round-trip exactly, and edits stay local in the diff.

import { htmlToInline, inlineToAsciiDoc, wrap, type TextNode } from './inline.ts'

export type SourceAttrs = {
  /** Original source lines before the body (block attributes, anchors, titles). */
  prefix: string
  body: string
  gap: string
  /** Fingerprint of the node content as parsed; a different fingerprint means "edited". */
  fingerprint: string
  /** Max line length of the original body, for wrapping regenerated paragraphs. */
  width: number
}

export type PMNode = { type: string; attrs?: Record<string, any>; content?: PMNode[]; text?: string; marks?: any[] }

type Asciidoctor = { load (src: string, opts: Record<string, unknown>): any }

const META_LINE = /^(\[.*\]|\.[^.\s].*)\s*$/
const LIST_ITEM = /^(\*|-|\.)\s+(\S.*)$/

export function parse (asciidoctor: Asciidoctor, source: string): PMNode {
  const lines = source.split('\n')
  const doc = asciidoctor.load(source, { sourcemap: true, safe: 'secure', attributes: { 'attribute-missing': 'skip' } })

  // 1. Segment starts in document order: section titles, and top-level non-section blocks.
  type Start = { line: number; block: any; kind: 'heading' | 'block' }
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
  const nodes: PMNode[] = []
  const firstStart = starts.length ? metaStart(lines, starts[0].line - 1) : lines.length
  if (firstStart > 0) nodes.push(raw(lines.slice(0, firstStart).join('\n'), '', ''))

  starts.forEach((s, i) => {
    const from = metaStart(lines, s.line - 1)
    const to = i + 1 < starts.length ? metaStart(lines, starts[i + 1].line - 1) : lines.length
    const prefix = lines.slice(from, s.line - 1)
    const rest = lines.slice(s.line - 1, to)
    nodes.push(segment(asciidoctor, s, prefix, rest))
  })
  return { type: 'doc', content: nodes }
}

/** Index of the first metadata line (attributes, anchor, title) directly above line index `i`. */
function metaStart (lines: string[], i: number): number {
  let j = i
  while (j > 0 && META_LINE.test(lines[j - 1]) && !/^\/\//.test(lines[j - 1])) j--
  return j
}

/** Splits `rest` into body (the block's own lines) and gap; builds the node. */
function segment (asciidoctor: Asciidoctor, s: { block: any; kind: string }, prefixLines: string[], rest: string[]): PMNode {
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
  // Body = up to the first blank line (paragraphs, simple lists); must equal what Asciidoctor read.
  let end = 0
  while (end < rest.length && rest[end].trim() !== '') end++
  const body = rest.slice(0, end)
  const gap = rest.slice(end)
  if (ctx === 'paragraph' && !s.block.getTitle() && sameLines(s.block.lines, body)) {
    const inline = inlineOf(asciidoctor, body.join('\n'))
    if (inline) return withSource({ type: 'paragraph', content: inline }, prefix, body, gap)
  }
  if ((ctx === 'ulist' || ctx === 'olist') && !s.block.getTitle()) {
    const items = body.map((l) => l.match(LIST_ITEM))
    const marker = items[0]?.[1]
    const plain = items.every((it) => it && it[1] === marker) && s.block.getItems().length === body.length
    if (plain && marker && (ctx === 'olist') === (marker === '.')) {
      const content: PMNode[] = []
      for (const it of items) {
        const inline = inlineOf(asciidoctor, it![2])
        if (!inline) return raw(prefix + rest.join('\n'), '', '')
        content.push({ type: 'listItem', content: [{ type: 'paragraph', content: inline }] })
      }
      const node = { type: ctx === 'ulist' ? 'bulletList' : 'orderedList', attrs: { marker }, content }
      return withSource(node, prefix, body, gap)
    }
  }
  // An island keeps the whole block (delimited blocks and tables contain blank lines); only the
  // trailing blank lines become its gap.
  let last = rest.length
  while (last > 0 && rest[last - 1].trim() === '') last--
  return raw(prefix + rest.slice(0, last).join('\n'), last < rest.length ? '\n' + rest.slice(last).join('\n') : '', '')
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
  const html = inlineDoc(asciidoctor).$apply_subs(text, ['specialcharacters', 'quotes', 'macros'])
  const nodes = htmlToInline(html)
  if (!nodes || !nodes.length) return null
  return inlineToAsciiDoc(nodes) === text.replace(/\s*\n\s*/g, ' ').trim() ? nodes : null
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
      return JSON.stringify([node.type, (node.content ?? []).map((li) => inline(li.content?.[0]))])
    default:
      return JSON.stringify(node)
  }
}

function normaliseText (t: any): TextNode {
  const marks = (t.marks ?? []).map((m: any) => (m.type === 'link' ? { type: 'link', attrs: { href: m.attrs?.href } } : { type: m.type }))
  return marks.length ? { type: 'text', text: t.text ?? '', marks } : { type: 'text', text: t.text ?? '' }
}

/** ProseMirror JSON -> AsciiDoc. Unchanged segments are emitted verbatim. */
export function serialize (doc: PMNode): string {
  const parts: string[] = []
  for (const node of doc.content ?? []) {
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
    const body = regenerate(node, src?.width ?? 100)
    if (!body.trim()) {
      if (src) parts.push(src.prefix.replace(/\n$/, '') + src.gap.replace(/^\n/, ''))
      continue
    }
    parts.push((src?.prefix ?? '') + body + (src ? src.gap : '\n'))
  }
  return parts.join('\n')
}

function regenerate (node: PMNode, width: number): string {
  const inline = (n: PMNode) => inlineToAsciiDoc(((n.content ?? []) as TextNode[]).map(normaliseText))
  switch (node.type) {
    case 'heading':
      return `${'='.repeat((node.attrs?.level ?? 1) + 1)} ${inline(node)}`
    case 'paragraph':
      return wrap(inline(node), width).join('\n')
    case 'bulletList':
    case 'orderedList': {
      const marker = node.attrs?.marker ?? (node.type === 'orderedList' ? '.' : '*')
      return (node.content ?? []).map((li) => `${marker} ${inline(li.content?.[0] ?? { type: 'paragraph' })}`).join('\n')
    }
    default:
      throw new Error(`Cannot serialise node type ${node.type}`)
  }
}

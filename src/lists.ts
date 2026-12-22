/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Lists (bulleted, numbered, description lists), item by item.
//
// Reading follows Asciidoctor's own list tree and walks the source next to it: every item text,
// nested list and attached block must be found in the source exactly where the tree says, and only
// blank lines, comments and `+` lines may stand between them. Anything else makes the list an
// island. Each item keeps the source of its own lines, each child the separator lines before it
// (`lead`). So writing is always item by item, and what was not edited comes out as it was written.
import type { InlineNode } from './inline.ts'
import type { PMNode } from './model.ts'

/** What reading a list needs from the block parser (passed in, so that no import goes in a circle). */
export type ListReader = {
  inlineOf (text: string): InlineNode[] | null
  /** Reads one attached block: its metadata lines, its own lines, and where those start. */
  segment (block: any, prefix: string[], body: string[], at: number): PMNode
}

/** What writing a list needs from the block serialiser. */
export type ListWriter = {
  inline (node?: PMNode): string
  block (node: PMNode): string
  rewrap (original: string, text: string, width: number): string[]
}

/** Source of one item (`src` of a listItem or descriptionItem). */
type ItemSource = {
  /** The item's own lines: marker or term, and its text. Children are not part of it. */
  body: string
  /** Blank lines and comments up to the next item of the same list. */
  gap: string
  /** The item's own text as parsed; a different one means that `body` is stale. */
  fingerprint: string
  /** Position in the list as parsed: a written number is only right at this place. */
  index: number
  /** Which children the item had; their leads are only right in this constellation. */
  shape: string
}

const ITEM = /^([ \t]*)(\*+|-|\.+|\d+\.)([ \t]+)(\S.*)$/
const ENTRY = /^([ \t]*)(\S.*?)(:::?:?|;;)(?:([ \t]+)(\S.*))?$/
const COMMENT = /^\/\/(?!\/)/
const META = /^(\[.*\]|\.[^.\s].*)\s*$/
const DELIMITER = /^(-{4,}|\.{4,}|={4,}|\*{4,}|_{4,}|\+{4,}|--|`{3,}.*|[|,:!]={3,})$/
const LISTS = ['bulletList', 'orderedList', 'descriptionList']

export const isList = (node: PMNode): boolean => LISTS.includes(node.type)

const blank = (line: string | undefined) => !line?.trim()
const separator = (line: string) => blank(line) || line.trimEnd() === '+' || COMMENT.test(line)
const sameText = (a: string[], b: string[]) => a.length === b.length && a.every((l, i) => l.trim() === b[i].trim())

/** Reads the list that starts at line `from`; `end` is the line after its last item. */
export function readList (reader: ListReader, block: any, lines: string[], from: number, to: number, depth = 0): { node: PMNode; end: number } | null {
  const ctx = block.getContext()
  const dlist = ctx === 'dlist'
  const content: PMNode[] = []
  let marker = ''
  let at = from
  for (const entry of block.getItems()) {
    if (content.length) {
      const start = at
      while (at < to && separator(lines[at])) at++
      if (at > start) content[content.length - 1].attrs!.src.gap = '\n' + lines.slice(start, at).join('\n')
    }
    if (at >= to) return null
    const head = dlist ? readEntry(reader, entry, lines, at, to) : readItem(reader, entry, lines, at, to)
    if (!head || (marker && head.marker !== marker)) return null
    marker = head.marker
    const start = at
    at = head.end
    const kids: PMNode[] = []
    const kinds: string[] = []
    for (const child of head.blocks) {
      const kid = readChild(reader, child, lines, at, to, depth)
      if (!kid) return null
      kids.push(kid.node)
      kinds.push(kid.kind)
      at = kid.end
    }
    const src: ItemSource = {
      body: lines.slice(start, head.end).join('\n'),
      gap: '',
      fingerprint: '',
      index: content.length,
      shape: shapeOf(depth, kinds),
    }
    content.push(head.build(kids, src))
  }
  if (!content.length) return null
  const type = dlist ? 'descriptionList' : ctx === 'olist' ? 'orderedList' : 'bulletList'
  return { node: { type, attrs: { marker }, content }, end: at }
}

type Head = { marker: string; end: number; blocks: any[]; build: (kids: PMNode[], src: ItemSource) => PMNode }

const paragraph = (inline: InlineNode[] | null): PMNode => (inline ? { type: 'paragraph', content: inline } : { type: 'paragraph' })

function readItem (reader: ListReader, item: any, lines: string[], at: number, to: number): Head | null {
  const m = lines[at].match(ITEM)
  if (!m || typeof item.text !== 'string' || kindOf(m[2]) !== kindOf(String(item.marker))) return null
  const count = item.text.split('\n').length
  if (at + count > to) return null
  const text = [m[4], ...lines.slice(at + 1, at + count)]
  // Asciidoctor takes the box of a checklist item off its text; here it stays text.
  const read = /^\[[ x*]\] /.test(m[4]) && !sameText(text, item.text.split('\n')) ? [m[4].slice(4), ...text.slice(1)] : text
  if (!sameText(read, item.text.split('\n'))) return null
  const inline = reader.inlineOf(text.map((l) => l.trim()).join('\n'))
  if (!inline) return null
  return {
    marker: kindOf(m[2]),
    end: at + count,
    blocks: item.getBlocks(),
    build: (kids, src) => ({ type: 'listItem', attrs: { src }, content: [paragraph(inline), ...kids] }),
  }
}

/** `term:: text`, the text on the same line or on the lines below. Several terms per entry are not supported. */
function readEntry (reader: ListReader, [terms, details]: any, lines: string[], at: number, to: number): Head | null {
  const m = lines[at].trimEnd().match(ENTRY)
  // A term without text has Opal's nil, not null, as its description.
  if (!m || terms.length !== 1 || typeof details?.getBlocks !== 'function' || m[2] !== terms[0].text) return null
  const term = reader.inlineOf(m[2])
  if (!term) return null
  let end = at + 1
  let inline: InlineNode[] | null = null
  if (typeof details.text === 'string' && details.text) {
    const want = details.text.split('\n')
    if (!m[5]) while (end < to && blank(lines[end])) end++
    const start = end
    end += want.length - (m[5] ? 1 : 0)
    const text = [...(m[5] ? [m[5]] : []), ...lines.slice(start, end)]
    if (end > to || !sameText(text, want)) return null
    inline = reader.inlineOf(text.map((l) => l.trim()).join('\n'))
    if (!inline) return null
  } else if (m[5]) return null
  return {
    marker: m[3],
    end,
    blocks: details.getBlocks(),
    build: (kids, src) => ({
      type: 'descriptionItem',
      attrs: { src },
      content: [
        { type: 'descriptionTerm', content: term },
        { type: 'descriptionDetails', content: [paragraph(inline), ...kids] },
      ],
    }),
  }
}

/** Contexts of blocks that are one line without content of their own. */
const ONE_LINE = ['image', 'video', 'audio', 'toc', 'thematic_break', 'page_break', 'floating_title']

/** A nested list or attached block with the separator and metadata lines before it. */
function readChild (reader: ListReader, block: any, lines: string[], from: number, to: number, depth: number): { node: PMNode; kind: string; end: number } | null {
  let meta = from
  while (meta < to && separator(lines[meta])) meta++
  let at = meta
  while (at < to && META.test(lines[at])) at++
  if (at >= to) return null
  const lead = lines.slice(from, meta).map((l) => l + '\n').join('')
  const prefix = lines.slice(meta, at)
  const ctx = block.getContext()
  if (ctx === 'ulist' || ctx === 'olist' || ctx === 'dlist') {
    const list = readList(reader, block, lines, at, to, depth + 1)
    if (!list) return null
    list.node.attrs!.src = { prefix: prefix.map((l) => l + '\n').join(''), body: '', gap: '', fingerprint: '', width: 0, lead }
    return { node: list.node, kind: 'list', end: list.end }
  }
  const first = lines[at].trimEnd()
  let end = at + 1
  if (DELIMITER.test(first) && !['paragraph', ...ONE_LINE].includes(ctx)) {
    const close = first.startsWith('```') ? '```' : first
    while (end < to && lines[end].trimEnd() !== close) end++
    if (end++ >= to) return null
  } else if (!ONE_LINE.includes(ctx)) {
    const own: string[] = block.lines ?? []
    end = at + own.length
    // The label of `NOTE: text` is not part of the block's lines.
    const text = lines.slice(at, end)
    if (ctx === 'admonition' && text.length) text[0] = text[0].replace(/^[A-Z]+:\s+/, '')
    if (!own.length || end > to || !sameText(own, text)) return null
  }
  const body = lines.slice(at, end)
  // Asciidoctor's line numbers inside an item can be too low (it drops some lines before it reads
  // the blocks). The content of a block can only be cut along right ones.
  const exact = block.getSourceLocation?.()?.getLineNumber?.() === at + 1
  const node = exact || ctx === 'paragraph'
    ? reader.segment(block, prefix, body, at)
    : { type: 'asciidocRaw', attrs: { source: [...prefix, ...body].join('\n'), gap: '' } }
  if (node.attrs?.src) node.attrs.src.lead = lead
  else node.attrs = { ...node.attrs, lead }
  return { node, kind: blockKind([...prefix, ...body].join('\n')), end }
}

/** Numbers differ from item to item; as a marker they are all the same. */
const kindOf = (marker: string) => (/^\d+\.$/.test(marker) ? 'N.' : marker)

const shapeOf = (depth: number, kinds: string[]) => [depth ? 'inner' : 'outer', ...kinds].join(' ')

/** `delimited` if the block is one delimited block, `lines` if it is without blank lines, else `loose`. */
function blockKind (text: string): string {
  const lines = text.split('\n').map((l) => l.trimEnd())
  while (lines.length && META.test(lines[0])) lines.shift()
  const first = lines[0] ?? ''
  if (DELIMITER.test(first) && lines.indexOf(first.startsWith('```') ? '```' : first, 1) === lines.length - 1 && lines.length > 1) return 'delimited'
  return lines.some(blank) ? 'loose' : 'lines'
}

/** The separator before a child as written, or null for a node that did not come from a list item. */
export function leadOf (node: PMNode): string | null {
  return node.attrs?.src?.lead ?? node.attrs?.lead ?? null
}

/** The node without what belongs to its old place: the separator before it and the gap after it. */
export function detached (node: PMNode): PMNode {
  const attrs = { ...node.attrs }
  if (attrs.src) {
    attrs.src = { ...attrs.src, gap: '' }
    delete attrs.src.lead
  }
  if (attrs.lead != null) delete attrs.lead
  if (node.type === 'asciidocRaw') attrs.gap = ''
  return { ...node, attrs }
}

/** Markers of the lists around: a marker that is used there would close back to that list. */
type Place = { depth: number; used: string[] }

/** A list as AsciiDoc, item by item, without the metadata lines above it. */
export function listText (w: ListWriter, list: PMNode, place: Place = { depth: 0, used: [] }): string {
  const marker = pickMarker(list, place)
  const inner = { depth: place.depth + 1, used: [...place.used, marker] }
  const items = list.content ?? []
  const sources = items.map((it) => it.attrs?.src as ItemSource | undefined)
  // New items take the look of the others: indentation, and blank lines between all items.
  const like = sources.find(Boolean)
  const spaced = sources.filter((s) => /\n[ \t]*(\n|$)/.test(s?.gap ?? '')).length
  const loose = spaced > 0 && sources.filter((s) => s && !s.gap).length <= 1
  const base = sources[0]?.index === 0 ? Number(sources[0].body.trim().match(/^\d+/)?.[0] ?? 1) : 1
  const out: { text: string; gap: string }[] = []
  items.forEach((item, i) => {
    const src = sources[i]
    const n = out.length
    const number = src?.index === n ? src.body.trim().match(/^\d+/)?.[0] ?? base + n : base + n
    const text = itemText(w, item, src, like, marker === 'N.' ? `${number}.` : marker, place.depth, inner)
    if (text !== null) out.push({ text, gap: src?.gap || (loose || endsIndented(text) ? '\n' : '') })
  })
  // After the last item only comments stay; the lines after it belong to whatever holds the list.
  return out.map((o, i) => o.text + (i < out.length - 1 ? o.gap : o.gap.replace(/(\n[ \t]*(\+[ \t]*)?)+$/, ''))).join('\n')
}

/** Does the text end in an indented (literal) paragraph? Only a blank line ends that. */
function endsIndented (text: string): boolean {
  const lines = text.split('\n')
  if (DELIMITER.test(lines[lines.length - 1].trimEnd())) return false
  let i = lines.length - 1
  while (i > 0 && !blank(lines[i - 1]) && lines[i - 1].trimEnd() !== '+') i--
  return i > 0 && /^\s/.test(lines[i]) && !ITEM.test(lines[i]) && !ENTRY.test(lines[i])
}

function pickMarker (list: PMNode, { depth, used }: Place): string {
  const wanted = String(list.attrs?.marker ?? '')
  const char = list.type === 'orderedList' ? '.' : '*'
  const valid = list.type === 'descriptionList' ? /^(:::?:?|;;)$/ : list.type === 'orderedList' ? /^(\.+|N\.)$/ : /^(\*+|-)$/
  if (valid.test(wanted) && !used.includes(wanted)) return wanted
  if (list.type === 'descriptionList') return ['::', ':::', '::::', ';;'].find((d) => !used.includes(d)) ?? ';;'
  let n = depth + 1
  while (used.includes(char.repeat(n))) n++
  return char.repeat(n)
}

/** One item with its children, or null if it is empty (there is no AsciiDoc for an empty item). */
function itemText (w: ListWriter, item: PMNode, src: ItemSource | undefined, like: ItemSource | undefined, marker: string, depth: number, inner: Place): string | null {
  const dlist = item.type === 'descriptionItem'
  const holder = dlist ? item.content?.[1] : item
  let content = holder?.content ?? []
  // Older editor documents have the text of an entry directly in `descriptionDetails`.
  if (dlist && content.some((c) => c.type === 'text')) content = [{ type: 'paragraph', content }]
  const own = content[0]?.type === 'paragraph'
  // A line break in the text (a hard break) must not put a marker at the start of a line either.
  const text = own ? joinHazards(w.inline(content[0]).trim().split('\n')).join('\n') : ''
  const kids = childrenText(w, content.slice(own ? 1 : 0), src, depth, inner)
  if (dlist) {
    const term = w.inline(item.content?.[0]).trim()
    if (!term && !text && !kids) return null
    // A term without any description would share the one of the next entry.
    return entryHead(w, term || '{empty}', text || (kids ? '' : '{empty}'), marker, src) + kids
  }
  if (!text && !kids) return null
  return itemHead(w, text || '{empty}', marker, src, like) + kids
}

function itemHead (w: ListWriter, text: string, marker: string, src?: ItemSource, like?: ItemSource): string {
  const [first, ...more] = src?.body.split('\n') ?? []
  const m = first?.match(ITEM)
  if (!m) return `${like?.body.match(ITEM)?.[1] ?? ''}${marker} ${text}`
  const lines = src!.fingerprint === text ? [m[4], ...more] : relayout(w, [m[4], ...more], text, src!.body)
  return [m[1] + marker + m[3] + lines[0], ...lines.slice(1)].join('\n')
}

function entryHead (w: ListWriter, term: string, text: string, marker: string, src?: ItemSource): string {
  const [first, ...more] = src?.body.split('\n') ?? []
  const m = first?.trimEnd().match(ENTRY)
  if (!m) return `${term}${marker}${text ? ' ' + text : ''}`
  const start = m[1] + term + marker
  if (src!.fingerprint.endsWith(`\n${text}`)) return start + first.slice(m[1].length + m[2].length + m[3].length) + more.map((l) => '\n' + l).join('')
  if (!text) return start
  const skipped = more.findIndex((l) => !blank(l))
  const old = m[5] ? [m[5], ...more] : more.slice(Math.max(0, skipped))
  if (!old.length) return `${start} ${text}`
  const lines = relayout(w, old, text, src!.body)
  // Text below its term stays there, unless its first line would be read as something else.
  if (m[5] || hazard(lines[0])) return [start + (m[4] ?? ' ') + lines[0].trimStart(), ...lines.slice(1)].join('\n')
  return [start, ...more.slice(0, skipped), ...lines].join('\n')
}

/**
 * Lays out an item's changed text along its old lines. Lines that say the same stay as written, the
 * others get the indentation of the old ones. An item that was one line stays one line.
 */
function relayout (w: ListWriter, old: string[], text: string, body: string): string[] {
  const width = old.length > 1 ? Math.max(40, ...body.split('\n').map((l) => l.length)) : Infinity
  const indent = (l: string | undefined) => l?.match(/^[ \t]*/)?.[0] ?? ''
  const words = (l: string) => l.trim().split(/\s+/).join(' ')
  const lines = joinHazards(w.rewrap(old.join('\n'), text, width))
  let from = 0
  return lines.map((line, i) => {
    const same = old.findIndex((l, k) => k >= from && words(l) === line)
    // The first line of an item stands after the marker, the others have an indentation to keep.
    if (same >= 0 && (i > 0) === (same > 0)) {
      from = same + 1
      return old[same]
    }
    return indent(i ? old[1] ?? old[0] : old[0]) + line
  })
}

/** A line that would not be read as more text of the item: a marker, a delimiter, a term, ... */
function hazard (line: string): boolean {
  const l = line.trim()
  return DELIMITER.test(l) ||
    /^(\*+|-|\u2022|\.+|\d+\.|[a-zA-Z]\.|[ivxIVX]+\)|<[\d.]+>)(\s|$)/.test(l) ||
    /^(\+$|\/\/|\[.*\]$|:!?[\w-]+!?:(\s|$)|(ifn?def|ifeval|endif|include)::)/.test(l) ||
    /(::|;;)(\s|$)/.test(l)
}

/** Wrapping must not put such a word at the start of a line; that line joins the one before. */
function joinHazards (lines: string[]): string[] {
  const out: string[] = []
  for (const line of lines) {
    if (out.length && hazard(line)) out[out.length - 1] += ' ' + line.trim()
    else out.push(line)
  }
  return out
}

const box = (text: string) => {
  const d = /^--$/m.test(text) ? '======' : '--'
  return `${d}\n${text}\n${d}`
}

/** The nested lists and attached blocks of an item, each with its separator, starting with a line break. */
function childrenText (w: ListWriter, nodes: PMNode[], src: ItemSource | undefined, depth: number, inner: Place): string {
  const kids = nodes
    .map((node) => ({ node, text: isList(node) ? nestedList(w, node, inner) : attachedBlock(w, node), kind: 'list', lead: leadOf(node) }))
    .filter((k) => k.text)
  for (const k of kids) if (!isList(k.node)) k.kind = blockKind(k.text)
  const written = src?.shape === shapeOf(depth, kids.map((k) => k.kind)) &&
    // Only an indented (literal) paragraph is attached without a `+`.
    kids.every((k) => k.lead !== null && (k.kind === 'list' || /^\+$/m.test(k.lead) || /^\s/.test(k.text)))
  if (written) return kids.map((k) => `\n${k.lead}${k.text}`).join('')
  // Children were added, removed or moved: the separators follow from what stands before each child.
  let out = ''
  let before = 'text'
  kids.forEach((k, i) => {
    // A line like `** x` inside an attached paragraph is text, but it changes what a later `+` means.
    if (k.node.type === 'paragraph' || k.node.type === 'admonition') k.text = joinHazards(k.text.split('\n')).join('\n')
    const plus = k.lead !== null && /^(\/\/.*\n)*\+\n(\/\/.*\n)*$/.test(k.lead) ? k.lead : '+\n'
    if (k.kind !== 'list') {
      // After a nested list, `+` attaches to the last nested item. With a blank line before it, it
      // attaches to the item of the outermost list.
      out += `\n${before === 'list' ? '\n+\n' : plus}${k.text}`
      before = 'block'
      return
    }
    // That works for one block (not an indented one) and only in the outermost list. Otherwise the nested list has to end
    // in an open block, so that what follows cannot belong to its last item.
    const rest = kids.slice(i + 1)
    if (rest.length && (depth > 0 || rest.length > 1 || rest[0].kind === 'list' || /^\s/.test(rest[0].text))) {
      out += `\n${plus}${box(nestedList(w, k.node, { depth: 0, used: [] }))}`
      before = 'block'
      return
    }
    // A title, or attribute lines after a block, would end the item without a `+`.
    const prefix: string = k.node.attrs?.src?.prefix ?? ''
    const titled = /^\./m.test(prefix) || (prefix && before === 'block')
    const spaces = k.lead !== null && /^\s*$/.test(k.lead) ? k.lead : ''
    out += `\n${titled ? plus : before === 'text' ? spaces : spaces || '\n'}${k.text}`
    before = 'list'
  })
  return out
}

function nestedList (w: ListWriter, node: PMNode, place: Place): string {
  const text = listText(w, node, place)
  return text && (node.attrs?.src?.prefix ?? '') + text
}

/** An attached block in a form that one `+` can hold: blank lines only between delimiters. */
function attachedBlock (w: ListWriter, node: PMNode): string {
  if (node.type === 'paragraph' && !w.inline(node).trim()) return ''
  let text = w.block(detached(node))
  const src = node.attrs?.src
  if (node.type === 'paragraph' || node.type === 'admonition') {
    if (text !== (src?.prefix ?? '') + src?.body) text = joinHazards(text.split('\n')).join('\n')
  }
  // Inside an item a title is only a title if it is not a section.
  if (node.type === 'heading') text = `[discrete]\n${text}`
  return blockKind(text) === 'loose' ? box(text) : text
}

/** Notes what each item says, after reading. An item that still says the same keeps its lines. */
export function markItems (w: ListWriter, list: PMNode): void {
  for (const item of list.content ?? []) {
    const holder = item.type === 'descriptionItem' ? item.content![1] : item
    const [own, ...kids] = holder.content!
    const text = w.inline(own).trim()
    item.attrs!.src.fingerprint = item.type === 'descriptionItem' ? `${w.inline(item.content![0]).trim()}\n${text}` : text
    for (const kid of kids) if (isList(kid)) markItems(w, kid)
  }
}

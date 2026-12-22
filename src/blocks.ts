/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Blocks without inline markup: code blocks (listing, literal, fences), block images, thematic
// breaks and page breaks. Reading takes everything from the source lines, never from Asciidoctor's
// converted block; writing starts from the original lines and replaces only the part that changed.
import type { PMNode, SourceAttrs } from './model.ts'

/** Where a block's body ends in the source (number of lines) and the node it becomes. */
export type ParsedBlock = { node: PMNode; length: number }

type Written = Pick<SourceAttrs, 'prefix' | 'body' | 'fingerprint'>

/** `----`, `....` or a fence with nothing but a language; blanks at the end do not count. */
const CODE_OPEN = /^(?:(-{4,}|\.{4,})|(```)([^\s`,]*))[ \t]*$/
const THEMATIC_BREAK = /^(?:'{3,}|-{3}|\*{3}|- - -|\* \* \*)[ \t]*$/
const PAGE_BREAK = /^<{3,}[ \t]*$/
const IMAGE = /^image::(\S|\S.*?\S)\[(.*)\]([ \t]*)$/
const TITLE = /^\.[^.\s].*$/

/** Any other style (`[plantuml]`, `[mermaid]`, ...) is shown rendered: a diagram. */
const CODE_STYLES = ['source', 'listing', 'literal']

/** One of this file's blocks starting at `rest[0]`, or null if it has to stay an island. */
export function parseBlock (block: any, prefix: string, rest: string[]): ParsedBlock | null {
  const parsed = readBlock(block, prefix, rest)
  if (!parsed) return null
  const body = rest.slice(0, parsed.length).join('\n')
  const src = { prefix, body, fingerprint: blockFingerprint(parsed.node)! }
  return writeBlock(parsed.node, src) === prefix + body ? parsed : null
}

function readBlock (block: any, prefix: string, rest: string[]): ParsedBlock | null {
  switch (block.getContext()) {
    case 'listing':
    case 'literal':
      return readCode(block, prefix, rest)
    case 'image':
      return readImage(block, prefix, rest)
    case 'thematic_break':
      return THEMATIC_BREAK.test(rest[0]) ? { node: { type: 'horizontalRule' }, length: 1 } : null
    case 'page_break':
      return PAGE_BREAK.test(rest[0]) ? { node: { type: 'asciidocPageBreak' }, length: 1 } : null
    case 'paragraph':
      return readInclude(block, rest)
    default:
      return null
  }
}

/** What the node says, for the "unchanged" check; null for nodes of other files. */
export function blockFingerprint (node: PMNode): string | null {
  const a = node.attrs ?? {}
  switch (node.type) {
    case 'codeBlock':
      return JSON.stringify(['c', a.language || null, codeText(node)])
    case 'asciidocDiagram':
      return JSON.stringify(['d', null, codeText(node)])
    case 'asciidocInclude':
      return JSON.stringify(['inc', a.target ?? '', a.options ?? ''])
    case 'asciidocImage':
      return JSON.stringify(['i', a.target ?? '', a.alt || '', a.width || null, a.title || null])
    case 'horizontalRule':
      return '["hr"]'
    case 'asciidocPageBreak':
      return '["pb"]'
    default:
      return null
  }
}

/**
 * Prefix and body of a new or edited block, null for nodes of other files. An image without a
 * target has no AsciiDoc form and gives an empty string.
 */
export function writeBlock (node: PMNode, src?: Written): string | null {
  switch (node.type) {
    case 'codeBlock':
    case 'asciidocDiagram':
      return writeCode(node, src)
    case 'asciidocInclude':
      return writeInclude(node, src)
    case 'asciidocImage':
      return writeImage(node, src)
    case 'horizontalRule':
      return src ? src.prefix + src.body : "'''"
    case 'asciidocPageBreak':
      return src ? src.prefix + src.body : '<<<'
    default:
      return null
  }
}

/**
 * The prefix for a node of another type. Tiptap keeps the attributes when the author turns a code
 * block into a paragraph; its `[source,java]` or `[plantuml]` would make the paragraph code again.
 */
export function textPrefix (src: SourceAttrs): string {
  if (!isCode(src.body)) return src.prefix
  return src.prefix.split('\n').filter((l) => !/^\[(?:,|[\w-]+[,%#.\]])/.test(l)).join('\n')
}

/** The delimiter, made longer until no line of the content closes the block too early. */
export function growDelimiter (delimiter: string, content: string[]): string {
  while (content.some((l) => l.trimEnd() === delimiter)) delimiter += delimiter[0]
  return delimiter
}

// --- Code blocks ---------------------------------------------------------------------------------

function readCode (block: any, prefix: string, rest: string[]): ParsedBlock | null {
  const style = block.getStyle()
  const m = rest[0].match(CODE_OPEN)
  if (!m) return null
  const diagram = style && !CODE_STYLES.includes(style)
  const close = rest.findIndex((l, i) => i > 0 && l.trimEnd() === (m[1] ?? m[2]))
  if (close < 0) return null
  const body = rest.slice(1, close)
  // The editor works with "\n" only and would lose the "\r" of a CRLF file.
  if (body.some((l) => l.includes('\r'))) return null
  const language = (style === 'source' && block.getAttribute('language')) || null
  if (m[2] && ((m[3] || null) !== language || codeLines(prefix.split('\n')).length)) return null
  // The delimiter found here must be the one Asciidoctor used. The converted lines can only tell by
  // their number, and only without directives; a delimiter inside a condition may not count.
  const directives = body.filter((l) => /^(ifdef|ifndef|ifeval|endif|include)::/.test(l))
  if (directives.length) {
    const opened = directives.filter((l) => /^(ifdef|ifndef)::.*\[\s*\]\s*$|^ifeval::/.test(l)).length
    if (opened !== directives.filter((l) => l.startsWith('endif::')).length) return null
  } else if (block.lines.length !== body.length) return null
  const text = body.join('\n')
  return { node: { ...(diagram ? { type: 'asciidocDiagram', attrs: { kind: style } } : { type: 'codeBlock', attrs: { language } }), ...(text ? { content: [{ type: 'text', text }] } : {}) }, length: close + 1 }
}

function codeText (node: PMNode): string {
  return (node.content ?? []).map((t) => t.text ?? '').join('')
}

/** Whether the source is a delimited code block, not that of a paragraph turned into one. */
function isCode (body: string): boolean {
  const lines = body.split('\n')
  const m = lines[0].match(CODE_OPEN)
  return !!m && lines.length > 1 && lines[lines.length - 1].trimEnd() === (m[1] ?? m[2])
}

function writeCode (node: PMNode, src?: Written): string {
  const text = codeText(node)
  const diagram = node.type === 'asciidocDiagram'
  const wanted = String((!diagram && node.attrs?.language) || '')
  // A language that would break the attribute list is not written.
  const language = /^[^\s,"'=[\]`]+$/.test(wanted) ? wanted : ''
  const content = text ? text.split('\n') : []
  if (!src || !isCode(src.body)) {
    const delimiter = growDelimiter('----', content)
    const style = diagram ? node.attrs?.kind ?? 'plantuml' : language && `source,${language}`
    return [...(style ? [`${src?.prefix ?? ''}[${style}]`, delimiter] : [(src?.prefix ?? '') + delimiter]), ...content, delimiter].join('\n')
  }
  const lines = src.body.split('\n')
  const languageBefore: string | null = JSON.parse(src.fingerprint)[1]
  // An empty text stands for no line and for one blank line: as long as it is empty, as written.
  const body = text === lines.slice(1, -1).join('\n') ? lines.slice(1, -1) : content
  const relabel = (wanted || null) !== languageBefore && (!wanted || !!language)
  let prefix = src.prefix
  let open = lines[0]
  let close = lines[lines.length - 1]
  const fence = open.startsWith('```')
  if (relabel) {
    if (fence) open = '```' + language
    else prefix = writeLanguage(prefix, language)
  }
  const delimiter = fence ? '```' : open.trimEnd()
  if (body.some((l) => l.trimEnd() === delimiter)) {
    if (fence) {
      // Asciidoctor knows fences of exactly three characters, so a longer one is no way out.
      const name = open.slice(3).trimEnd()
      if (name) prefix += `[source,${name}]\n`
    }
    open = close = growDelimiter(fence ? '----' : delimiter, body)
  }
  return prefix + [open, ...body, close].join('\n')
}

/** Indexes of the `[source...]` and `[,lang]` lines. */
function codeLines (lines: string[]): number[] {
  return lines.flatMap((l, i) => (/^\[(source\b|\s*,)/.test(l) ? [i] : []))
}

/** Changes the language in the metadata lines; they stay as they are if its place is not clear. */
function writeLanguage (prefix: string, language: string): string {
  const lines = prefix.split('\n')
  const at = codeLines(lines)
  if (!at.length) return language ? `${prefix}[source,${language}]\n` : prefix
  const line = lines[at[0]]
  if (at.length > 1 || /\blanguage\s*=/.test(line)) return prefix
  const token = line.match(/^(\[[^,\]"']*,\s*)([^\s,"'=[\]]+)(\s*(?:,.*)?\]\s*)$/)
  // `[source]`, or `[source,subs=...]` where the second place holds a named attribute.
  const none = line.match(/^(\[source[^,\]"']*)((?:,\s*[\w-]+\s*=.*)?\]\s*)$/)
  if (token) {
    if (language) lines[at[0]] = token[1] + language + token[3]
    // Without a language the comma goes too, unless more positions follow it.
    else lines[at[0]] = (token[1].replace(/,\s*$/, '').replace(/^\[$/, '[source')) + (/^\s*,/.test(token[3]) ? ',' : '') + token[3].trimStart()
  } else if (none && language) lines[at[0]] = `${none[1]},${language}${none[2]}`
  return lines.join('\n')
}

// --- Includes ------------------------------------------------------------------------------------

const INCLUDE = /^include::([^\s[](?:[^[]*[^\s[])?)\[(.*)\]([ \t]*)$/

/** An include on its own. Without file access Asciidoctor reads it as a paragraph with a link. */
function readInclude (block: any, rest: string[]): ParsedBlock | null {
  const m = rest[0].match(INCLUDE)
  if (!m || rest[1]?.trim() || block.lines?.length !== 1 || !/^link:/.test(block.lines[0])) return null
  return { node: { type: 'asciidocInclude', attrs: { target: m[1], options: m[2] } }, length: 1 }
}

function writeInclude (node: PMNode, src?: Written): string {
  const oneLine = (v: unknown) => String(v ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join(' ')
  const target = oneLine(node.attrs?.target).replaceAll('[', '%5B')
  if (!target) return ''
  const old = src?.body.match(INCLUDE)
  const options = old && old[2] === node.attrs?.options ? old[2] : oneLine(node.attrs?.options)
  return `${src?.prefix ?? ''}include::${target}[${options}]${old?.[3] ?? ''}`
}

// --- Document header -----------------------------------------------------------------------------

const DOCUMENT_TITLE = /^= +(\S.*)$/

/**
 * Splits the source before the first block around the document title, or null if there is no
 * title line or it depends on a condition. `title` is what Asciidoctor read as the title.
 */
export function splitHeader (source: string, title: unknown): { before: string[]; line: string; title: string; after: string[] } | null {
  const lines = source.split('\n')
  const at = lines.findIndex((l) => DOCUMENT_TITLE.test(l))
  if (at < 0) return null
  const text = lines[at].match(DOCUMENT_TITLE)![1].trimEnd()
  let depth = 0
  for (const l of lines.slice(0, at)) {
    if (/^(ifdef|ifndef)::.*\[\s*\]\s*$|^ifeval::/.test(l)) depth++
    else if (l.startsWith('endif::')) depth--
  }
  return depth === 0 && text === title ? { before: lines.slice(0, at), line: lines[at], title: text, after: lines.slice(at + 1) } : null
}

type HeaderPart = 'before' | 'after'

/** The lines before and after the document title, for editing; `write` gives the changed `src`. */
export function headerSource (src: SourceAttrs | null | undefined): Record<HeaderPart, string> & { write (part: HeaderPart, text: string): SourceAttrs } {
  const prefix = src?.prefix ?? ''
  const gap = src?.gap ?? ''
  // The blank lines at the end separate the header from the text: they are not up for editing.
  const end = gap.match(/\s*$/)![0]
  return {
    before: prefix.trimEnd(),
    after: gap.trim(),
    write (part, text) {
      const base = src ?? { prefix, gap, body: '', fingerprint: '', width: 0 }
      const own = text.trim()
      if (part === 'before') return { ...base, prefix: own ? own + (prefix.match(/\s*$/)![0] || '\n') : '' }
      return { ...base, gap: own ? `\n${own}${end || '\n'}` : end || '\n' }
    },
  }
}

// --- Block images --------------------------------------------------------------------------------

/** One entry of an attribute list; `from` and `to` enclose the value with its quotes. */
type Entry = { name: string | null; value: string; quote: string; start: number; from: number; to: number; end: number }

/** The places of `alt`, `width` and `title` in the macro. */
type Key = { name: string; position: number }
const ALT: Key = { name: 'alt', position: 0 }
const WIDTH: Key = { name: 'width', position: 1 }
const MACRO_TITLE: Key = { name: 'title', position: -1 }

/** An attribute list by Asciidoctor's rules, or null if it has a form not covered here. */
function parseEntries (list: string): Entry[] | null {
  const entries: Entry[] = []
  if (!list.trim()) return entries
  for (let start = 0; ;) {
    const lead = list.slice(start).match(/^[ \t]*(?:([\p{L}\p{N}_][\p{L}\p{N}_.-]*)[ \t]*=[ \t]*)?/u)!
    const from = start + lead[0].length
    const quote = /^["']/.test(list.slice(from)) ? list[from] : ''
    let to: number
    let value: string
    if (quote) {
      const m = list.slice(from).match(quote === '"' ? /^"(|.*?[^\\])"(?=[ \t]*(?:,|$))/ : /^'(|.*?[^\\])'(?=[ \t]*(?:,|$))/)
      if (!m) return null
      to = from + m[0].length
      value = m[1].replaceAll('\\' + quote, quote)
    } else {
      value = list.slice(from).match(/^[^,]*/)![0].trimEnd()
      to = from + value.length
    }
    const comma = list.indexOf(',', to)
    const end = comma < 0 ? list.length : comma
    entries.push({ name: lead[1] ?? null, value, quote, start, from, to, end })
    if (comma < 0) return entries
    start = comma + 1
  }
}

const findEntries = (entries: Entry[], key: Key) => entries.filter((e, i) => (e.name ? e.name === key.name : i === key.position))

/** The value of `key`: null if it is not written, undefined if it is written twice. */
function entryValue (entries: Entry[], key: Key): string | null | undefined {
  const found = findEntries(entries, key)
  return found.length > 1 ? undefined : found[0]?.value ?? null
}

function writeValue (value: string, quote: string, named: boolean): string {
  const plain = !/[,=[\]"]|^'|^\s|\s$/.test(value) && !(named && (!value || value === 'None'))
  if (plain && quote !== '"') return value
  // A backslash right before the closing quote would escape it.
  return `"${value.replaceAll('"', '\\"').replace(/\\$/, '\\ ')}"`
}

/** Sets or removes one value and leaves every other character of the list alone. */
function setEntry (list: string, key: Key, value: string): string {
  const entries = parseEntries(list) ?? []
  const entry = findEntries(entries, key)[0]
  if (value) {
    if (entry) return list.slice(0, entry.from) + writeValue(value, entry.quote, !!entry.name) + list.slice(entry.to)
    if (!entries.length) return key === ALT ? writeValue(value, '', false) : `${key.name}=${writeValue(value, '', true)}`
    // In front of named attributes only: a new first entry must not move a positional one.
    if (key === ALT && entries.every((e) => e.name)) return `${writeValue(value, '', false)},${list}`
    return `${list},${key.name}=${writeValue(value, '', true)}`
  }
  if (!entry) return list
  const i = entries.indexOf(entry)
  if (i === entries.length - 1) return list.slice(0, Math.max(0, entry.start - 1))
  // Positional attributes after it keep their place only if the comma stays.
  if (entries.slice(i + 1).some((e) => !e.name)) return list.slice(0, entry.start) + list.slice(entry.end)
  const after = list.slice(entry.end + 1)
  return list.slice(0, entry.start) + (i ? after : after.trimStart())
}

function readImage (block: any, prefix: string, rest: string[]): ParsedBlock | null {
  const image = imageAttrs(prefix, rest[0])
  if (!image) return null
  // Asciidoctor must agree, otherwise the value comes from somewhere else (an attribute line above,
  // for example) or is written in a way that is not covered. References are resolved there and
  // kept here, so they cannot be compared.
  const agrees = (value: string | null, name: string) =>
    /\{/.test(value ?? '') || (value ?? '') === (block.getAttribute(name) || '')
  if (image.alt ? !agrees(image.alt, 'alt') : (block.getAttribute('alt') || '') !== (block.getAttribute('default-alt') || '')) return null
  if (!agrees(image.width, 'width') || !!block.getTitle() !== !!image.title) return null
  return { node: { type: 'asciidocImage', attrs: image }, length: 1 }
}

function imageAttrs (prefix: string, line: string): { target: string; alt: string; width: string | null; title: string | null } | null {
  const m = line.match(IMAGE)
  const entries = m && parseEntries(m[2])
  if (!m || !entries) return null
  const alt = entryValue(entries, ALT)
  const width = entryValue(entries, WIDTH)
  const title = entryValue(entries, MACRO_TITLE)
  if (alt === undefined || width === undefined || title === undefined) return null
  // Asciidoctor prefers the title in the macro to the line above.
  const above = prefix.split('\n').filter((l) => TITLE.test(l)).pop()
  return { target: m[1], alt: alt ?? '', width: width || null, title: title || above?.slice(1).trimEnd() || null }
}

function writeImage (node: PMNode, src?: Written): string {
  const oneLine = (v: unknown) => String(v ?? '').replace(/\s*\n\s*/g, ' ')
  const before = src && imageAttrs(src.prefix, src.body)
  const m = before && src.body.match(IMAGE)
  // The macro ends its target at the first "[".
  const target = oneLine(node.attrs?.target).trim().replaceAll('[', '%5B') || before?.target
  if (!target) return ''
  const alt = oneLine(node.attrs?.alt)
  const width = oneLine(node.attrs?.width).trim()
  const title = oneLine(node.attrs?.title).trim()
  let prefix = src?.prefix ?? ''
  let list = m ? m[2] : ''
  if (alt !== (before?.alt ?? '')) list = setEntry(list, ALT, alt)
  if (width !== (before?.width ?? '')) list = setEntry(list, WIDTH, width)
  if (title !== (before?.title ?? '')) {
    if (findEntries(parseEntries(list) ?? [], MACRO_TITLE).length) list = setEntry(list, MACRO_TITLE, title)
    else prefix = writeTitle(prefix, title)
  }
  return `${prefix}image::${target}[${list}]${m ? m[3] : ''}`
}

/** Replaces, adds or removes the `.Title` line. */
function writeTitle (prefix: string, title: string): string {
  // A leading "." would read as a delimiter or a list, so it does not come first.
  const line = '.' + (title.startsWith('.') ? '{empty}' : '') + title
  const lines = prefix.split('\n')
  const at = lines.findLastIndex((l) => TITLE.test(l))
  if (at < 0) return title ? `${line}\n${prefix}` : prefix
  lines.splice(at, 1, ...(title ? [line] : []))
  return lines.join('\n')
}

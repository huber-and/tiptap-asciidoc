/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Inline AsciiDoc <-> ProseMirror inline nodes, for the supported subset: strong, emphasis,
// monospace, links, hard line breaks. Parsing goes through Asciidoctor's own inline conversion (so
// the reading is Asciidoctor's), then a tiny HTML reader that accepts only the tags this subset
// produces. Other markup in the text (images, footnotes, passthroughs, anchors, ...) becomes an
// inline atom that keeps its source, so the text around it stays editable.

export type Mark =
  | { type: 'bold' | 'italic' | 'code'; attrs?: { unconstrained?: boolean; literal?: boolean } }
  | { type: 'link'; attrs: { href: string } }
  | { type: 'xref'; attrs: { target: string; form: 'macro' | 'angle' | 'macro-auto' | 'angle-auto' } }

/** Cross-references travel through Asciidoctor as links to this placeholder origin. */
export const XREF_ORIGIN = 'https://xref.invalid/'

/**
 * Replaces cross-references that have link text with placeholder links, so Asciidoctor's inline
 * conversion keeps their target and form. References without text stay as they are (and make the
 * block an island: their text is derived from the target, not written by the author).
 */
export function protectXrefs (text: string): string {
  const ph = (t: string, form: string, label: string) => `${XREF_ORIGIN}${encodeURIComponent(JSON.stringify({ t, form }))}[${label}]`
  return text
    .replace(/xref:([^\s\[]+)\[([^\]]*)\]/g, (_, t, label) => (label ? ph(t, 'macro', label) : ph(t, 'macro-auto', t)))
    .replace(/<<([^<>,\n]+),\s*([^>]+)>>/g, (_, t, label) => ph(t, 'angle', label))
    .replace(/<<([^<>,\n]+)>>/g, (_, t) => ph(t, 'angle-auto', t))
}
export type TextNode = { type: 'text'; text: string; marks?: Mark[] }
export type InlineNode =
  | TextNode
  | { type: 'asciidocInline'; attrs: { source: string }; marks?: Mark[] }
  | { type: 'hardBreak'; marks?: Mark[] }

/** A hard line break is written as ` +` at the end of a line. */
const BREAK = ' +\n'

/** Any inline node as the AsciiDoc text it stands for; atoms are never escaped or reformatted. */
function asText (n: InlineNode): TextNode {
  const text = n.type === 'text' ? n.text : n.type === 'hardBreak' ? BREAK : n.attrs.source
  return { type: 'text', text, marks: n.marks }
}

/** Joins the lines of a text to one line; only hard line breaks keep their newline. */
export function joinLines (text: string): string {
  return text.trim().split(/ \+[ \t]*\n\s*/).map((part) => part.replace(/\s*\n\s*/g, ' ')).join(BREAK)
}

const BRACKETS = String.raw`\[(?:\\\]|[^\]])*\]`

/**
 * Markup outside the subset, in the order Asciidoctor gives it precedence. A monospace span comes
 * last: it is matched only to be skipped, so nothing inside it is taken for markup.
 */
const FRAGMENT = new RegExp(
  [
    String.raw`(?<break> \+[ \t]*\n\s*)`,
    String.raw`\+\+\+[\s\S]+?\+\+\+|\+\+[\s\S]+?\+\+`,
    String.raw`(?<![\w`+'`'+String.raw`\\])`+'`'+String.raw`\+(?<literal>\S|\S[^`+'`'+String.raw`]*?\S)\+`+'`'+String.raw`(?![\w`+'`'+String.raw`])`,
    String.raw`(?<![\w\\])(?:pass|image|icon|kbd|btn|menu|footnote|footnoteref|stem|latexmath|asciimath|anchor|indexterm2?|link|mailto):(?!:)[^\s\[]*${BRACKETS}`,
    // Links with a window or role, or without text: the subset has no place for these.
    String.raw`(?<![\w\\])https?:\/\/[^\s\[\]<>]+\[(?:(?:\\\]|[^\]])*(?:\^|(?:window|role|opts)=(?:\\\]|[^\]])*))?\]`,
    String.raw`(?<![\w.%+\/\\:-])[\w.%+-]+@[\w-]+(?:\.[\w-]+)+`,
    String.raw`\[\[[^\[\]]+\]\]|\(\(\(?[^()]+\)?\)\)`,
    // Typographic quotes, then spans with a role.
    '"`[^`]+`"|\'`[^`]+`\'',
    String.raw`\[[^\[\]\s]+\](?<q>##?|\*\*?|__?|`+'``?'+String.raw`)(?=\S)[\s\S]*?\S\k<q>`,
    String.raw`##[\s\S]+?##|(?<![\w&;:}#\\])#(?:[^\s#]|[^\s#][^#]*[^\s#])#(?![\w#])`,
    String.raw`(?<!\\)\^[^\s^]+\^|(?<!\\)~[^\s~]+~`,
    String.raw`(?<![\w\\`+'`'+String.raw`+])\+(?:[^\s+]|[^\s+][^+]*[^\s+])\+(?![\w+])`,
    '(?<code>`[^`]+`)',
  ].join('|'),
  'g'
)

/** Private-use characters stand for the atoms while Asciidoctor converts the text around them. */
const ATOM = /[\uE000-\uF8FF]/

/**
 * Inline source -> nodes, or null if the subset (with atoms) cannot represent it. `convert` is
 * Asciidoctor's inline conversion. Accepted only if regenerating gives back the source, and, with
 * atoms, only if Asciidoctor reads the text around them the same way with and without them.
 */
export function parseInline (text: string, convert: (s: string) => string): InlineNode[] | null {
  const source = joinLines(text)
  const hasBreak = source.includes('\n')
  const html = convert(protectXrefs(text))
  if (!hasBreak) {
    const nodes = htmlToInline(html)
    if (nodes?.length && matchForms(nodes, source)) return nodes
  }
  if (ATOM.test(text)) return null
  const atoms: { node: InlineNode; html: string }[] = []
  const reduced = text.replace(FRAGMENT, (m, ...args) => {
    const groups = args[args.length - 1] as Record<string, string | undefined>
    if (groups.code || atoms.length > 6000) return m
    const node: InlineNode = groups.break
      ? { type: 'hardBreak' }
      : groups.literal
        ? { type: 'text', text: joinLines(groups.literal), marks: [{ type: 'code', attrs: { literal: true } }] }
        : { type: 'asciidocInline', attrs: { source: joinLines(m) } }
    atoms.push({ node, html: groups.break ? m : convert(protectXrefs(m)) })
    return String.fromCharCode(0xe000 + atoms.length - 1)
  })
  if (!atoms.length) return null
  const reducedHtml = convert(protectXrefs(reduced))
  const at = (c: string) => atoms[c.charCodeAt(0) - 0xe000]
  if (plain(reducedHtml.replace(new RegExp(ATOM, 'g'), (c) => at(c)?.html ?? c)) !== plain(html)) return null
  const nodes = htmlToInline(reducedHtml, (c) => at(c).node)
  return nodes?.length && matchForms(nodes, source) ? nodes : null
}

/** Footnotes are numbered through the document, so their numbers differ between two conversions. */
function plain (html: string): string {
  return html.replace(/<sup class="footnote[\s\S]*?<\/sup>/g, '<sup></sup>')
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decode (s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
    return ENTITIES[e] ?? m
  })
}

/**
 * Converted inline HTML -> nodes, or null if it contains anything outside the subset. `atom` gives
 * the node for a placeholder character.
 */
export function htmlToInline (html: string, atom?: (placeholder: string) => InlineNode): InlineNode[] | null {
  const out: InlineNode[] = []
  const stack: Mark[] = []
  const re = /<(\/?)([a-z]+)([^>]*)>|([^<]+)/gi
  let m: RegExpExecArray | null
  // A link that Asciidoctor finds in monospace text (`http://...`) is no link the author wrote.
  let ignored = 0
  const push = (text: string) => {
    const code = stack.find((x) => x.type === 'code')
    const others = stack.filter((x) => x !== code)
    // Editors do not combine monospace with other marks (Tiptap's `code` excludes all).
    if (code && others.length) out.push({ type: 'asciidocInline', attrs: { source: `\`${text}\`` }, marks: others })
    else out.push(stack.length ? { type: 'text', text, marks: [...stack] } : { type: 'text', text })
  }
  while ((m = re.exec(html))) {
    if (m[4] != null) {
      for (const part of decode(m[4].replace(/\n/g, ' ')).split(atom ? /([\uE000-\uF8FF])/ : /(?!)/)) {
        if (!part) continue
        if (!atom || !ATOM.test(part)) {
          push(part)
          continue
        }
        const node = atom(part)
        if (stack.some((x) => x.type === 'code')) return null
        if (!stack.length) out.push({ ...node })
        else if (node.type === 'text') out.push({ type: 'asciidocInline', attrs: { source: `\`+${node.text}+\`` }, marks: [...stack] })
        else out.push({ ...node, marks: [...stack] })
      }
      continue
    }
    const [, close, tag, attrs] = m
    const type = tag === 'strong' ? 'bold' : tag === 'em' ? 'italic' : tag === 'code' ? 'code' : tag === 'a' ? 'link' : null
    if (!type) return null
    const inCode = stack.some((x) => x.type === 'code')
    if (type === 'link' && inCode && (close ? ignored : /class="bare"/.test(attrs))) {
      ignored += close ? -1 : 1
      continue
    }
    if (!close && inCode) return null
    if (close) {
      const open = stack.pop()?.type
      if (open !== type && !(type === 'link' && open === 'xref')) return null
      continue
    }
    if (type === 'link') {
      const href = attrs.match(/href="([^"]*)"/)?.[1]
      // Only plain links: xrefs, anchors and links with roles or windows are not round-trippable here.
      if (!href || /target=|data-/.test(attrs) || !/^(https?|mailto):/.test(href)) return null
      const url = decode(href)
      if (url.startsWith(XREF_ORIGIN)) {
        const { t, form } = JSON.parse(decodeURIComponent(url.slice(XREF_ORIGIN.length)))
        stack.push({ type: 'xref', attrs: { target: t, form } })
      } else {
        if (/class=/.test(attrs) && !/class="bare"/.test(attrs)) return null
        stack.push({ type: 'link', attrs: { href: url } })
      }
    } else {
      if (attrs.trim()) return null
      stack.push({ type } as Mark)
    }
  }
  return stack.length ? null : merge(out)
}

function merge (nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = []
  for (const n of nodes) {
    const last = out[out.length - 1]
    if (last?.type === 'text' && n.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(n.marks ?? [])) last.text += n.text
    else out.push({ ...n })
  }
  return out
}

const WORD = /[\p{L}\p{N}_]/u

/**
 * Inline nodes -> inline AsciiDoc on one line (a hard break adds a line). Constrained markup where
 * the boundaries allow it.
 */
export function inlineToAsciiDoc (inline: InlineNode[]): string {
  const nodes = inline.map(asText)
  let out = ''
  // Group runs by link first (links wrap formatted text), then apply formatting marks.
  for (let i = 0; i < nodes.length; ) {
    const xref = nodes[i].marks?.find((m) => m.type === 'xref') as Extract<Mark, { type: 'xref' }> | undefined
    const link = nodes[i].marks?.find((m) => m.type === 'link') as Extract<Mark, { type: 'link' }> | undefined
    let j = i + 1
    if (xref) while (j < nodes.length && nodes[j].marks?.some((m) => m.type === 'xref' && m.attrs.target === xref.attrs.target)) j++
    else if (link) while (j < nodes.length && nodes[j].marks?.some((m) => m.type === 'link' && m.attrs.href === link.attrs.href)) j++
    else while (j < nodes.length && !nodes[j].marks?.some((m) => m.type === 'link' || m.type === 'xref')) j++
    const run = nodes.slice(i, j)
    // Constrained markup must not touch a word character outside the run either.
    const after = nodes[j]?.text[0] ?? ''
    if (xref) {
      const inner = formatted(run.map((n) => ({ ...n, marks: n.marks?.filter((x) => x.type !== 'xref') })), '')
      const text = run.map((n) => n.text).join('')
      // A reference without own text shows its target; it is written back without text while the
      // author has not changed that.
      const auto = xref.attrs.form.endsWith('-auto') && text === xref.attrs.target && !run.some((n) => n.marks?.some((x) => x.type !== 'xref'))
      const angle = xref.attrs.form.startsWith('angle')
      out += angle
        ? auto ? `<<${xref.attrs.target}>>` : `<<${xref.attrs.target},${inner}>>`
        : auto ? `xref:${xref.attrs.target}[]` : `xref:${xref.attrs.target}[${macroText(inner)}]`
    } else if (link) {
      const text = run.map((n) => n.text).join('')
      const inner = formatted(run.map((n) => ({ ...n, marks: n.marks?.filter((x) => x.type !== 'link') })), '')
      out += text === link.attrs.href && !run.some((n) => n.marks?.some((x) => x.type !== 'link')) ? link.attrs.href : `${link.attrs.href}[${macroText(inner)}]`
    } else {
      out += formatted(run, out, after)
    }
    i = j
  }
  return out
}

const DELIMITER = { bold: '*', italic: '_', code: '`' } as const
type Format = keyof typeof DELIMITER

/**
 * Text with formatting marks. The mark that spans the most nodes is the outer one, so that
 * `*a _b_ c*` is written as one strong span; with equal spans strong is outside emphasis.
 */
function formatted (nodes: TextNode[], before: string, after = ''): string {
  let out = ''
  for (let i = 0; i < nodes.length; ) {
    let outer: Format | null = null
    let end = i + 1
    for (const type of ['bold', 'italic', 'code'] as const) {
      let j = i
      while (j < nodes.length && nodes[j].marks?.some((m) => m.type === type)) j++
      if (j > i && (!outer || j > end)) [outer, end] = [type, j]
    }
    if (!outer) {
      out += nodes[i++].text
      continue
    }
    const run = nodes.slice(i, end)
    const own = run.map((n) => n.marks!.find((m) => m.type === outer)! as Extract<Mark, { type: Format }>)
    const d = DELIMITER[outer]
    const inner = formatted(run.map((n) => ({ ...n, marks: n.marks!.filter((m) => m.type !== outer) })), d, d)
    // `+text+` in monospace: nothing in the text is read as markup.
    const s = own.some((m) => m.attrs?.literal) ? `+${inner}+` : inner
    const prev = (before + out).slice(-1)
    const next = nodes[end]?.text[0] ?? after
    const constrained = !WORD.test(prev) && !WORD.test(next) && !/^\s|\s$/.test(s)
    // The author's form wins where it is valid: `**x**` stays unconstrained even where `*x*` would do.
    out += !constrained || own.some((m) => m.attrs?.unconstrained) ? `${d}${d}${s}${d}${d}` : `${d}${s}${d}`
    i = end
  }
  return out
}

/**
 * Marks formatting written in unconstrained form (`**x**`) where the constrained one would also be
 * valid, so regenerating gives back the source. Returns false if the source still is not matched.
 */
export function matchForms (nodes: InlineNode[], source: string): boolean {
  const firstDiff = () => {
    const out = inlineToAsciiDoc(nodes)
    let i = 0
    while (i < out.length && i < source.length && out[i] === source[i]) i++
    return i === out.length && i === source.length ? Infinity : i
  }
  let best = firstDiff()
  for (const n of nodes) {
    for (const m of n.marks ?? []) {
      if (best === Infinity) return true
      if (m.type !== 'bold' && m.type !== 'italic' && m.type !== 'code') continue
      const attrs = (m as any).attrs
      if (attrs?.unconstrained) continue
      ;(m as any).attrs = { ...attrs, unconstrained: true }
      const d = firstDiff()
      if (d > best) best = d
      else if (attrs) (m as any).attrs = attrs
      else delete (m as any).attrs
    }
  }
  return best === Infinity
}

/**
 * Text between the brackets of a macro. A closing bracket is escaped. A backslash at the end would
 * escape the macro's own bracket and pull the text after it into the link, and AsciiDoc has no
 * escape for it, so it is written as a character reference. All
 * backslashes at the end are: one left before the reference would escape that.
 */
function macroText (s: string): string {
  return s.replace(/]/g, '\\]').replace(/\\+$/, (b) => '&#92;'.repeat(b.length))
}

/**
 * Words of a regenerated text. A word that ends a line because of a hard break carries the newline.
 */
export function words (text: string): string[] {
  return text.replace(/ \+\n/g, ' +\n ').split(' ').filter(Boolean)
}

/** Wraps a one-line paragraph to a width, keeping words whole. */
export function wrap (text: string, width: number): string[] {
  const lines: string[] = []
  let current: string[] = []
  const flush = () => {
    if (current.length) lines.push(current.join(' '))
    current = []
  }
  for (const word of words(text)) {
    if (word === '+\n') {
      current.push('+')
      flush()
      continue
    }
    if (current.length && current.join(' ').length + 1 + word.length > width) {
      // A plus sign at the end of a line would become a hard break: it moves to the next line.
      const plus = current.length > 1 && current[current.length - 1] === '+' ? [current.pop()!] : []
      flush()
      current = plus
    }
    current.push(word)
  }
  flush()
  return lines
}

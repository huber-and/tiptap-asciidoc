/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Inline AsciiDoc <-> ProseMirror text with marks, for the supported subset: strong, emphasis,
// monospace, links. Parsing goes through Asciidoctor's own inline conversion (so the reading is
// Asciidoctor's), then a tiny HTML reader that accepts only the tags this subset produces.

export type Mark =
  | { type: 'bold' | 'italic' | 'code'; attrs?: { unconstrained?: boolean } }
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
    .replace(/<<([^>,\s]+),\s*([^>]+)>>/g, (_, t, label) => ph(t, 'angle', label))
    .replace(/<<([^>,\s]+)>>/g, (_, t) => ph(t, 'angle-auto', t))
}
export type TextNode = { type: 'text'; text: string; marks?: Mark[] }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decode (s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
    return ENTITIES[e] ?? m
  })
}

/** Converted inline HTML -> text nodes, or null if it contains anything outside the subset. */
export function htmlToInline (html: string): TextNode[] | null {
  const out: TextNode[] = []
  const stack: Mark[] = []
  const re = /<(\/?)([a-z]+)([^>]*)>|([^<]+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    if (m[4] != null) {
      const text = decode(m[4].replace(/\n/g, ' '))
      if (text) out.push(stack.length ? { type: 'text', text, marks: [...stack] } : { type: 'text', text })
      continue
    }
    const [, close, tag, attrs] = m
    const type = tag === 'strong' ? 'bold' : tag === 'em' ? 'italic' : tag === 'code' ? 'code' : tag === 'a' ? 'link' : null
    if (!type) return null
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

function merge (nodes: TextNode[]): TextNode[] {
  const out: TextNode[] = []
  for (const n of nodes) {
    const last = out[out.length - 1]
    if (last && JSON.stringify(last.marks ?? []) === JSON.stringify(n.marks ?? [])) last.text += n.text
    else out.push({ ...n })
  }
  return out
}

const WORD = /[\p{L}\p{N}_]/u

/** Text nodes -> inline AsciiDoc on one line. Constrained markup where the boundaries allow it. */
export function inlineToAsciiDoc (nodes: TextNode[]): string {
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

function formatted (nodes: TextNode[], before: string, after = ''): string {
  let out = ''
  nodes.forEach((n, idx) => {
    let s = escapeText(n.text)
    const prev = (before + out).slice(-1)
    const next = idx + 1 < nodes.length ? nodes[idx + 1].text[0] ?? '' : after
    const constrained = !WORD.test(prev) && !WORD.test(next) && !/^\s|\s$/.test(n.text)
    for (const mark of n.marks ?? []) {
      const d = mark.type === 'bold' ? '*' : mark.type === 'italic' ? '_' : mark.type === 'code' ? '`' : ''
      // The author's form wins where it is valid: `**x**` stays unconstrained even where `*x*` would do.
      const double = !constrained || (mark as any).attrs?.unconstrained
      if (d) s = double ? `${d}${d}${s}${d}${d}` : `${d}${s}${d}`
    }
    out += s
  })
  return out
}

/**
 * Marks formatting written in unconstrained form (`**x**`) where the constrained one would also be
 * valid, so regenerating gives back the source. Returns false if the source still is not matched.
 */
export function matchForms (nodes: TextNode[], source: string): boolean {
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
      ;(m as any).attrs = { unconstrained: true }
      const d = firstDiff()
      if (d > best) best = d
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

/** Characters that would start markup in plain text are not escaped in the subset; see `canRoundTrip`. */
function escapeText (s: string): string {
  return s
}

/** Wraps a one-line paragraph to a width, keeping words whole. */
export function wrap (text: string, width: number): string[] {
  const lines: string[] = []
  let current = ''
  for (const word of text.split(' ').filter(Boolean)) {
    if (current && current.length + 1 + word.length > width) {
      lines.push(current)
      current = word
    } else current = current ? `${current} ${word}` : word
  }
  if (current) lines.push(current)
  return lines
}

// Inline AsciiDoc <-> ProseMirror text with marks, for the supported subset: strong, emphasis,
// monospace, links. Parsing goes through Asciidoctor's own inline conversion (so the reading is
// Asciidoctor's), then a tiny HTML reader that accepts only the tags this subset produces.

export type Mark = { type: 'bold' | 'italic' | 'code' } | { type: 'link'; attrs: { href: string } }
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
      if (stack.pop()?.type !== type) return null
      continue
    }
    if (type === 'link') {
      const href = attrs.match(/href="([^"]*)"/)?.[1]
      // Only plain links: xrefs, anchors and links with roles or windows are not round-trippable here.
      if (!href || /class=|target=|data-/.test(attrs) || !/^(https?|mailto):/.test(href)) return null
      stack.push({ type: 'link', attrs: { href: decode(href) } })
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
    const link = nodes[i].marks?.find((m) => m.type === 'link') as Extract<Mark, { type: 'link' }> | undefined
    let j = i + 1
    if (link) while (j < nodes.length && nodes[j].marks?.some((m) => m.type === 'link' && m.attrs.href === link.attrs.href)) j++
    const run = nodes.slice(i, j)
    if (link) {
      const text = run.map((n) => n.text).join('')
      const inner = formatted(run.map((n) => ({ ...n, marks: n.marks?.filter((x) => x.type !== 'link') })), out)
      out += text === link.attrs.href && !run.some((n) => n.marks?.some((x) => x.type !== 'link')) ? link.attrs.href : `${link.attrs.href}[${inner.replace(/]/g, '\\]')}]`
    } else {
      out += formatted(run, out)
    }
    i = j
  }
  return out
}

function formatted (nodes: TextNode[], before: string): string {
  let out = ''
  nodes.forEach((n, idx) => {
    let s = escapeText(n.text)
    const prev = (before + out).slice(-1)
    const next = nodes[idx + 1]?.text[0] ?? ''
    const constrained = !WORD.test(prev) && !WORD.test(next) && !/^\s|\s$/.test(n.text)
    for (const mark of n.marks ?? []) {
      const d = mark.type === 'bold' ? '*' : mark.type === 'italic' ? '_' : mark.type === 'code' ? '`' : ''
      if (d) s = constrained ? `${d}${s}${d}` : `${d}${d}${s}${d}${d}`
    }
    out += s
  })
  return out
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

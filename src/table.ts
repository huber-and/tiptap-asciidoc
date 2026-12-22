/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// AsciiDoc tables (`|===`, cells separated by `|`) with cell-level source fidelity: every cell
// remembers where its specifier and its text sit in the source. Changing a cell replaces exactly
// that text; the table's layout, padding, specifiers and line breaks stay as written.
// A cell the editor cannot model (block content, literal text, several paragraphs, unsupported
// inline markup) is protected: it holds one `asciidocRaw` node with the cell's source. Only tables
// that cannot be read like Asciidoctor does (other separators, duplicated cells, preprocessor
// directives inside, incomplete rows) stay islands.

import type { InlineNode } from './inline.ts'

/** What a cell keeps of its source; travels with the cell when rows or columns are moved. */
export type CellSource = {
  /** The specifier as written, without the separator: `2+^`, `a`, or empty. */
  spec: string
  /** Style letter in effect (from the specifier or `cols`), empty for the default and the header row. */
  style: string
  /** Grid column when parsed, to adjust `cols` when columns are added or removed. */
  col: number
  /** The cell was protected when parsed. */
  raw?: true
  /** Comment lines in front of the cell's text, for a regenerated table. */
  comments?: string[]
}

/** Where a cell sits in the table's source: specifier, separator and text as character offsets. */
export type CellSpan = { at: number; bar: number; from: number; to: number; spec: string; style: string }

export type TableSource = {
  /** Source spans, in row order (header first). */
  cells: CellSpan[]
  /** `colspan.rowspan` of every cell, to detect structural edits (rows, columns, merged cells). */
  shape: string[][]
  header: boolean
  /** Style letters of the columns. */
  styles: string[]
  /** The records of the `cols` attribute, one per column, or null if there is none. */
  cols: string[] | null
  /** Comment lines after the last cell. */
  tail: string[]
}

/** A table cell as the writer needs it. `text` is AsciiDoc source with escaped separators. */
export type Cell = {
  text: string
  /** Contains something other than paragraphs. */
  raw: boolean
  /** Needs the AsciiDoc style (`a|`), because its content is more than its own protected source. */
  blocks: boolean
  header: boolean
  colspan: number
  rowspan: number
  source: CellSource | null
}

type Inline = (text: string) => InlineNode[] | null
type PMNode = { type: string; attrs?: Record<string, any>; content?: PMNode[] }

export const TABLE_DELIMITER = /^\|={3,}$/

// Asciidoctor's own cell specifier: span or duplication, alignment, style.
const SPAN = /^(\d+(?:\.\d*)?|(?:\d*\.)?\d+)([*+])/
const SPEC = '(?:(?:\\d+(?:\\.\\d*)?|(?:\\d*\\.)?\\d+)[*+])?(?:[<^>](?:\\.[<^>]?)?|(?:[<^>]?\\.)?[<^>])?[a-z]?'
const SPEC_ONLY = new RegExp(`^${SPEC}$`)
const SPEC_START = new RegExp(`^[ \\t]*(${SPEC})$`)
const SPEC_END = new RegExp(`[ \\t]+(${SPEC})$`)

const STYLES: Record<string, string> = { strong: 's', emphasis: 'e', monospaced: 'm', header: 'h', literal: 'l', asciidoc: 'a', verse: 'v' }
const styleLetter = (style: unknown): string => STYLES[String(style)] ?? ''

/** Asciidoctor drops these lines from a table, wherever they are. */
const isComment = (line: string) => line.startsWith('//') && !line.startsWith('///')

type Scanned = { at: number; bar: number; from: number; to: number; spec: string; text: string; before: string[]; inside: boolean }

/**
 * Finds the cells the way Asciidoctor's table parser does. A separator at the start of a line may
 * have its specifier before it; elsewhere the specifier needs a space in front.
 */
function scanCells (body: string[]): { cells: Scanned[]; tail: string[] } | null {
  const source = body.join('\n')
  const marks: { at: number; bar: number; spec: string }[] = []
  /** Comment lines since the last cell's text; they belong to the next cell. */
  let pending: string[] = []
  let offset = body[0].length + 1
  const last = source.length - body[body.length - 1].length
  for (const full of body.slice(1, -1)) {
    const line = full.trimEnd()
    const start = offset
    offset += full.length + 1
    if (isComment(line)) {
      if (!marks.length) pending.push(line)
      continue
    }
    let pos = 0
    const first = line.indexOf('|')
    const lead = first < 0 ? null : line.slice(0, first).match(SPEC_START)
    if (lead) {
      marks.push({ at: start + first - lead[1].length, bar: start + first, spec: lead[1] })
      pos = first + 1
    } else if (!marks.length && line) return null
    for (let bar = line.indexOf('|', pos); bar >= 0; bar = line.indexOf('|', pos)) {
      const before = line.slice(pos, bar)
      pos = bar + 1
      if (before.endsWith('\\')) continue
      const spec = before.match(SPEC_END)?.[1] ?? ''
      marks.push({ at: start + bar - spec.length, bar: start + bar, spec })
    }
  }
  const cells: Scanned[] = []
  marks.forEach((mark, i) => {
    const end = marks[i + 1]?.at ?? last
    const kept: string[] = []
    const before = pending
    pending = []
    let from = -1
    let to = -1
    let inside = false
    let at = mark.bar + 1
    for (const [k, line] of source.slice(at, end).split('\n').entries()) {
      if (k > 0 && isComment(line)) pending.push(line.trimEnd())
      else {
        kept.push(line.trimEnd())
        if (line.trim()) {
          if (from < 0) {
            from = at + line.length - line.trimStart().length
            before.push(...pending)
          } else if (pending.length) inside = true
          pending = []
          to = at + line.trimEnd().length
        }
      }
      at += line.length + 1
    }
    // An empty cell takes new text after the first space.
    if (from < 0) from = to = mark.bar + (/[ \t]/.test(source[mark.bar + 1] ?? '') ? 2 : 1)
    cells.push({ ...mark, from, to, text: kept.join('\n').replace(/\\\|/g, '|'), before, inside })
  })
  return { cells, tail: pending }
}

const spans = (spec: string): { colspan: number; rowspan: number; repeat: number } => {
  const m = spec.match(SPAN)
  const [col, row] = (m?.[1] ?? '').split('.').map((n) => (n ? Number(n) : 1))
  return m?.[2] === '*' ? { colspan: 1, rowspan: 1, repeat: col } : { colspan: col, rowspan: row ?? 1, repeat: 1 }
}

/**
 * The grid column of every cell, or null if the spans leave holes, overlap or reach out of the
 * table. The editor repairs such a table by itself, which would look like an edit.
 */
function place (rows: { colspan: number; rowspan: number }[][]): number[][] | null {
  const width = (rows[0] ?? []).reduce((n, c) => n + c.colspan, 0)
  const taken: number[] = Array(width).fill(0)
  const out: number[][] = []
  for (const row of rows) {
    const cols: number[] = []
    let c = 0
    for (const cell of row) {
      while (taken[c] > 0) c++
      cols.push(c)
      if (cell.colspan < 1 || cell.rowspan < 1) return null
      for (let k = 0; k < cell.colspan; k++, c++) {
        if (taken[c] !== 0) return null
        taken[c] = cell.rowspan
      }
    }
    if (taken.some((n) => n === 0)) return null
    taken.forEach((n, i) => (taken[i] = n - 1))
    out.push(cols)
  }
  return width && taken.every((n) => n === 0) ? out : null
}

const COLS = /(\bcols=)("[^"]*"|'[^']*'|[^\s,\]"']+)/

/** The records of `cols`, multipliers expanded as Asciidoctor does. */
function readCols (prefix: string): string[] | null {
  const value = prefix.split('\n').filter((l) => l.startsWith('[')).map((l) => l.match(COLS)?.[2]).filter((v) => v != null).pop()
  if (value == null) return null
  const text = value.replace(/^["']|["']$/g, '').replace(/ /g, '')
  if (/^\d+$/.test(text)) return Array(Number(text)).fill('1')
  return text.split(text.includes(',') ? ',' : ';').flatMap((record) => {
    const m = record.match(/^(\d+)\*(.*)$/)
    return m ? Array(Number(m[1])).fill(m[2]) : [record]
  })
}

const sameText = (text: unknown) => String(text ?? '').split('\n').map((l) => l.trimEnd()).join('\n').trim()

/** The inline content of a cell, or null if the cell has to be protected. */
function cellInline (cell: any, text: string, style: string, inline: Inline): InlineNode[] | null {
  if (!text) return []
  if (style === 'l' || style === 'v' || /\n\n/.test(text)) return null
  if (style === 'a') {
    const blocks = cell.inner_document?.getBlocks?.() ?? []
    if (text.includes('\n') || blocks.length !== 1 || blocks[0].getContext() !== 'paragraph' || blocks[0].lines?.[0] !== text) return null
  }
  const nodes = inline(text.split('\n').map((l) => l.trim()).join('\n'))
  // A hard line break must come back as one; joined to a single line it would be a plus sign.
  const breaks = text.match(/\s\+(?=\n)/g)?.length ?? 0
  return nodes && nodes.filter((n) => n.type === 'hardBreak').length === breaks ? nodes : null
}

/**
 * Builds a Tiptap table, or null. `block` is Asciidoctor's table; number, text and spans of its
 * cells must match what the scan found, so the reading is Asciidoctor's. `prefix` holds the
 * table's attribute lines.
 */
export function parseTable (body: string[], block: any, inline: Inline, prefix = ''): { node: PMNode; table: TableSource } | null {
  if (!TABLE_DELIMITER.test(body[0]?.trimEnd() ?? '') || body[body.length - 1]?.trimEnd() !== body[0].trimEnd()) return null
  if (block.getAttribute('format', 'psv') !== 'psv' || block.getAttribute('separator')) return null
  const scan = scanCells(body)
  if (!scan) return null
  const rows = block.getRows()
  const header = rows.getHead().length > 0
  const all: any[][] = [rows.getHead(), rows.getBody(), rows.getFoot()].flat()
  const number = (n: unknown) => (typeof n === 'number' ? n : 1)
  const shape = all.map((row) => row.map((c) => ({ colspan: number(c.colspan), rowspan: number(c.rowspan) })))
  const grid = place(shape)
  if (!grid || all.flat().length !== scan.cells.length) return null
  const source = body.join('\n')
  const cells: CellSpan[] = []
  const content: PMNode[] = []
  for (const [r, row] of all.entries()) {
    const nodes: PMNode[] = []
    for (const [c, cell] of row.entries()) {
      const found = scan.cells[cells.length]
      const { colspan, rowspan, repeat } = spans(found.spec)
      if (repeat !== 1 || colspan !== shape[r][c].colspan || rowspan !== shape[r][c].rowspan) return null
      const text = sameText(found.text)
      if (sameText(cell.text) !== text) return null
      const style = styleLetter(cell.getStyle?.())
      const nodesInline = found.inside ? null : cellInline(cell, text, style, inline)
      const span: CellSpan = { at: found.at, bar: found.bar, from: found.from, to: found.to, spec: found.spec, style }
      const own: CellSource = { spec: found.spec, style, col: grid[r][c] }
      if (found.before.length) own.comments = found.before
      let child: PMNode = nodesInline?.length ? { type: 'paragraph', content: nodesInline as any } : { type: 'paragraph' }
      if (!nodesInline) {
        // Leading spaces mean something in block content on its own line and in literal text.
        const line = source.lastIndexOf('\n', found.from - 1) + 1
        if (line > found.bar) span.from = line
        else if (style === 'l') span.from = found.bar + 1
        own.raw = true
        child = { type: 'asciidocRaw', attrs: { source: source.slice(span.from, span.to), gap: '' } }
      }
      cells.push(span)
      nodes.push({
        type: (header && r === 0) || style === 'h' ? 'tableHeader' : 'tableCell',
        attrs: { colspan, rowspan, cell: own },
        content: [child],
      })
    }
    content.push({ type: 'tableRow', content: nodes })
  }
  const styles: string[] = block.getColumns().map((c: any) => styleLetter(c.getStyle?.()))
  const cols = readCols(prefix)
  return {
    node: { type: 'table', content },
    table: {
      cells,
      shape: shape.map((row) => row.map((s) => `${s.colspan}.${s.rowspan}`)),
      header,
      styles,
      cols: cols?.length === styles.length ? cols : null,
      tail: scan.tail,
    },
  }
}

/** Escapes separators in text the author sees without the backslash. */
export const escapeCell = (text: string) => text.replace(/\|/g, '\\|')
/** Escapes separators in AsciiDoc source, where the author may have escaped them already. */
export const escapeSource = (source: string) => source.replace(/^(?:[ \t]*\n)+/, '').trimEnd().replace(/(?<!\\)\|/g, '\\|')

/** The cells of a Tiptap table, in row order. `cellText` gives the content as AsciiDoc. */
export function tableCells (node: PMNode, cellText: (cell: PMNode) => Pick<Cell, 'text' | 'raw' | 'blocks'>): Cell[][] {
  return (node.content ?? []).map((row) =>
    (row.content ?? []).map((cell) => ({
      ...cellText(cell),
      header: cell.type === 'tableHeader',
      colspan: cell.attrs?.colspan ?? 1,
      rowspan: cell.attrs?.rowspan ?? 1,
      source: cell.attrs?.cell ?? null,
    })))
}

/** What a table says, for the "edited" check: content, spans and specifiers. */
export function tableFingerprint (cells: Cell[][]): unknown {
  return cells.map((row) => row.map((c) => [c.text, c.raw, c.colspan, c.rowspan, c.source?.spec ?? '', c.source?.style ?? '']))
}

/** Whether the first row is a header only because of the blank line after it. */
function implicitHeader (body: string[]): boolean {
  const lines = body.slice(1, -1).map((l) => l.trimEnd()).filter((l) => !isComment(l))
  const next = lines.slice(1).find(Boolean)
  return !!lines[0] && lines[1] === '' && (next == null || SPEC_START.test(next.split('|')[0]) && next.includes('|'))
}

/** The specifier of a cell: as written, changed only where spans or style no longer fit. */
function specifier (cell: Cell, column: string, header: boolean): string {
  const spec = cell.source?.spec ?? ''
  const old = spans(spec)
  let span = spec.match(SPAN)?.[0] ?? ''
  if (old.colspan !== cell.colspan || old.rowspan !== cell.rowspan) {
    span = cell.colspan > 1 || cell.rowspan > 1 ? `${cell.colspan > 1 ? cell.colspan : ''}${cell.rowspan > 1 ? `.${cell.rowspan}` : ''}+` : ''
  }
  const align = spec.replace(SPAN, '').replace(/[a-z]$/, '')
  let style = spec.match(/[a-z]$/)?.[0] ?? ''
  // The header row has no styles. Elsewhere a cell that lands in a column with another style has
  // to say its own.
  if (!header) {
    const effective = style || column
    const wanted = cell.blocks ? 'a' : cell.source && !cell.header ? cell.source.style : effective
    if (wanted !== effective && !(style && !cell.blocks)) style = wanted || 'd'
  }
  return span + align + style
}

/**
 * Writes an edited table back: its attribute lines and its body. Same shape: only changed cells
 * are replaced in place. Otherwise the table is regenerated with one row per line, where cells
 * keep their specifiers and comments.
 */
export function writeTable (prefix: string, body: string[], src: TableSource, rows: Cell[][], before: string[][]): { prefix: string; body: string } {
  const implicit = src.header && implicitHeader(body)
  // A header row that needs its blank line below must stay on one line.
  const text = (cell: Cell, r: number) => (implicit && r === 0 && cell.header ? cell.text.replace(/\s*\n\s*/g, ' ') : cell.text)
  const sameShape =
    rows.length === src.shape.length &&
    rows.every((row, r) => row.length === src.shape[r].length && row.every((c, i) => `${c.colspan}.${c.rowspan}` === src.shape[r][i]))
  const flat = rows.flat()
  // A moved cell brings its own specifier; one without a source fits only where none is written.
  const samePlaces = sameShape && flat.every((c, i) => (c.source?.spec ?? '') === src.cells[i].spec && (c.source?.style ?? src.cells[i].style) === src.cells[i].style)
  if (samePlaces) return { prefix, body: inPlace(body, src, rows, before.flat(), text) }

  const { cells, cols, styles } = columns(withoutEmptyRows(rows), src)
  // Without the old header row the next row must not become one.
  const header = src.header && !!cells[0]?.some((c) => c.header && c.source?.style !== 'h')
  const lines = [body[0]]
  cells.forEach((row, r) => {
    for (const c of row) lines.push(...(c.source?.comments ?? []))
    let line = ''
    let broken = false
    row.forEach((cell, i) => {
      const spec = specifier(cell, styles[i] ?? '', header && r === 0)
      const t = text(cell, r)
      const own = cell.raw && (/^[ \t]/.test(t) || t.includes('\n'))
      // Without `cols` the first line that starts a cell ends the first row, so there the next cell
      // follows on the same line even after a multi-line one.
      if (i) line = broken && r > 0 ? `${line}\n` : `${afterComment(line, r, src)} `
      line += own ? `${spec}|\n${t}` : cell.raw && cell.source?.style === 'l' ? `${spec}|${t}` : `${spec}| ${t}`.trimEnd()
      broken = t.includes('\n')
    })
    lines.push(line)
    if (r === 0 && header) lines.push('')
  })
  lines.push(...src.tail, body[body.length - 1])
  return { prefix: cols ? writeCols(prefix, cols) : prefix, body: lines.join('\n') }
}

/**
 * Source that another separator follows on the same line. A comment line at its end would swallow
 * that separator. Without `cols` a line that starts with a separator would end the first row.
 */
function afterComment (t: string, r: number, src: TableSource): string {
  return isComment(t.slice(t.lastIndexOf('\n') + 1)) ? `${t}\n${r === 0 && !src.cols ? '{empty}' : ''}` : t
}

function inPlace (body: string[], src: TableSource, rows: Cell[][], before: string[], text: (cell: Cell, r: number) => string): string {
  let out = body.join('\n')
  const changes = rows
    .flatMap((row, r) => row.map((cell, i) => ({ cell, r, i })))
    .map((c, k) => ({ ...c, span: src.cells[k], old: before[k] }))
    .filter(({ cell, old }) => cell.text !== old)
  // From the end backwards, so earlier offsets stay valid.
  for (const { cell, r, i, span } of changes.reverse()) {
    let t = text(cell, r)
    let from = span.from
    const head = out.slice(span.bar + 1, from)
    if (!t && head.includes('\n')) {
      // Without its text the line would start with the next separator, which can end the row.
      if (/^\s*$/.test(head)) from = span.bar + 1
      else t = '{empty}'
    }
    // Text alone at the start of a line must not turn into a comment or a directive.
    if (!cell.raw && out[from - 1] === '\n' && /^(\/\/(?!\/)|\\?(ifdef|ifndef|ifeval|endif|include)::)/.test(t)) t = ' ' + t
    const next = out[span.to] ?? ''
    if (t.includes('\n') && !/^[ \t]*(\n|$)/.test(out.slice(span.to))) t = afterComment(t, r, src)
    if (t && span.from === span.to) t = (/\s/.test(out[from - 1]) ? '' : ' ') + t + (next === '|' ? ' ' : '')
    else if (t && next === '|') {
      // The next separator must not read the end of the text as an escape or a specifier.
      const word = t.match(/\S*$/)![0]
      if (word.endsWith('\\') || SPEC_ONLY.test(word)) t += ' '
    }
    out = out.slice(0, from) + t + out.slice(span.to)
    const spec = cell.blocks ? specifier(cell, src.styles[i] ?? '', src.header && r === 0) : span.spec
    if (spec !== span.spec) {
      const gap = /[\s|]/.test(out[span.at - 1]) ? '' : ' '
      out = out.slice(0, span.at) + gap + spec + out.slice(span.bar)
    }
  }
  // A first row that became one line would turn into a header if a blank line follows.
  const lines = out.split('\n')
  if (!src.header && !implicitHeader(body) && implicitHeader(lines)) {
    const first = lines.findIndex((l, k) => k > 0 && !isComment(l))
    while (lines[first + 1]?.trim() === '') lines.splice(first + 1, 1)
  }
  return lines.join('\n')
}

/** Merging whole rows leaves rows without cells, which AsciiDoc cannot express. */
function withoutEmptyRows (rows: Cell[][]): Cell[][] {
  const out = rows.map((row) => row.map((c) => ({ ...c })))
  for (let r = out.length - 1; r >= 0; r--) {
    if (out[r].length) continue
    for (let k = 0; k < r; k++) for (const c of out[k]) if (k + c.rowspan > r) c.rowspan--
    out.splice(r, 1)
  }
  return out
}

/** Column styles for the new rows and, if the number of columns changed, the new `cols` records. */
function columns (cells: Cell[][], src: TableSource): { cells: Cell[][]; cols: string[] | null; styles: string[] } {
  const grid = place(cells)
  const width = (cells[0] ?? []).reduce((n, c) => n + c.colspan, 0)
  if (!grid || !src.cols || width === src.cols.length) return { cells, cols: null, styles: src.styles }
  const origin: (number | undefined)[] = Array(width).fill(undefined)
  cells.forEach((row, r) => row.forEach((c, i) => {
    if (c.source && c.colspan === 1 && spans(c.source.spec).colspan === 1) origin[grid[r][i]] ??= c.source.col
  }))
  // A new column looks like the others if those are all the same.
  const fresh = new Set(src.cols).size === 1 ? src.cols[0] : '1'
  const cols = origin.map((o) => (o == null ? fresh : src.cols![o] ?? fresh))
  return { cells, cols, styles: origin.map((o) => (o == null ? (fresh === '1' ? '' : src.styles[0]) : src.styles[o] ?? '')) }
}

function writeCols (prefix: string, cols: string[]): string {
  const lines = prefix.split('\n')
  const at = lines.findLastIndex((l) => l.startsWith('[') && COLS.test(l))
  if (at < 0) return prefix
  const same = cols.every((c) => c === cols[0])
  lines[at] = lines[at].replace(COLS, (_, name, old: string) => {
    if (same && /^\d+$/.test(old)) return `${name}${cols.length}`
    const value = same && (cols.length === 1 || /\d\*/.test(old)) ? `${cols.length}*${cols[0]}` : cols.join(',')
    return `${name}${old[0] === "'" ? `'${value}'` : `"${value}"`}`
  })
  return lines.join('\n')
}

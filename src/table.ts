/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Simple AsciiDoc tables (`|===`, cells separated by `|`, inline content only) with cell-level
// source fidelity: every cell remembers where its text sits in the source. Changing a cell
// replaces exactly that text; the table's layout, padding and line breaks stay as written.
// Tables with cell specifiers (`2+|`, `a|`, `^|`), nested blocks, other separators or styles stay
// islands.

import type { TextNode } from './inline.ts'

/** Where a cell's text sits in the table body (line index, character range of the trimmed text). */
export type CellSpan = { line: number; from: number; to: number; extra: number[] }

export type TableSource = {
  /** Source spans, in row order (header first). */
  cells: CellSpan[]
  /** Cells per row, to detect structural edits (rows or columns added or removed). */
  shape: number[]
  header: boolean
}

type Inline = (text: string) => TextNode[] | null
type PMNode = { type: string; attrs?: Record<string, any>; content?: PMNode[] }

const SPECIFIER = /(^|\s)(\d+(\.\d+)?[+*]|[<^>]|\.[<^>]|[adehlmsv])+\|/

/** Splits the body (from `|===` to `|===`) into cells with their spans, or null if not simple. */
function scanCells (body: string[]): { spans: CellSpan[]; texts: string[] } | null {
  const spans: CellSpan[] = []
  const texts: string[] = []
  for (let i = 1; i < body.length - 1; i++) {
    const line = body[i]
    if (!line.trim()) continue
    if (SPECIFIER.test(line) || line.includes('\\|') || /^\/\//.test(line)) return null
    if (!line.startsWith('|')) {
      // Continuation of the previous cell's text on its own line.
      if (!spans.length) return null
      spans[spans.length - 1].extra.push(i)
      texts[texts.length - 1] += ' ' + line.trim()
      continue
    }
    let pos = 0
    while (pos < line.length && line[pos] === '|') {
      const next = line.indexOf('|', pos + 1)
      const end = next < 0 ? line.length : next
      const raw = line.slice(pos + 1, end)
      const lead = raw.length - raw.trimStart().length
      const text = raw.trim()
      spans.push({ line: i, from: pos + 1 + lead, to: pos + 1 + lead + text.length, extra: [] })
      texts.push(text)
      pos = end
    }
  }
  return { spans, texts }
}

/**
 * Builds a Tiptap table from a simple table, or null. `block` is Asciidoctor's table; its cells
 * must match what the scan found, so the reading is Asciidoctor's.
 */
export function parseTable (body: string[], block: any, inline: Inline): { node: PMNode; table: TableSource } | null {
  if (body[0]?.trim() !== '|===' || body[body.length - 1]?.trim() !== '|===') return null
  if (block.getAttribute('format', 'psv') !== 'psv' || block.getAttribute('separator')) return null
  const scan = scanCells(body)
  if (!scan) return null
  const rows = block.getRows()
  const groups: any[][][] = [rows.getHead(), rows.getBody(), rows.getFoot()]
  if (rows.getFoot().length) return null
  const all = groups.flat()
  const flat = all.flat()
  if (flat.length !== scan.texts.length) return null
  for (let i = 0; i < flat.length; i++) {
    const cell = flat[i]
    const style = cell.getStyle?.()
    if (style && style !== 'default') return null
    if (cell.colspan > 1 || cell.rowspan > 1 || cell.getColumnSpan?.() > 1 || cell.getRowSpan?.() > 1) return null
    if (String(cell.text ?? '').replace(/\s+/g, ' ').trim() !== scan.texts[i]) return null
  }
  const header = rows.getHead().length > 0
  let k = 0
  const content: PMNode[] = []
  for (const [r, row] of all.entries()) {
    const cells: PMNode[] = []
    for (let c = 0; c < row.length; c++) {
      const text = scan.texts[k++]
      const nodes = text ? inline(text) : []
      if (nodes == null) return null
      cells.push({
        type: header && r === 0 ? 'tableHeader' : 'tableCell',
        content: [nodes.length ? { type: 'paragraph', content: nodes as any } : { type: 'paragraph' }],
      })
    }
    content.push({ type: 'tableRow', content: cells })
  }
  return { node: { type: 'table', content }, table: { cells: scan.spans, shape: all.map((r) => r.length), header } }
}

/** Cell texts of a Tiptap table, in row order. */
export function tableCells (node: PMNode, cellText: (cell: PMNode) => string): string[][] {
  return (node.content ?? []).map((row) => (row.content ?? []).map(cellText))
}

/**
 * Writes an edited table back. Same shape: only changed cells are replaced in place. Otherwise the
 * table is regenerated in one-row-per-line form.
 */
export function writeTable (body: string[], src: TableSource, rows: string[][], before: string[][]): string[] {
  const sameShape = rows.length === src.shape.length && rows.every((r, i) => r.length === src.shape[i])
  if (sameShape) {
    const out = [...body]
    const flat = rows.flat()
    const old = before.flat()
    // Replace from the end of each line backwards so earlier spans stay valid.
    const changes = flat
      .map((text, i) => ({ text, i, span: src.cells[i] }))
      .filter(({ text, i }) => text !== old[i])
      .sort((x, y) => y.span.line - x.span.line || y.span.from - x.span.from)
    const dropped = new Set<number>()
    for (const { text, span } of changes) {
      const line = out[span.line]
      out[span.line] = line.slice(0, span.from) + text + line.slice(span.to)
      for (const e of span.extra) dropped.add(e)
    }
    return out.filter((_, i) => !dropped.has(i))
  }
  const lines = ['|===']
  rows.forEach((row, r) => {
    lines.push(row.map((t) => `| ${t}`.trimEnd()).join(' '))
    if (r === 0 && src.header) lines.push('')
  })
  lines.push('|===')
  return lines
}

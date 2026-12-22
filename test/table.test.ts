/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Tables: editable cells, edits replace only the cell's text in place.
import { describe, expect, it } from 'vitest'
import Asciidoctor from '@asciidoctor/core'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Node as N } from '@tiptap/pm/model'
import { parse, serialize, AsciidocExtensions } from '../src/index.ts'

const a = Asciidoctor()
const schema = getSchema([StarterKit, TableKit, ...AsciidocExtensions])
const load = (src: string) => N.fromJSON(schema, parse(a, src)).toJSON() as any
const setCell = (doc: any, row: number, col: number, text: string) => {
  const table = doc.content.find((n: any) => n.type === 'table')
  table.content[row].content[col].content = [{ type: 'paragraph', content: [{ type: 'text', text }] }]
}

const src = `.Requirements
[options="header",cols="1,3,1"]
|===
| ID | Requirement | Priority

| R1
| Open a playbook and
  discover every file.
| must

| R2 | Show the *navigation*. | must
|===

After.
`

describe('tables', () => {
  it('are editable and round-trip, title and attributes included', () => {
    const doc = load(src)
    expect(doc.content.map((n: any) => n.type)).toEqual(['table', 'paragraph'])
    expect(serialize(doc)).toBe(src)
  })

  it('a changed cell is replaced in place; layout and other cells stay', () => {
    const doc = load(src)
    setCell(doc, 2, 2, 'should')
    expect(serialize(doc)).toBe(src.replace('| R2 | Show the *navigation*. | must', '| R2 | Show the *navigation*. | should'))
  })

  it('a changed multi-line cell collapses to its first line', () => {
    const doc = load(src)
    setCell(doc, 1, 1, 'Open a playbook.')
    expect(serialize(doc)).toBe(src.replace('| Open a playbook and\n  discover every file.', '| Open a playbook.'))
  })

  it('an added row regenerates the table in one-row-per-line form', () => {
    const doc = load(src)
    const table = doc.content[0]
    table.content.push(JSON.parse(JSON.stringify(table.content[2])))
    expect(serialize(doc)).toContain('|===\n| ID | Requirement | Priority\n\n| R1 | Open a playbook and discover every file. | must\n| R2 | Show the *navigation*. | must\n| R2 | Show the *navigation*. | must\n|===')
    expect(serialize(doc).startsWith('.Requirements\n[options="header",cols="1,3,1"]\n')).toBe(true)
  })

  it('a table that is not read like Asciidoctor does stays an island', () => {
    const island = (body: string) => expect(load(`|===\n${body}\n|===\n`).content[0].type).toBe('asciidocRaw')
    island('3*| x')
    island('| a | b\n| c')
    island('| a\n.2+| b')
    island('| a\nifdef::x[]\n| b\nendif::[]')
  })
})

// Parses what was written and gives the kinds, texts and spans of the cells.
const cells = (out: string) =>
  load(out).content.find((n: any) => n.type === 'table').content.map((row: any) =>
    row.content.map((c: any) => {
      const [n] = c.content
      const text = n.type === 'asciidocRaw' ? `raw:${n.attrs.source}` : (n.content ?? []).map((t: any) => t.text).join('')
      return c.attrs.colspan > 1 || c.attrs.rowspan > 1 ? `${text} (${c.attrs.colspan}x${c.attrs.rowspan})` : text
    }))
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x))

const spanned = `[cols="1,1,2a"]
|===
2+^.>s| Wide h| Head
.2+| Tall |b | c
| d
m| e

* one
* two
| \`f\` e| g
| plain
|===
`

describe('cell specifiers', () => {
  it('spans and styles are read from Asciidoctor and round-trip', () => {
    const doc = load(spanned)
    expect(cells(spanned)).toEqual([
      ['Wide (2x1)', 'Head'],
      ['Tall (1x2)', 'b', 'c'],
      ['d', 'raw:e\n\n* one\n* two'],
      ['f', 'g', 'plain'],
    ])
    expect(serialize(doc)).toBe(spanned)
  })

  it('an edit keeps the specifier, also without spaces around the text', () => {
    const doc = load('|===\n2+^s|wide\n|a e|b\n|===\n')
    setCell(doc, 0, 0, 'wider')
    setCell(doc, 1, 1, 'x')
    expect(serialize(doc)).toBe('|===\n2+^s|wider\n|a e|x\n|===\n')
  })

  it('the end of a text never becomes a specifier or an escape', () => {
    for (const text of ['2+', 'plan a', 'end\\', 'x .2+^s']) {
      const doc = load('|===\n|a|b\n|c|d\n|===\n')
      setCell(doc, 0, 0, text)
      expect(cells(serialize(doc))).toEqual([[text, 'b'], ['c', 'd']])
    }
  })

  it('a style from cols applies: literal cells are protected, simple AsciiDoc cells are text', () => {
    const src = '[cols="1a,1l,1a"]\n|===\n| text |  lit | * item\n|===\n'
    expect(cells(src)).toEqual([['text', 'raw:  lit', 'raw:* item']])
    expect(serialize(load(src))).toBe(src)
  })
})

const mixed = `[%header,cols="1,2a"]
|===
| Name | Value

| list | * one
* two

----
a \\| b
----
// a comment
| _**x**_ pic |
!===
! nested ! table
!===
| last | text
|===
`

describe('protected cells', () => {
  it('hold their source; the rest of the table is editable', () => {
    const doc = load(mixed)
    expect(cells(mixed)).toEqual([
      ['Name', 'Value'],
      ['list', 'raw:* one\n* two\n\n----\na \\| b\n----'],
      ['raw:_**x**_ pic', 'raw:!===\n! nested ! table\n!==='],
      ['last', 'text'],
    ])
    expect(serialize(doc)).toBe(mixed)
    setCell(doc, 1, 0, 'items')
    setCell(doc, 3, 1, 'changed')
    expect(serialize(doc)).toBe(mixed.replace('| list |', '| items |').replace('| last | text', '| last | changed'))
  })

  it('an edit of the protected source is written in place, separators escaped', () => {
    const doc = load(mixed)
    doc.content[0].content[1].content[1].content[0].attrs.source = '* one | two\n* a \\| b'
    expect(serialize(doc)).toBe(mixed.replace('* one\n* two\n\n----\na \\| b\n----', '* one \\| two\n* a \\| b'))
  })

  it('a comment at the end of the source does not swallow the next cell', () => {
    const doc = load('|===\n| a\n\nb | c\n| d | e\n|===\n')
    doc.content[0].content[0].content[0].content[0].attrs.source = 'a\n\nb\n// note'
    expect(cells(serialize(doc))[0][1]).toBe('c')
  })

  it('cells with several paragraphs or inner comments are protected, hard breaks are not', () => {
    const src = '|===\n| a\n\nb | c +\nd | e\n// note\nf\n|===\n'
    expect(cells(src)).toEqual([['raw:a\n\nb', 'cd', 'raw:e\n// note\nf']])
    expect(serialize(load(src))).toBe(src)
  })

  it('blocks that an editor puts into a normal cell make it an AsciiDoc cell', () => {
    const doc = load('|===\n| a | b\n|===\n')
    doc.content[0].content[0].content[1].content = [
      para('b'),
      { type: 'bulletList', content: [{ type: 'listItem', content: [para('one|two')] }] },
    ]
    expect(serialize(doc)).toBe('|===\n| a a| b\n\n* one\\|two\n|===\n')
  })
})

describe('escaped separators', () => {
  it('show without the backslash and are written with it', () => {
    const src = '|===\n| a \\| b | `x\\|y`\n| c | d\n|===\n'
    expect(cells(src)).toEqual([['a | b', 'x|y'], ['c', 'd']])
    const doc = load(src)
    expect(serialize(doc)).toBe(src)
    setCell(doc, 0, 0, 'a | b | c')
    setCell(doc, 1, 1, '|')
    expect(serialize(doc)).toBe('|===\n| a \\| b \\| c | `x\\|y`\n| c | \\|\n|===\n')
  })

  it('are escaped in a new table and in a regenerated one', () => {
    const cell = (text: string) => ({ type: 'tableCell', content: [para(text)] })
    const table = { type: 'table', content: [{ type: 'tableRow', content: [cell('a|b'), cell('c')] }] }
    expect(serialize({ type: 'doc', content: [table] })).toContain('| a\\|b | c')
    const doc = load('|===\n| a \\| b | c\n|===\n')
    doc.content[0].content.push(clone(doc.content[0].content[0]))
    expect(serialize(doc)).toBe('|===\n| a \\| b | c\n| a \\| b | c\n|===\n')
  })
})

describe('header, footer, comments', () => {
  const src = '[%footer]\n|===\n// first\n| A | B\n\n| 1 | 2\n// before the sum\n| sum | 3\n// end\n|===\n'

  it('are editable in place', () => {
    const doc = load(src)
    expect(doc.content[0].content[0].content[0].type).toBe('tableHeader')
    setCell(doc, 2, 1, '4')
    expect(serialize(doc)).toBe(src.replace('sum | 3', 'sum | 4'))
  })

  it('comments stay with their row when the table is regenerated', () => {
    const doc = load(src)
    doc.content[0].content.splice(1, 1)
    expect(serialize(doc)).toBe('[%footer]\n|===\n// first\n| A | B\n\n// before the sum\n| sum | 3\n// end\n|===\n')
  })

  it('an edit does not turn the first row into a header', () => {
    const doc = load('[cols=1]\n|===\n| a\nb\n\n| c\n|===\n')
    setCell(doc, 0, 0, 'ab')
    const out = serialize(doc)
    expect(out).toBe('[cols=1]\n|===\n| ab\n| c\n|===\n')
    expect(load(out).content[0].content[0].content[0].type).toBe('tableCell')
  })

  it('the row after a removed header row does not become one', () => {
    const doc = load('|===\n| A | B\n\n| 1 | 2\n| 3 | 4\n|===\n')
    doc.content[0].content.shift()
    expect(serialize(doc)).toBe('|===\n| 1 | 2\n| 3 | 4\n|===\n')
  })
})

describe('structural edits', () => {
  it('keep specifiers, spans and protected cells', () => {
    const doc = load(mixed)
    const table = doc.content[0]
    table.content.push(clone(table.content[1]))
    const out = serialize(doc)
    expect(out).toContain('| list |\n* one\n* two\n\n----\na \\| b\n----\n// a comment\n| _**x**_ pic |\n!===\n! nested ! table\n!===\n| last | text\n| list |\n* one')
    expect(cells(out)).toEqual([...cells(mixed), cells(mixed)[1]])

    const wide = load(spanned)
    wide.content[0].content.push(clone(wide.content[0].content[3]))
    expect(serialize(wide)).toContain('2+^.>s| Wide h| Head\n.2+| Tall | b | c\n| d m|\ne\n\n* one\n* two\n| `f` e| g | plain\n| `f` e| g | plain')
  })

  it('merged cells get a span, and following cells keep a style that came from cols', () => {
    const doc = load('[cols="1,1,1a"]\n|===\n| a | b | c\n| d | e | * f\n|===\n')
    const row = doc.content[0].content[1]
    row.content.splice(1, 1)
    row.content[0].attrs.colspan = 2
    expect(serialize(doc)).toBe('[cols="1,1,1a"]\n|===\n| a | b | c\n2+| d a| * f\n|===\n')
  })

  it('merging all cells of two rows leaves no row without cells', () => {
    const doc = load('|===\n| a | b\n| c | d\n| e | f\n|===\n')
    const [first, second] = doc.content[0].content
    first.content.length = 1
    Object.assign(first.content[0].attrs, { colspan: 2, rowspan: 2 })
    second.content = []
    expect(cells(serialize(doc))).toEqual([['a (2x1)'], ['e', 'f']])
  })

  it('cols follows added and removed columns', () => {
    const doc = load('[cols="1,2a,3"]\n|===\n| a | * b | c\n| d | e | f\n|===\n')
    const removed = clone(doc)
    for (const row of removed.content[0].content) row.content.shift()
    expect(serialize(removed)).toBe('[cols="2a,3"]\n|===\n| * b | c\n| e | f\n|===\n')
    for (const row of doc.content[0].content) row.content.splice(1, 0, { type: 'tableCell', content: [para('new')] })
    expect(serialize(doc)).toBe('[cols="1,1,2a,3"]\n|===\n| a | new | * b | c\n| d | new | e | f\n|===\n')
  })

  it('a moved row takes its specifiers along', () => {
    const doc = load('|===\n| a | b\n| c a| * d\n|===\n')
    doc.content[0].content.reverse()
    expect(serialize(doc)).toBe('|===\n| c a| * d\n| a | b\n|===\n')
  })
})

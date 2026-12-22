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

  it('cells with specifiers stay an island', () => {
    expect(load('|===\n2+| span\n| a | b\n|===\n').content[0].type).toBe('asciidocRaw')
  })
})

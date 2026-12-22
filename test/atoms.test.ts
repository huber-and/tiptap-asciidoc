/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Markup outside the inline subset becomes an atom that keeps its source; the text around it is
// editable. Monospace passthroughs and hard line breaks are editable themselves.
import { describe, expect, it } from 'vitest'
import Asciidoctor from '@asciidoctor/core'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Node as N } from '@tiptap/pm/model'
import { parse, serialize, AsciidocExtensions } from '../src/index.ts'

const a = Asciidoctor()
const schema = getSchema([StarterKit, TableKit, ...AsciidocExtensions])
const load = (src: string) => {
  const node = N.fromJSON(schema, parse(a, src))
  node.check()
  return node.toJSON() as any
}
// Edited paragraphs are wrapped to the original width; compare the text.
const flat = (s: string) => s.replace(/\n(?!$)/g, ' ')
const sources = (para: any) => para.content.filter((n: any) => n.type === 'asciidocInline').map((n: any) => n.attrs.source)

describe('inline atoms', () => {
  it.each([
    ['Click image:save.svg[Save, width=25] to save.', 'image:save.svg[Save, width=25]'],
    ['A claim.footnote:[See *there*, page 3.] More.', null],
    ['A claim footnote:[See *there*, page 3.] and more.', 'footnote:[See *there*, page 3.]'],
    ['Plain +*text*+ here.', '+*text*+'],
    ['Raw +++<u>x</u>+++ here.', '+++<u>x</u>+++'],
    ['Raw pass:q[<u>x</u>] here.', 'pass:q[<u>x</u>]'],
    ['[[here]]An anchor.', '[[here]]'],
    ['A [.path]#role# word.', '[.path]#role#'],
    ['A #marked phrase# here.', '#marked phrase#'],
    ['H~2~O is water.', '~2~'],
    ['See link:other/file.txt[the file] there.', 'link:other/file.txt[the file]'],
    ['See https://a.b/c[the site^] there.', 'https://a.b/c[the site^]'],
    ['Say "`quoted words`" now.', '"`quoted words`"'],
    ['Write to someone@example.org today.', 'someone@example.org'],
  ])('%s', (text, atom) => {
    const doc = load(text + '\n')
    expect(serialize(doc)).toBe(text + '\n')
    expect(doc.content[0].type).toBe('paragraph')
    expect(sources(doc.content[0])).toEqual([atom ?? 'footnote:[See *there*, page 3.]'])
    doc.content[0].content.push({ type: 'text', text: ' Added.' })
    expect(flat(serialize(doc))).toBe(text + ' Added.\n')
  })

  it('stay in place in lists, tables and headings', () => {
    const src = '== Title with image:a.png[]\n\n* Click image:b.png[B] here\n* Other\n\n|===\n| image:c.png[C] Open | Opens it\n|===\n'
    const doc = load(src)
    expect(doc.content.map((n: any) => n.type)).toEqual(['heading', 'bulletList', 'table'])
    expect(serialize(doc)).toBe(src)
    doc.content[1].content[0].content[0].content.push({ type: 'text', text: ' now' })
    const cell = doc.content[2].content[0].content[0].content[0]
    cell.content[cell.content.length - 1].text = ' Close'
    expect(serialize(doc)).toBe(src.replace('[B] here', '[B] here now').replace('Open |', 'Close |'))
  })

  it('stand for monospace inside other marks, which editors cannot combine', () => {
    const src = 'It is *only the `Context` conversion* and xref:a.adoc[the `X` class].\n'
    const doc = load(src)
    expect(sources(doc.content[0])).toEqual(['`Context`', '`X`'])
    expect(serialize(doc)).toBe(src)
    doc.content[0].content[1].text = 'just the '
    expect(serialize(doc)).toBe(src.replace('only the', 'just the'))
  })

  it('are not cut out of monospace text', () => {
    const doc = load('Use `a#b` and `c#d` here.\n')
    expect(sources(doc.content[0])).toEqual([])
    expect(doc.content[0].content.filter((n: any) => n.marks).map((n: any) => n.text)).toEqual(['a#b', 'c#d'])
  })

  it('a URL in monospace is text, not a link', () => {
    const src = 'Open `http://localhost:8080/x` first.\n'
    const doc = load(src)
    expect(doc.content[0].content[1].marks.map((m: any) => m.type)).toEqual(['code'])
    expect(serialize(doc)).toBe(src)
  })
})

describe('monospace passthrough', () => {
  it('is editable and keeps its form', () => {
    const src = 'Topic `+asset.*>+` and `+a_b_c+`.\n'
    const doc = load(src)
    expect(doc.content[0].content[1].text).toBe('asset.*>')
    doc.content[0].content[1].text = 'asset.**'
    expect(serialize(doc)).toBe(src.replace('asset.*>', 'asset.**'))
  })
})

describe('hard line breaks', () => {
  const src = 'First line +\nsecond line\nwith more. +\nThird.\n'
  it('are nodes and survive an edit', () => {
    const doc = load(src)
    expect(doc.content[0].content.map((n: any) => n.type)).toEqual(['text', 'hardBreak', 'text', 'hardBreak', 'text'])
    expect(serialize(doc)).toBe(src)
    doc.content[0].content[2].text = 'second changed line with more.'
    expect(serialize(doc)).toBe(src.replace('second line', 'second changed line'))
  })

  it('added in the editor are written', () => {
    const doc = load('One two.\n')
    doc.content[0].content = [{ type: 'text', text: 'One' }, { type: 'hardBreak' }, { type: 'text', text: 'two.' }]
    expect(serialize(doc)).toBe('One +\ntwo.\n')
  })

  it('do not appear because a line is wrapped after a plus sign', () => {
    const words = 'aaaa bbbb cccc dddd eeee ffff gggg hhh + iiii jjjj'
    const doc = load('Short.\n')
    doc.content[0].content = [{ type: 'text', text: words }]
    const out = serialize(doc)
    expect(out).not.toMatch(/ \+\n/)
    expect(out.replace(/\s+/g, ' ').trim()).toBe(words)
  })
})

describe('nested marks', () => {
  it('are written as one span around the others', () => {
    const src = 'A *bold _and italic_ text* here and *_both_*.\n'
    const doc = load(src)
    expect(doc.content[0].type).toBe('paragraph')
    expect(serialize(doc)).toBe(src)
    doc.content[0].content.push({ type: 'text', text: ' End.' })
    expect(flat(serialize(doc))).toBe(src.replace('.\n', '. End.\n'))
  })
})

/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Lists item by item: every form round-trips, an edit changes only the item's own lines, and items
// that are added, removed, moved or nested give AsciiDoc that Asciidoctor reads the same way.
import { describe, expect, it } from 'vitest'
import Asciidoctor from '@asciidoctor/core'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Node as N } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { liftListItem, sinkListItem, splitListItem } from '@tiptap/pm/schema-list'
import { parse, serialize, AsciidocExtensions } from '../src/index.ts'

const a = Asciidoctor()
a.LoggerManager.setLogger(a.NullLogger.create())
const schema = getSchema([StarterKit, TableKit, ...AsciidocExtensions])
const load = (src: string) => N.fromJSON(schema, parse(a, src)).toJSON() as any
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const li = (text: string, ...children: any[]) => ({ type: 'listItem', content: [p(text), ...children] })
const say = (item: any, text: string) => { item.content[0] = p(text) }

/** Runs an editor command with the cursor `offset` characters into the text node `text`. */
function run (src: string, text: string, offset: number, command: any): string {
  const doc = N.fromJSON(schema, parse(a, src))
  let at = -1
  doc.descendants((n, pos) => { if (n.isText && n.text === text) at = pos })
  let state = EditorState.create({ doc })
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at + offset)))
  expect(command(state, (tr: any) => { state = state.apply(tr) })).toBe(true)
  return serialize(state.doc.toJSON())
}

/** Types and texts of the first list, for comparing what an edit meant with what is read again. */
const outline = (n: any): any => {
  if (n.type === 'text') return n.text
  if (n.type === 'asciidocRaw') return n.attrs.source
  return [n.type, ...(n.content ?? []).map(outline)]
}
const same = (doc: any) => expect(outline(load(serialize(doc)))).toEqual(outline(doc))

const FORMS: Record<string, string> = {
  'wrapped items': '* one is long\n  and wrapped\n* two\nflush left\n\nAfter.\n',
  'blank lines and comments between items': '* one\n\n* two\n// note\n* three\n// note\n\n** four\n\n\n* five\n',
  'indented markers': 'Text.\n\n  * one\n    ** nested\n  *   two\n',
  'a titled list with attributes': '.Steps\n[%reversed]\n. one\n[loweralpha]\n.. nested\n. two\n',
  'numbers as written': '1. one\n1. two\n7. three\n',
  'attached blocks': '* one\n+\nMore\ntext.\n+\n[source,js]\n----\nx\n\ny\n----\n\n+\nNOTE: Mind this.\n* two\n+\n--\nFirst.\n\n* inner\n--\n** nested\n+\n|===\n|a |b\n|===\n+\nimage::x.png[]\n',
  'blocks after a nested list': '* one\n** two\n*** three\n+\nof three\n\n+\nof one\n* four\n',
  'an indented paragraph': '* one\n\n  literal\n\n* two\n',
  'checklists': '* [ ] open\n* [x] done\n* [*] done\n',
  'description lists': 'One:: text\n\nTwo::\ntext below\nand more\nThree::\n\n  after a blank line\n',
  'description lists with blocks': '[horizontal]\nOne:: text\n+\nMore.\n\nTwo::\n* a\n* b\nThree::\n+\n----\nx\n----\n\nFour:::: other\nFive::: deeper\n',
}

describe('lists', () => {
  for (const [name, src] of Object.entries(FORMS)) {
    it(`${name}: editable and unchanged`, () => {
      const doc = load(src)
      expect(doc.content.map((n: any) => n.type).filter((t: string) => t !== 'paragraph')).toEqual([expect.stringMatching(/List$/)])
      expect(serialize(doc)).toBe(src)
    })
    it(`${name}: a changed word changes one line`, () => {
      const texts: any[] = []
      const walk = (n: any) => { n.type === 'text' ? texts.push(n) : (n.content ?? []).forEach(walk) }
      const doc = load(src)
      walk(doc)
      for (const t of texts) {
        const old = t.text
        t.text = old.replace(/[a-z](?=[^a-z]*$)/i, 'QQ$&')
        const out = serialize(doc).split('\n')
        expect(out.length).toBe(src.split('\n').length)
        expect(out.filter((l, i) => l !== src.split('\n')[i])).toHaveLength(1)
        expect(out.join('\n').replace('QQ', '')).toBe(src)
        t.text = old
      }
    })
  }

  it('stay islands where the source has more than the list tree', () => {
    const type = (src: string) => load(src).content[0].type
    expect(type('* one\nifdef::x[]\n* two\nendif::[]\n* three\n')).toBe('asciidocRaw')
    expect(type('* one\ninclude::more.adoc[]\n')).toBe('asciidocRaw')
    expect(type('A::\nB:: shared\n')).toBe('asciidocRaw')
    expect(type('Only a term::\n')).toBe('asciidocRaw')
  })

  it('a wrapped item keeps its line breaks and indentation', () => {
    const src = '* The first line of the item is here,\n  the second line follows\n  and a third one ends it.\n* two\n'
    const doc = load(src)
    say(doc.content[0].content[0], 'The first line of the item is here, the next line follows and a third one ends it.')
    expect(serialize(doc)).toBe(src.replace('second', 'next'))
  })

  it('wrapping never puts a marker at the start of a line', () => {
    const src = '* some words that fill the line, and then\n  a second line\n* two\n'
    const doc = load(src)
    say(doc.content[0].content[0], 'some words that fill the line, and then - more words a second line')
    expect(serialize(doc)).not.toMatch(/^\s*- /m)
    same(doc)
  })

  it('adds, removes and moves items', () => {
    const src = '* one\n  wrapped\n\n* two\n\n* three\n\nAfter.\n'
    let doc = load(src)
    doc.content[0].content.push(li('four'))
    expect(serialize(doc)).toBe(src.replace('* three\n', '* three\n\n* four\n'))
    doc = load(src)
    doc.content[0].content.pop()
    expect(serialize(doc)).toBe('* one\n  wrapped\n\n* two\n\nAfter.\n')
    doc = load(src)
    doc.content[0].content.unshift(doc.content[0].content.pop())
    expect(serialize(doc)).toBe('* three\n\n* one\n  wrapped\n\n* two\n\nAfter.\n')
  })

  it('numbers follow the position after a change', () => {
    const doc = load('3. one\n4. two\n5. three\n')
    doc.content[0].content.splice(1, 0, li('new'))
    expect(serialize(doc)).toBe('3. one\n4. new\n5. two\n6. three\n')
  })

  it('nests and lifts items with the right markers', () => {
    const src = '* one\n* two\n  wrapped\n* three\n'
    expect(run(src, 'two wrapped', 1, sinkListItem(schema.nodes.listItem))).toBe('* one\n** two\n  wrapped\n* three\n')
    expect(run('- one\n* two\n- three\n', 'two', 1, liftListItem(schema.nodes.listItem))).toBe('- one\n- two\n- three\n')
    // Lifted out of the list, the text is a paragraph of its own.
    expect(run(src, 'two wrapped', 1, liftListItem(schema.nodes.listItem))).toBe('* one\n\ntwo wrapped\n\n* three\n')
  })

  it('a new nested list never reuses a marker from around it', () => {
    const doc = load('** one\n* two\n')
    doc.content[0].content[0].content[1].content[0].content.push({ type: 'bulletList', content: [li('deep')] })
    expect(serialize(doc)).toBe('** one\n* two\n*** deep\n')
    same(doc)
  })

  it('stale source: splitting the first item does not duplicate text', () => {
    const src = '* one two\n+\nattached\n* three\n'
    expect(run(src, 'one two', 4, splitListItem(schema.nodes.listItem))).toBe('* one\n* two\n+\nattached\n* three\n')
    expect(run(src, 'one two', 7, splitListItem(schema.nodes.listItem))).toBe('* one two\n* {empty}\n+\nattached\n* three\n')
  })

  it('an empty item has no AsciiDoc form', () => {
    const doc = load('* one\n* two\n')
    doc.content[0].content.push({ type: 'listItem', content: [{ type: 'paragraph' }] })
    expect(serialize(doc)).toBe('* one\n* two\n')
  })
})

describe('attached blocks', () => {
  it('are child nodes; an edit changes only that block', () => {
    const src = '* one\n+\nMore\ntext.\n\n+\n====\nInside.\n====\n* two\n'
    const doc = load(src)
    const item = doc.content[0].content[0]
    expect(item.content.map((n: any) => n.type)).toEqual(['paragraph', 'paragraph', 'asciidocBlock'])
    item.content[2].content[0] = p('Changed.')
    expect(serialize(doc)).toBe(src.replace('Inside.', 'Changed.'))
  })

  it('new ones get a `+` line; blank lines get delimiters around them', () => {
    const doc = load('* one\n* two\n')
    doc.content[0].content[0].content.push(p('more'), { type: 'asciidocRaw', attrs: { source: 'a\n\nb', gap: '' } })
    expect(serialize(doc)).toBe('* one\n+\nmore\n+\n--\na\n\nb\n--\n* two\n')
  })

  it('after a nested list they attach to the right item', () => {
    let doc = load('* one\n** two\n* three\n')
    doc.content[0].content[0].content.push(p('of one'))
    expect(serialize(doc)).toBe('* one\n** two\n\n+\nof one\n* three\n')
    same(doc)
    // Only the outermost item can be reached like that; a deeper list is closed in an open block.
    doc = load('* one\n** two\n*** three\n')
    doc.content[0].content[0].content[1].content[0].content.push(p('of two'))
    expect(serialize(doc)).toBe('* one\n** two\n+\n--\n*** three\n--\n+\nof two\n')
  })

  it('removing one leaves no `+` behind', () => {
    const doc = load('* one\n+\nfirst\n+\nsecond\n* two\n')
    doc.content[0].content[0].content.splice(2, 1)
    expect(serialize(doc)).toBe('* one\n+\nfirst\n* two\n')
  })

  it('moved out of the item they stand alone', () => {
    const doc = load('* one\n+\nfirst\n\nAfter.\n')
    const [block] = doc.content[0].content[0].content.splice(1, 1)
    doc.content.splice(1, 0, block)
    expect(serialize(doc)).toBe('* one\n\nfirst\n\nAfter.\n')
  })
})

describe('description list entries', () => {
  it('hold blocks', () => {
    const src = 'One:: text\nTwo::\n* a\n* b\n'
    const doc = load(src)
    doc.content[0].content[0].content[1].content.push(p('more'))
    expect(serialize(doc)).toBe('One:: text\n+\nmore\nTwo::\n* a\n* b\n')
    same(doc)
  })

  it('text below its term stays there; a changed term keeps the text', () => {
    const src = 'One::\n  first line\n  second line\n\nTwo:: b\n'
    const doc = load(src)
    doc.content[0].content[0].content[0].content[0].text = 'Uno'
    expect(serialize(doc)).toBe(src.replace('One', 'Uno'))
    doc.content[0].content[0].content[1].content[0] = p('first line second one')
    expect(serialize(doc)).toBe('Uno::\n  first line\n  second one\n\nTwo:: b\n')
  })

  it('an emptied description does not swallow the next entry', () => {
    const doc = load('One:: a\nTwo:: b\n')
    doc.content[0].content[0].content[1].content = [{ type: 'paragraph' }]
    expect(serialize(doc)).toBe('One:: {empty}\nTwo:: b\n')
  })

  it('documents with inline text in the description still serialise', () => {
    const item = (term: string, text: string) => ({
      type: 'descriptionItem',
      content: [{ type: 'descriptionTerm', content: [{ type: 'text', text: term }] }, { type: 'descriptionDetails', content: [{ type: 'text', text }] }],
    })
    expect(serialize({ type: 'doc', content: [{ type: 'descriptionList', content: [item('One', 'a'), item('Two', 'b')] }] })).toBe('One:: a\nTwo:: b\n')
  })

  it('many indented blank lines after a list do not slow writing down', () => {
    const doc = load('* one\n* two\n')
    const items = doc.content[0].content
    items[1].attrs.src.gap = '\n          '.repeat(200) + '\n// note'
    items[0].content[0].content[0].text = 'uno'
    const start = performance.now()
    expect(serialize(doc)).toContain('// note')
    expect(performance.now() - start).toBeLessThan(500)
  })
})

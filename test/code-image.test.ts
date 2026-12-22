/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Code blocks, block images, thematic breaks and page breaks: editable, everything around the
// edited part stays as written, and what cannot be written back safely stays an island.
import { describe, expect, it } from 'vitest'
import Asciidoctor from '@asciidoctor/core'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Node as N } from '@tiptap/pm/model'
import { parse, serialize, AsciidocExtensions } from '../src/index.ts'

const a = Asciidoctor()
a.LoggerManager.setLogger(a.NullLogger.create())
const schema = getSchema([StarterKit, TableKit, ...AsciidocExtensions])
const through = (doc: any) => {
  const node = N.fromJSON(schema, doc)
  node.check()
  return node.toJSON() as any
}
const load = (src: string) => through(parse(a, src))
const types = (src: string) => load(src).content.map((n: any) => n.type)
const text = (t: string) => (t ? [{ type: 'text', text: t }] : [])
/** Loads a source with one block, checks the round trip, applies `edit` and writes it. */
const edited = (src: string, edit: (n: any) => void) => {
  const doc = load(src)
  expect(serialize(doc)).toBe(src)
  expect(doc.content[0].type).not.toBe('asciidocRaw')
  edit(doc.content[0])
  return serialize(through(doc))
}
const code = (src: string, t: string) => edited(src, (n) => { n.content = text(t) })
const language = (src: string, l: string | null) => edited(src, (n) => { n.attrs.language = l })
const image = (src: string, attrs: Record<string, string | null>) => edited(src, (n) => Object.assign(n.attrs, attrs))
/** What Asciidoctor reads from a written image. */
const read = (src: string) => {
  const block = a.load(src).getBlocks()[0] as any
  return { alt: block.getAttribute('alt'), width: block.getAttribute('width') }
}

describe('code blocks', () => {
  const src = [
    'Before.',
    '',
    '.Title',
    '[#id]',
    '[source,java,linenums]',
    '-----',
    'include::example$A.java[tag=x]',
    '',
    '\tint a; // <1>  ',
    '',
    '-----',
    '<1> A callout',
    '',
    '....',
    '  literal',
    '....',
    '',
    '```js',
    'let x',
    '```',
    '',
  ].join('\n')

  it('take their text from the source lines and round-trip', () => {
    const doc = load(src)
    expect(doc.content.map((n: any) => n.type)).toEqual(['paragraph', 'codeBlock', 'asciidocRaw', 'codeBlock', 'codeBlock'])
    expect(doc.content[1].content).toEqual(text('include::example$A.java[tag=x]\n\n\tint a; // <1>  \n'))
    expect(doc.content.map((n: any) => n.attrs.language)).toEqual([undefined, 'java', undefined, null, 'js'])
    expect(serialize(doc)).toBe(src)
  })

  it('an edit changes only its line', () => {
    const doc = load(src)
    doc.content[1].content[0].text = doc.content[1].content[0].text.replace('int a', 'int b')
    doc.content[3].content[0].text = '  other'
    expect(serialize(through(doc))).toBe(src.replace('int a', 'int b').replace('  literal', '  other'))
  })

  it('work inside a compound block', () => {
    const box = '====\n----\na\n----\n\n<<<\n\nimage::a.png[]\n====\n'
    const doc = load(box)
    expect(doc.content[0].content.map((n: any) => n.type)).toEqual(['codeBlock', 'asciidocPageBreak', 'asciidocImage'])
    expect(serialize(doc)).toBe(box)
    doc.content[0].content[0].content = text('b')
    expect(serialize(through(doc))).toBe(box.replace('\na\n', '\nb\n'))
    // The line would close the example around the code block, so the example gets longer.
    doc.content[0].content[0].content = text('====')
    const out = serialize(through(doc))
    expect(out).toBe(box.replaceAll('====', '=====').replace('\na\n', '\n====\n'))
    expect(load(out).content[0].content[0].content).toEqual(text('===='))
  })

  it('get longer delimiters when the text contains them', () => {
    expect(code('----\na\n----\n', 'a\n----\n-----\nb')).toBe('------\na\n----\n-----\nb\n------\n')
    expect(code('....\na\n....\n', '.... ')).toBe('.....\n.... \n.....\n')
    expect(code('----\na\n----\n', '....')).toBe('----\n....\n----\n')
    // A fence has exactly three characters.
    expect(code('```js\na\n```\n', '```')).toBe('[source,js]\n----\n```\n----\n')
  })

  it('change the language in its place only', () => {
    const block = '\n----\na\n----\n'
    expect(language('.T\n[source, java ,linenums]' + block, 'kotlin')).toBe('.T\n[source, kotlin ,linenums]' + block)
    expect(language('[source%linenums,java]' + block, 'c++')).toBe('[source%linenums,c++]' + block)
    expect(language('[,java]' + block, 'ruby')).toBe('[,ruby]' + block)
    expect(language('[source]' + block, 'java')).toBe('[source,java]' + block)
    expect(language('[source,subs="+quotes"]' + block, 'java')).toBe('[source,java,subs="+quotes"]' + block)
    expect(language('.T' + block, 'java')).toBe('.T\n[source,java]' + block)
    expect(language('[source,java]' + block, null)).toBe('[source]' + block)
    expect(language('[source,java,linenums]' + block, null)).toBe('[source,,linenums]' + block)
    expect(language('```js\na\n```\n', 'ts')).toBe('```ts\na\n```\n')
    // Not clear where, or not a language: nothing is rewritten.
    expect(language('[source,language=java]' + block, 'ruby')).toBe('[source,language=java]' + block)
    expect(language('[source,java]' + block, 'a,b]')).toBe('[source,java]' + block)
  })

  it('may be empty', () => {
    expect(code('[source,java]\n----\na\n----\n', '')).toBe('[source,java]\n----\n----\n')
    expect(code('----\n----\n', 'a')).toBe('----\na\n----\n')
    expect(language('[source,java]\n----\n\n----\n', 'c')).toBe('[source,c]\n----\n\n----\n')
  })

  it('new ones and converted paragraphs are written with metadata of their own', () => {
    const node = (l: string | null, t: string) => ({ type: 'codeBlock', attrs: { language: l }, content: text(t) })
    expect(serialize(through({ type: 'doc', content: [node('java', 'a\n\nb'), node(null, '----')] })))
      .toBe('[source,java]\n----\na\n\nb\n----\n\n-----\n----\n-----\n')
    // Tiptap keeps the attributes, with them `src`, when it changes the type of a block.
    const toCode = load('[[x]]\nText.\n\nEnd.\n')
    toCode.content[0].type = 'codeBlock'
    expect(serialize(through(toCode))).toBe('[[x]]\n----\nText.\n----\n\nEnd.\n')
    const toText = load('[[x]]\n[source,java]\n----\na b\n----\n\nEnd.\n')
    toText.content[0].type = 'paragraph'
    expect(serialize(through(toText))).toBe('[[x]]\na b\n\nEnd.\n')
  })

  it('stay islands when they are diagrams, not delimited or not clear', () => {
    for (const s of [
      '[plantuml,name,svg]\n----\na -> b\n----\n',
      '[mermaid]\n....\ngraph\n....\n',
      '[source]\nno delimiters\n',
      ' indented\n',
      '----\r\na\r\n----\r\n',
      '----\nunclosed\n',
      // The first closing delimiter does not count: it is inside a condition that is false.
      '----\nifdef::never[]\n----\nendif::[]\na\n----\n',
    ]) {
      expect(types(s)).toContain('asciidocRaw')
      expect(types(s)).not.toContain('codeBlock')
      expect(serialize(load(s))).toBe(s)
    }
  })
})

describe('block images', () => {
  it('are read with alt, width and title', () => {
    const doc = load('.The *title*\n[#fig]\nimage::{dir}/a b.png["A, b", 200, link="x"]  \n\nEnd.\n')
    const { src, marker, ...attrs } = doc.content[0].attrs
    expect(attrs).toEqual({ target: '{dir}/a b.png', alt: 'A, b', width: '200', title: 'The *title*' })
  })

  it('an edit changes only its part of the macro', () => {
    const src = '.T\n[#fig]\nimage::a.png["A", 200, link="x"]  \n\nEnd.\n'
    expect(image(src, { alt: 'B' })).toBe(src.replace('"A"', '"B"'))
    expect(image(src, { width: '50%' })).toBe(src.replace('200', '50%'))
    expect(image(src, { target: 'b.svg' })).toBe(src.replace('a.png', 'b.svg'))
    expect(image(src, { title: 'New' })).toBe(src.replace('.T', '.New'))
    expect(image(src, { title: null })).toBe(src.replace('.T\n', ''))
    expect(image(src, { width: null })).toBe(src.replace(' 200,', ''))
  })

  it('named and positional attributes keep their form', () => {
    expect(image('image::a.png[alt=A,width=1,align=left]\n', { alt: 'B', width: '2' })).toBe('image::a.png[alt=B,width=2,align=left]\n')
    expect(image('image::a.png[A,1,2]\n', { width: null })).toBe('image::a.png[A,,2]\n')
    expect(image('image::a.png[A,width=1]\n', { alt: '' })).toBe('image::a.png[width=1]\n')
    expect(image('image::a.png[width=1]\n', { alt: 'A' })).toBe('image::a.png[A,width=1]\n')
    expect(image('image::a.png[A]\n', { width: '1', title: 'T' })).toBe('.T\nimage::a.png[A,width=1]\n')
    expect(image('image::a.png[]\n', { width: '1' })).toBe('image::a.png[width=1]\n')
    expect(image('image::a.png[A,title="T"]\n', { title: 'New, one' })).toBe('image::a.png[A,title="New, one"]\n')
  })

  it('escape an alt text so that Asciidoctor reads the same', () => {
    for (const src of ['image::a.png[A,100]\n', 'image::a.png[alt=A,width=100]\n', 'image::a.png["A",100]\n', 'image::a.png[width=100]\n']) {
      for (const alt of ['a, b', 'say "hi"', "it's", "'quoted'", 'k=v', 'x [y] z', '"', 'None', 'a\\"b', 'end "']) {
        const out = image(src, { alt })
        expect(read(out)).toEqual({ alt, width: '100' })
        expect(load(out).content[0].attrs.alt).toBe(alt)
      }
    }
  })

  it('new ones are written with a title line; without a target they have no form', () => {
    const doc = through({ type: 'doc', content: [
      { type: 'asciidocImage', attrs: { target: 'a.png', alt: 'A, b', width: '10', title: '.T' } },
      { type: 'asciidocImage', attrs: { target: '' } },
    ] })
    expect(serialize(doc)).toBe('.{empty}.T\nimage::a.png["A, b",width=10]\n')
  })

  it('stay islands when a value comes from elsewhere or is written twice', () => {
    for (const s of ['[width=100]\nimage::a.png[A]\n', 'image::a.png[A,alt=B]\n', '.T\n\nimage::a.png[A]\n', 'video::a.mp4[]\n']) {
      expect(types(s)).toContain('asciidocRaw')
      expect(serialize(load(s))).toBe(s)
    }
  })
})

describe('breaks', () => {
  it('keep their written form', () => {
    const src = "'''\n\n---\n\n***\n\n[%always]\n<<<\n\nEnd.\n"
    const doc = load(src)
    expect(doc.content.map((n: any) => n.type)).toEqual(['horizontalRule', 'horizontalRule', 'horizontalRule', 'asciidocPageBreak', 'paragraph'])
    expect(serialize(doc)).toBe(src)
  })

  it("new ones are written as ''' and <<<", () => {
    const doc = load('A.\n\nB.\n')
    doc.content.splice(1, 0, { type: 'horizontalRule' }, { type: 'asciidocPageBreak' })
    expect(serialize(through(doc))).toBe("A.\n\n'''\n\n<<<\n\nB.\n")
  })
})

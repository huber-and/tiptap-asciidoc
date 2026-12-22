/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// The document header, includes and diagrams: one part is edited, everything else stays as written.
import { describe, expect, it } from 'vitest'
import Asciidoctor from '@asciidoctor/core'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Node as N } from '@tiptap/pm/model'
import { parse, serialize, AsciidocExtensions } from '../src/index.ts'
import { headerSource } from '../src/blocks.ts'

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
/** Loads a source, checks the round trip, applies `edit` to the document and writes it. */
const edited = (src: string, edit: (nodes: any[], doc: any) => void) => {
  const doc = load(src)
  expect(serialize(doc)).toBe(src)
  edit(doc.content, doc)
  return serialize(through(doc))
}

const HEAD = 'ifndef::imagesdir[:imagesdir: ../images]\n\n[[top]]\n= The Title\nAu Thor <a@b.example>\n:toc:\n\n\nText.\n'

describe('document header', () => {
  it('the title is edited, the lines around it stay', () => {
    expect(types(HEAD)).toEqual(['asciidocHeader', 'paragraph'])
    expect(edited(HEAD, ([h]) => { h.content = text('New *one*') })).toContain('[[top]]\n= New ')
    expect(edited(HEAD, ([h]) => { h.content = text('New') })).toBe(HEAD.replace('The Title', 'New'))
  })

  it('works for a title alone, without a blank line and with markup', () => {
    for (const s of ['= T\n', '= T', '= T\nAuthor Name\n', '= A *b* and `c`: {sub}\n\nx\n']) {
      expect(types(s)[0]).toBe('asciidocHeader')
      expect(serialize(load(s))).toBe(s)
    }
    expect(edited('= T', ([h]) => { h.content = text('U') })).toBe('= U')
  })

  it('stays an island without a title or with a title in a condition', () => {
    for (const s of [':a: b\n\nText.\n', 'ifdef::never[]\n= A\nendif::[]\nifndef::never[]\n= B\nendif::[]\n\nText.\n']) {
      expect(types(s)).not.toContain('asciidocHeader')
      expect(serialize(load(s))).toBe(s)
    }
  })

  it('the lines around the title can be edited', () => {
    const src = load(HEAD).content[0].attrs.src
    expect(headerSource(src).before).toBe('ifndef::imagesdir[:imagesdir: ../images]\n\n[[top]]')
    expect(headerSource(src).after).toBe('Au Thor <a@b.example>\n:toc:')
    expect(edited(HEAD, ([h]) => { h.attrs.src = headerSource(h.attrs.src).write('after', ':toc: left') }))
      .toBe('ifndef::imagesdir[:imagesdir: ../images]\n\n[[top]]\n= The Title\n:toc: left\n\n\nText.\n')
    expect(edited(HEAD, ([h]) => { h.attrs.src = headerSource(h.attrs.src).write('before', '') }))
      .toBe('= The Title\nAu Thor <a@b.example>\n:toc:\n\n\nText.\n')
    expect(edited('= T\n\nText.\n', ([h]) => { h.attrs.src = headerSource(h.attrs.src).write('after', ':toc:') })).toBe('= T\n:toc:\n\nText.\n')
  })

  it('stays at the top, and a copy further down becomes a section title', () => {
    expect(edited(HEAD, (_, doc) => { doc.content.reverse() })).toMatch(/^ifndef[^]*:toc:\n\n\nText\.\n/)
    const copied = edited(HEAD, (_, doc) => { doc.content.push(structuredClone(doc.content[0])) })
    expect(copied.startsWith(HEAD)).toBe(true)
    expect(copied).toContain('\n== The Title')
    expect(copied.match(/:toc:/g)).toHaveLength(1)
  })

  it('keeps the attributes when the title becomes a paragraph or is deleted as text', () => {
    const para = edited(HEAD, ([h]) => { h.type = 'paragraph' })
    expect(para).toContain(':toc:')
    expect(para).toContain('imagesdir: ../images')
    expect(para).toContain('The Title')
    expect(para).not.toContain('= The Title')
    expect(edited(HEAD, ([h]) => { h.content = [] })).toContain(':toc:')
  })
})

describe('includes', () => {
  it('target and options are edited', () => {
    const s = 'A.\n\n[[i]]\ninclude::partial$a b.adoc[tag=x]  \n\nB.\n'
    expect(types(s)).toEqual(['paragraph', 'asciidocInclude', 'paragraph'])
    expect(edited(s, ([, i]) => { i.attrs.options = 'tag=y' })).toBe(s.replace('tag=x', 'tag=y'))
    expect(edited(s, ([, i]) => { i.attrs.target = 'c.adoc' })).toBe(s.replace('partial$a b.adoc', 'c.adoc'))
  })

  it('a line break in a field does not break the line', () => {
    expect(edited('include::a.adoc[]\n', ([i]) => { i.attrs.options = 'tag=x\n\n== No' })).toBe('include::a.adoc[tag=x == No]\n')
  })

  it('stays protected when more text follows, and escaped ones are text', () => {
    const s = 'include::a.adoc[]\ninclude::b.adoc[]\n'
    expect(types(s)).not.toContain('asciidocInclude')
    expect(serialize(load(s))).toBe(s)
    expect(types('\\include::a.adoc[]\n')).not.toContain('asciidocInclude')
  })

  it('a new one is written', () => {
    expect(serialize({ type: 'doc', content: [{ type: 'asciidocInclude', attrs: { target: 'a.adoc', options: '' } }] } as any)).toContain('include::a.adoc[]')
  })
})

describe('diagrams', () => {
  it('the text is edited, style, name and delimiters stay', () => {
    for (const [open, d] of [['[plantuml,name,svg]', '----'], ['.Title\n[mermaid]', '....'], ['[plantuml#id]', '-----']]) {
      const s = `${open}\n${d}\na -> b\n${d}\n\nEnd.\n`
      expect(types(s)).toEqual(['asciidocDiagram', 'paragraph'])
      expect(edited(s, ([n]) => { n.content = text('a -> c\n\nc -> d') })).toBe(s.replace('a -> b', 'a -> c\n\nc -> d'))
    }
  })

  it('the text cannot close the block', () => {
    const out = edited('[plantuml]\n----\na\n----\n', ([n]) => { n.content = text('a\n----\nb') })
    expect(out).toBe('[plantuml]\n-----\na\n----\nb\n-----\n')
  })

  it('turned into a paragraph it loses the style, and a new one gets it', () => {
    expect(edited('[plantuml,x]\n----\na\n----\n', ([n]) => { n.type = 'paragraph' })).not.toContain('plantuml')
    expect(serialize({ type: 'doc', content: [{ type: 'asciidocDiagram', attrs: { kind: 'mermaid' }, content: text('x') }] } as any))
      .toContain('[mermaid]\n----\nx\n----')
  })

  it('with open block delimiters it stays an island', () => {
    const s = '[plantuml]\n--\na -> b\n--\n'
    expect(types(s)).toEqual(['asciidocRaw'])
    expect(serialize(load(s))).toBe(s)
  })
})

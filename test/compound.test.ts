/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Compound blocks (example, sidebar, quote, open, delimited admonitions): their content is
// editable, the delimiters and metadata stay as written, and edits stay inside the child block.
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

const src = [
  'Before.',
  '',
  '.A title',
  '[#ex]',
  '====',
  'First paragraph',
  'wrapped.',
  '',
  '* one',
  '* two',
  '',
  '// a comment',
  '----',
  'code',
  '----',
  '====',
  '',
  '[NOTE]',
  '======',
  'Inside a note.',
  '======',
  '',
  '****',
  'Sidebar text.',
  '',
  '[quote, Someone]',
  '____',
  'Nested quote.',
  '____',
  '****',
  '',
  '--',
  'Open block.',
  '--',
  '',
  'After.',
  '',
].join('\n')

describe('compound blocks', () => {
  it('become editable containers and round-trip', () => {
    const doc = load(src)
    expect(doc.content.map((n: any) => n.type)).toEqual(['paragraph', 'asciidocBlock', 'asciidocBlock', 'asciidocBlock', 'asciidocBlock', 'paragraph'])
    expect(doc.content.slice(1, 5).map((n: any) => n.attrs.kind)).toEqual(['example', 'NOTE', 'sidebar', 'open'])
    expect(doc.content[1].attrs.title).toBe('A title')
    expect(doc.content[1].content.map((n: any) => n.type)).toEqual(['paragraph', 'bulletList', 'codeBlock'])
    expect(doc.content[3].content[1].type).toBe('asciidocBlock')
    expect(serialize(doc)).toBe(src)
  })

  it('an edit inside changes only that line', () => {
    const doc = load(src)
    doc.content[1].content[0].content = [{ type: 'text', text: 'Changed paragraph wrapped.' }]
    doc.content[3].content[1].content[0].content = [{ type: 'text', text: 'Nested quote, edited.' }]
    expect(serialize(doc)).toBe(src.replace('First paragraph', 'Changed paragraph').replace('Nested quote.', 'Nested quote, edited.'))
  })

  it('a paragraph added inside appears between the delimiters', () => {
    const doc = load(src)
    doc.content[4].content.push({ type: 'paragraph', content: [{ type: 'text', text: 'More.' }] })
    expect(serialize(doc)).toContain('--\nOpen block.\n\nMore.\n--')
  })

  it('a delimiter inside a listing opens no block; an unmatched one stays an island', () => {
    expect(load('----\n====\n----\n').content[0].type).toBe('codeBlock')
    expect(load('====\n').content[0].type).toBe('asciidocRaw')
  })
})

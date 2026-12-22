/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Admonition paragraphs and description lists: editable, and edits stay inside the block.
import { describe, expect, it } from 'vitest'
import Asciidoctor from '@asciidoctor/core'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Node as N } from '@tiptap/pm/model'
import { parse, serialize, AsciidocExtensions } from '../src/index.ts'

const a = Asciidoctor()
const schema = getSchema([StarterKit, ...AsciidocExtensions])
const load = (src: string) => N.fromJSON(schema, parse(a, src)).toJSON() as any

describe('admonition paragraphs', () => {
  const src = 'Intro.\n\nNOTE: Keep *this* short\nand clear.\n\nOutro.\n'
  it('are editable and round-trip', () => {
    const doc = load(src)
    expect(doc.content.map((n: any) => n.type)).toEqual(['paragraph', 'admonition', 'paragraph'])
    expect(serialize(doc)).toBe(src)
  })
  it('an edit keeps the kind and changes only that block', () => {
    const doc = load(src)
    doc.content[1].attrs.kind = 'TIP'
    expect(serialize(doc)).toBe('Intro.\n\nTIP: Keep *this* short\nand clear.\n\nOutro.\n')
  })
})

describe('description lists', () => {
  const src = 'Main process:: Knows Antora.\nRenderer::\n  Knows the UI\n  and nothing else.\n\nAfter.\n'
  it('are editable and round-trip', () => {
    const doc = load(src)
    expect(doc.content[0].type).toBe('descriptionList')
    expect(serialize(doc)).toBe(src)
  })
  it('an edited entry regenerates the list in one-line form', () => {
    const doc = load(src)
    doc.content[0].content[0].content[1].content = [{ type: 'text', text: 'Knows Antora and the file system.' }]
    expect(serialize(doc)).toBe('Main process:: Knows Antora and the file system.\nRenderer:: Knows the UI and nothing else.\n\nAfter.\n')
  })
  it('several terms per entry stay an island', () => {
    expect(load('A::\nB:: shared text\n')['content'][0].type).toBe('asciidocRaw')
  })
})

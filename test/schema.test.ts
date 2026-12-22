/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// The ProseMirror JSON from `parse` must survive Tiptap's real schema (StarterKit plus this
// library's extensions) unchanged in meaning: a mark or attribute the schema drops would silently
// rewrite the source on save. ProseMirror's fromJSON/toJSON needs no DOM.
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import Asciidoctor from '@asciidoctor/core'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Node as PMNodeClass } from '@tiptap/pm/model'
import { parse, serialize, AsciidocExtensions } from '../src/index.ts'

const asciidoctor = Asciidoctor()
asciidoctor.LoggerManager.setLogger(asciidoctor.NullLogger.create())
const schema = getSchema([StarterKit, TableKit, ...AsciidocExtensions])
const ROOTS = [
  new URL('../demo', import.meta.url).pathname,
  join(homedir(), 'git/huber-and/antora-studio/architecture-docs/src'),
  ...(process.env.ROUNDTRIP_DIRS?.split(':').filter(Boolean) ?? []),
].filter(existsSync)
const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return n.startsWith('.') || n === 'node_modules' ? [] : statSync(p).isDirectory() ? files(p) : n.endsWith('.adoc') ? [p] : [] })

describe('Tiptap schema', () => {
  it('keeps every node, mark and attribute the model needs', () => {
    const failures: string[] = []
    for (const f of ROOTS.flatMap(files)) {
      const src = readFileSync(f, 'utf8')
      const through = PMNodeClass.fromJSON(schema, parse(asciidoctor, src)).toJSON()
      if (serialize(through) !== src) failures.push(f)
    }
    expect(failures).toEqual([])
  })

  it('an xref keeps target and form; changing its text writes the macro with text', () => {
    const src = 'See xref:other.adoc[] and <<anchor,the anchor>>.\n'
    const doc = PMNodeClass.fromJSON(schema, parse(asciidoctor, src)).toJSON()
    expect(serialize(doc)).toBe(src)
    const para = doc.content.find((n: any) => n.type === 'paragraph')
    const ref = para.content.find((t: any) => t.marks?.some((m: any) => m.type === 'xref' && m.attrs.target === 'other.adoc'))
    ref.text = 'Other page'
    // Regenerated paragraphs are re-wrapped to the original width; compare the text.
    expect(serialize(doc).replace(/\n(?!$)/g, ' ')).toBe('See xref:other.adoc[Other page] and <<anchor,the anchor>>.\n')
  })

  it('keeps **unconstrained** bold where the author wrote it', () => {
    const src = 'It **never** leaves, and *this* is constrained.\n'
    const doc = PMNodeClass.fromJSON(schema, parse(asciidoctor, src)).toJSON()
    doc.content[0].content.push({ type: 'text', text: ' More.' })
    expect(serialize(doc).replace(/\n(?!$)/g, ' ')).toBe('It **never** leaves, and *this* is constrained. More.\n')
  })
})

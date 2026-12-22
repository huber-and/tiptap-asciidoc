/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { parse, serialize, AsciidocExtensions, AsciidocRaw } from '../src/index.ts'
import sample from './sample.adoc?raw'

const asciidoctor = (window as any).Asciidoctor()
// Islands are the author's own document; a host that shows untrusted documents must sanitise this HTML.
const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
const render = (source: string) => {
  const html = asciidoctor.convert(source, { safe: 'secure', attributes: { 'attribute-missing': 'skip' } }) as string
  // The document header renders to nothing in embedded mode: show its source instead.
  return html.replace(/<[^>]+>/g, '').trim() ? html : `<pre>${escape(source)}</pre>`
}

const doc = parse(asciidoctor, sample)
const blocks = doc.content ?? []
const editable = blocks.filter((n) => n.type !== 'asciidocRaw').length
document.getElementById('stat')!.textContent =
  `Sample: arc42 chapter 1 of Antora Studio · ${blocks.length} blocks, ${editable} editable, ` +
  `${blocks.length - editable} island${blocks.length - editable === 1 ? '' : 's'} · unchanged round trip byte-identical: ${serialize(doc) === sample ? 'yes' : 'no'}`

const source = document.getElementById('source')!
const original = sample.split('\n')
const show = (text: string) => {
  source.innerHTML = text
    .split('\n')
    .map((l, i) => {
      const esc = l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!) || ' '
      return l === original[i] ? esc : `<span class="changed">${esc}</span>`
    })
    .join('\n')
}

const editor = new Editor({
  element: document.getElementById('editor')!,
  extensions: [
    StarterKit.configure({ link: { openOnClick: false } }),
    TableKit,
    ...AsciidocExtensions.filter((e) => e !== AsciidocRaw),
    AsciidocRaw.configure({ render }),
  ],
  content: doc,
  onUpdate: ({ editor }) => show(serialize(editor.getJSON() as any)),
})
show(serialize(editor.getJSON() as any))
document.getElementById('reset')!.addEventListener('click', () => {
  editor.commands.setContent(parse(asciidoctor, sample))
  show(serialize(editor.getJSON() as any))
})
;(window as any).__demo = { editor, serialize, sample }

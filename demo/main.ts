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
import { parse, serialize, AsciidocExtensions, AsciidocRaw, AsciidocInline } from '../src/index.ts'
import sample from './sample.adoc?raw'

const asciidoctor = (window as any).Asciidoctor()
// Islands are the author's own document; a host that shows untrusted documents must sanitise this HTML.
const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
const render = (source: string) => {
  const html = asciidoctor.convert(source, { safe: 'secure', attributes: { 'attribute-missing': 'skip' } }) as string
  // The document header renders to nothing in embedded mode: show its source instead.
  return html.replace(/<[^>]+>/g, '').trim() ? html : `<pre>${escape(source)}</pre>`
}

const renderInline = (source: string) => {
  const html = asciidoctor.convert(source, { safe: 'secure', doctype: 'inline', attributes: { 'attribute-missing': 'skip' } }) as string
  // Anchors and index terms render to nothing: the node then shows its source.
  return /<img/.test(html) || html.replace(/<[^>]+>/g, '').trim() ? html : ''
}

const doc = parse(asciidoctor, sample)
const blocks = doc.content ?? []
const editable = blocks.filter((n) => n.type !== 'asciidocRaw').length
document.getElementById('stat')!.textContent =
  `Sample: arc42 chapter 1 of Antora Studio · ${blocks.length} blocks, ${editable} editable, ` +
  `${blocks.length - editable} island${blocks.length - editable === 1 ? '' : 's'} · unchanged round trip byte-identical: ${serialize(doc) === sample ? 'yes' : 'no'}`

const source = document.getElementById('source')!
const original = sample.split('\n')

/** Which lines are not in the original, by a longest common subsequence: added lines shift the rest. */
function changedLines (lines: string[]): boolean[] {
  const n = original.length
  const m = lines.length
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i][j] = original[i] === lines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  }
  const changed = lines.map(() => true)
  for (let i = 0, j = 0; i < n && j < m;) {
    if (original[i] === lines[j]) {
      changed[j++] = false
      i++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return changed
}

const show = (text: string) => {
  const changed = changedLines(text.split('\n'))
  source.innerHTML = text
    .split('\n')
    .map((l, i) => {
      const esc = l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!) || ' '
      return !changed[i] ? esc : `<span class="changed">${esc}</span>`
    })
    .join('\n')
}

const editor = new Editor({
  element: document.getElementById('editor')!,
  extensions: [
    StarterKit.configure({ link: { openOnClick: false } }),
    TableKit,
    ...AsciidocExtensions.filter((e) => e !== AsciidocRaw && e !== AsciidocInline),
    AsciidocRaw.configure({ render }),
    AsciidocInline.configure({ render: renderInline }),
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

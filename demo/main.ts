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
import { parse, serialize, AsciidocExtensions, AsciidocRaw, AsciidocInline, AsciidocDiagram } from '../src/index.ts'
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

/** Stands in for a diagram service such as Kroki: draws `A -> B` lines, so the page needs no server. */
const renderDiagram = (source: string) => {
  const arrows = [...source.matchAll(/^(\w+) -> (\w+)$/gm)]
  if (!arrows.length) throw new Error('nothing to draw')
  const names = [...new Set(arrows.flatMap(([, from, to]) => [from, to]))]
  const x = (name: string) => names.indexOf(name) * 130 + 60
  const height = arrows.length * 26 + 50
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${names.length * 130}" height="${height}" font-size="13" text-anchor="middle" stroke="currentColor" fill="none">` +
    names.map((n) => `<rect x="${x(n) - 45}" y="4" width="90" height="24" rx="4"/><text x="${x(n)}" y="21" stroke="none" fill="currentColor">${n}</text><path d="M${x(n)} 28V${height}" stroke-dasharray="4"/>`).join('') +
    arrows.map(([, from, to], i) => {
      const y = i * 26 + 52
      const back = x(to) < x(from) ? 7 : -7
      return `<path d="M${x(from)} ${y}H${x(to)}m${back} -5L${x(to)} ${y}l${back} 5"/>`
    }).join('') + '</svg>'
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
    ...AsciidocExtensions.filter((e) => e !== AsciidocRaw && e !== AsciidocInline && e !== AsciidocDiagram),
    AsciidocRaw.configure({ render }),
    AsciidocInline.configure({ render: renderInline }),
    AsciidocDiagram.configure({ render: renderDiagram }),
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

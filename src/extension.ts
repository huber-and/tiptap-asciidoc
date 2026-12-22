/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Tiptap integration: carries the source-preserving attributes through the editor and shows
// everything outside the supported subset as an AsciiDoc "island".
import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core'

/** Keeps `src` (original source of the block) and `marker` (list marker) on the editable nodes. */
export const AsciidocSource = Extension.create({
  name: 'asciidocSource',
  addGlobalAttributes () {
    return [
      {
        types: ['heading', 'paragraph', 'bulletList', 'orderedList', 'admonition', 'descriptionList', 'table', 'asciidocBlock'],
        attributes: {
          src: { default: null, rendered: false, keepOnSplit: false },
          marker: { default: null, rendered: false, keepOnSplit: false },
        },
      },
      {
        // `**x**` written where `*x*` would do: kept so that untouched markup is not rewritten.
        types: ['bold', 'italic', 'code'],
        attributes: { unconstrained: { default: null, rendered: false } },
      },
    ]
  },
})

export type RawRenderer = (source: string) => string

/**
 * A block the editor does not model (tables, delimited blocks, complex lists, the document header,
 * ...). It keeps its source verbatim and is shown rendered. A double click edits the source.
 */
export const AsciidocRaw = Node.create<{ render: RawRenderer }>({
  name: 'asciidocRaw',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addOptions () {
    return { render: (s: string) => `<pre>${s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)}</pre>` }
  },

  addAttributes () {
    return { source: { default: '' }, gap: { default: '' } }
  },

  parseHTML () {
    return [{ tag: 'div[data-asciidoc-raw]' }]
  },

  renderHTML ({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-asciidoc-raw': '' })]
  },

  addNodeView () {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement('div')
      dom.className = 'asciidoc-raw'
      dom.contentEditable = 'false'
      const label = document.createElement('div')
      label.className = 'asciidoc-raw-label'
      label.textContent = 'AsciiDoc'
      const body = document.createElement('div')
      body.className = 'asciidoc-raw-body'
      dom.append(label, body)
      let current = node
      const show = () => {
        body.innerHTML = this.options.render(current.attrs.source)
      }
      show()
      dom.addEventListener('dblclick', () => {
        const area = document.createElement('textarea')
        area.value = current.attrs.source
        area.rows = Math.min(30, current.attrs.source.split('\n').length + 1)
        body.replaceChildren(area)
        area.focus()
        area.addEventListener('blur', () => {
          const pos = typeof getPos === 'function' ? getPos() : undefined
          if (pos != null && area.value !== current.attrs.source) {
            editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, source: area.value }))
          } else show()
        })
      })
      return {
        dom,
        update (updated) {
          if (updated.type.name !== 'asciidocRaw') return false
          current = updated
          show()
          return true
        },
        stopEvent: (e) => e.target instanceof HTMLTextAreaElement,
        ignoreMutation: () => true,
      }
    }
  },
})

/**
 * A cross-reference (`xref:target[text]`, `<<target,text>>`, or without text). The target and the
 * written form are kept, the text is editable like any text.
 */
export const AsciidocXref = Mark.create({
  name: 'xref',
  inclusive: false,
  excludes: 'link',
  addAttributes () {
    return { target: { default: '' }, form: { default: 'macro' } }
  },
  parseHTML () {
    return [{ tag: 'a[data-xref]', getAttrs: (el) => ({ target: (el as HTMLElement).dataset.xref, form: (el as HTMLElement).dataset.form ?? 'macro' }) }]
  },
  renderHTML ({ HTMLAttributes }) {
    return ['a', { class: 'asciidoc-xref', 'data-xref': HTMLAttributes.target, 'data-form': HTMLAttributes.form, title: `xref: ${HTMLAttributes.target}` }, 0]
  },
})

/** `NOTE: text` and its siblings: a paragraph with a kind. */
export const AsciidocAdmonition = Node.create({
  name: 'admonition',
  group: 'block',
  content: 'inline*',
  defining: true,
  addAttributes () {
    return { kind: { default: 'NOTE' } }
  },
  parseHTML () {
    return [{ tag: 'div[data-admonition]', getAttrs: (el) => ({ kind: (el as HTMLElement).dataset.admonition }) }]
  },
  renderHTML ({ HTMLAttributes }) {
    return ['div', { class: `asciidoc-admonition ${String(HTMLAttributes.kind).toLowerCase()}`, 'data-admonition': HTMLAttributes.kind }, 0]
  },
})

/**
 * A delimited compound block (example `====`, sidebar `****`, quote `____`, open `--`, or an
 * admonition such as `[NOTE]` with `====`). Its content is editable; the delimiters and metadata
 * lines stay as written.
 */
export const AsciidocBlock = Node.create({
  name: 'asciidocBlock',
  group: 'block',
  content: 'block+',
  defining: true,
  isolating: true,
  addAttributes () {
    return { kind: { default: 'example' }, title: { default: null } }
  },
  parseHTML () {
    return [{ tag: 'div[data-asciidoc-block]', getAttrs: (el) => ({ kind: (el as HTMLElement).dataset.asciidocBlock, title: (el as HTMLElement).dataset.title ?? null }) }]
  },
  renderHTML ({ HTMLAttributes }) {
    const kind = String(HTMLAttributes.kind)
    const label = HTMLAttributes.title ? `${kind} · ${HTMLAttributes.title}` : kind
    return ['div', { class: `asciidoc-block ${kind.toLowerCase()}`, 'data-asciidoc-block': kind, 'data-title': HTMLAttributes.title ?? undefined, 'data-label': label }, 0]
  },
})

/** `term:: description` entries. */
export const AsciidocDescriptionList = Node.create({
  name: 'descriptionList',
  group: 'block',
  content: 'descriptionItem+',
  parseHTML: () => [{ tag: 'dl' }],
  renderHTML: () => ['dl', { class: 'asciidoc-dlist' }, 0],
})
export const AsciidocDescriptionItem = Node.create({
  name: 'descriptionItem',
  content: 'descriptionTerm descriptionDetails',
  parseHTML: () => [{ tag: 'div[data-dlist-item]' }],
  renderHTML: () => ['div', { 'data-dlist-item': '' }, 0],
})
export const AsciidocDescriptionTerm = Node.create({
  name: 'descriptionTerm',
  content: 'inline*',
  defining: true,
  parseHTML: () => [{ tag: 'dt' }],
  renderHTML: () => ['dt', 0],
})
export const AsciidocDescriptionDetails = Node.create({
  name: 'descriptionDetails',
  content: 'inline*',
  defining: true,
  parseHTML: () => [{ tag: 'dd' }],
  renderHTML: () => ['dd', 0],
})

/** All extensions needed besides a Tiptap starter kit (paragraph, heading, lists, bold, italic, code, link). */
export const AsciidocExtensions = [
  AsciidocSource,
  AsciidocRaw,
  AsciidocXref,
  AsciidocAdmonition,
  AsciidocDescriptionList,
  AsciidocDescriptionItem,
  AsciidocDescriptionTerm,
  AsciidocDescriptionDetails,
  AsciidocBlock,
]

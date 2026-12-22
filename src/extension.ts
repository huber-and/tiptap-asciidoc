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
        types: ['heading', 'paragraph', 'bulletList', 'orderedList', 'admonition', 'descriptionList', 'table', 'asciidocBlock', 'codeBlock', 'horizontalRule', 'asciidocImage', 'asciidocPageBreak'],
        attributes: {
          src: { default: null, rendered: false, keepOnSplit: false },
          marker: { default: null, rendered: false, keepOnSplit: false },
        },
      },
      {
        // A cell's specifier, style and comments: on the cell, so that they move with it.
        types: ['tableCell', 'tableHeader'],
        attributes: { cell: { default: null, rendered: false } },
      },
      {
        // List items keep the source of their own lines, so that an edit stays inside the item.
        types: ['listItem', 'descriptionItem'],
        attributes: { src: { default: null, rendered: false, keepOnSplit: false } },
      },
      {
        // The separator lines before an island in a list item (other blocks have it in `src`).
        types: ['asciidocRaw'],
        attributes: { lead: { default: null, rendered: false, keepOnSplit: false } },
      },
      {
        // `**x**` written where `*x*` would do: kept so that untouched markup is not rewritten.
        types: ['bold', 'italic', 'code'],
        attributes: { unconstrained: { default: null, rendered: false } },
      },
      {
        // Monospace written as `+text+` in backticks.
        types: ['code'],
        attributes: { literal: { default: null, rendered: false } },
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
 * Inline markup the editor does not model (images, footnotes, passthroughs, anchors, keyboard
 * macros, ...). It keeps its source verbatim and moves with the text. `render` returns the HTML to
 * show, or an empty string to show the source. A double click edits the source.
 */
export const AsciidocInline = Node.create<{ render: RawRenderer }>({
  name: 'asciidocInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addOptions () {
    return { render: () => '' }
  },

  addAttributes () {
    return {
      source: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-asciidoc-inline') ?? '',
        renderHTML: ({ source }) => ({ 'data-asciidoc-inline': source }),
      },
    }
  },

  parseHTML () {
    return [{ tag: 'span[data-asciidoc-inline]' }]
  },

  renderHTML ({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'asciidoc-inline' }), node.attrs.source]
  },

  renderText ({ node }) {
    return node.attrs.source
  },

  addNodeView () {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement('span')
      dom.className = 'asciidoc-inline'
      dom.contentEditable = 'false'
      let current = node
      const show = () => {
        dom.title = current.attrs.source
        const html = this.options.render(current.attrs.source)
        if (html) dom.innerHTML = html
        else dom.textContent = current.attrs.source
      }
      show()
      dom.addEventListener('dblclick', () => {
        if (!editor.isEditable || dom.querySelector('input.asciidoc-inline-source')) return
        const input = document.createElement('input')
        input.className = 'asciidoc-inline-source'
        input.value = current.attrs.source
        input.size = Math.max(8, input.value.length)
        dom.replaceChildren(input)
        input.focus()
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') input.value = current.attrs.source
          if (e.key === 'Enter' || e.key === 'Escape') input.blur()
        })
        input.addEventListener('blur', () => {
          const pos = typeof getPos === 'function' ? getPos() : undefined
          const source = input.value.trim()
          if (pos == null || source === current.attrs.source) return show()
          const { tr } = editor.state
          // Marks around the atom (bold, link) stay; an emptied source removes it.
          editor.view.dispatch(source ? tr.setNodeMarkup(pos, undefined, { source }, current.marks) : tr.delete(pos, pos + current.nodeSize))
        })
      })
      return {
        dom,
        update (updated) {
          if (updated.type.name !== 'asciidocInline') return false
          current = updated
          show()
          return true
        },
        stopEvent: (e) => e.target instanceof HTMLInputElement,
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
  content: 'paragraph block*',
  defining: true,
  parseHTML: () => [{ tag: 'dd' }],
  renderHTML: () => ['dd', 0],
})

/**
 * A block image (`image::target[alt,width]`) with its `.Title`. `resolveSrc` maps the target as
 * written (it may contain `{attribute}` references) to a URL the page can load. A double click
 * edits alt text and width.
 */
export const AsciidocImage = Node.create<{ resolveSrc: (target: string) => string }>({
  name: 'asciidocImage',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addOptions () {
    return { resolveSrc: (target: string) => target }
  },

  addAttributes () {
    return { target: { default: '' }, alt: { default: '' }, width: { default: null }, title: { default: null } }
  },

  parseHTML () {
    return [{
      tag: 'figure[data-asciidoc-image]',
      getAttrs: (el) => {
        const { asciidocImage, alt, width, title } = (el as HTMLElement).dataset
        return { target: asciidocImage, alt: alt ?? '', width: width ?? null, title: title ?? null }
      },
    }]
  },

  renderHTML ({ HTMLAttributes: { target, alt, width, title } }) {
    const img = ['img', { src: this.options.resolveSrc(target), alt, width: width ?? undefined }] as const
    const attrs = { class: 'asciidoc-image', 'data-asciidoc-image': target, 'data-alt': alt, 'data-width': width ?? undefined, 'data-title': title ?? undefined }
    return title ? ['figure', attrs, img, ['figcaption', title]] : ['figure', attrs, img]
  },

  addNodeView () {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement('figure')
      dom.className = 'asciidoc-image'
      dom.contentEditable = 'false'
      let current = node
      let form: HTMLFormElement | null = null
      const show = () => {
        form = null
        const { target, alt, width, title } = current.attrs
        const img = document.createElement('img')
        img.src = this.options.resolveSrc(target)
        img.alt = alt ?? ''
        if (width) img.setAttribute('width', width)
        dom.replaceChildren(img)
        if (title) {
          const caption = document.createElement('figcaption')
          caption.textContent = title
          dom.append(caption)
        }
      }
      show()
      dom.addEventListener('dblclick', () => {
        if (form || !editor.isEditable) return
        const edit = document.createElement('form')
        const field = (name: string) => {
          const label = document.createElement('label')
          const input = document.createElement('input')
          input.value = current.attrs[name] ?? ''
          label.append(name, ' ', input)
          edit.append(label)
          return input
        }
        const alt = field('alt')
        const width = field('width')
        // Closing the form removes the focused field, which fires "focusout" again.
        const close = (save: boolean) => {
          if (form !== edit) return
          form = null
          const pos = typeof getPos === 'function' ? getPos() : undefined
          const attrs = { ...current.attrs, alt: alt.value, width: width.value.trim() || null }
          if (save && pos != null && (attrs.alt !== (current.attrs.alt ?? '') || attrs.width !== (current.attrs.width || null))) {
            editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, attrs))
          } else show()
        }
        edit.addEventListener('submit', (e) => {
          e.preventDefault()
          close(true)
        })
        edit.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') close(false)
          // A form with two fields and no button is not submitted by Enter.
          if (e.key === 'Enter') {
            e.preventDefault()
            close(true)
          }
        })
        edit.addEventListener('focusout', (e) => {
          if (!edit.contains(e.relatedTarget as HTMLElement | null)) close(true)
        })
        form = edit
        dom.append(edit)
        alt.focus()
      })
      return {
        dom,
        update (updated) {
          if (updated.type.name !== 'asciidocImage') return false
          current = updated
          // A change elsewhere must not close the form while the author types in it.
          if (!form) show()
          return true
        },
        stopEvent: (e) => !!form && form.contains(e.target as HTMLElement),
        ignoreMutation: () => true,
      }
    }
  },
})

/** A page break (`<<<`). */
export const AsciidocPageBreak = Node.create({
  name: 'asciidocPageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML: () => [{ tag: 'div[data-asciidoc-page-break]' }],
  renderHTML: () => ['div', { class: 'asciidoc-page-break', 'data-asciidoc-page-break': '' }],
})

/** All extensions needed besides a Tiptap starter kit (paragraph, heading, lists, bold, italic, code, link). */
export const AsciidocExtensions = [
  AsciidocSource,
  AsciidocRaw,
  AsciidocInline,
  AsciidocXref,
  AsciidocAdmonition,
  AsciidocDescriptionList,
  AsciidocDescriptionItem,
  AsciidocDescriptionTerm,
  AsciidocDescriptionDetails,
  AsciidocBlock,
  AsciidocImage,
  AsciidocPageBreak,
]

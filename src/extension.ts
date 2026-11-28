// Tiptap integration: carries the source-preserving attributes through the editor and shows
// everything outside the supported subset as an AsciiDoc "island".
import { Extension, Node, mergeAttributes } from '@tiptap/core'

/** Keeps `src` (original source of the block) and `marker` (list marker) on the editable nodes. */
export const AsciidocSource = Extension.create({
  name: 'asciidocSource',
  addGlobalAttributes () {
    return [
      {
        types: ['heading', 'paragraph', 'bulletList', 'orderedList'],
        attributes: {
          src: { default: null, rendered: false, keepOnSplit: false },
          marker: { default: null, rendered: false, keepOnSplit: false },
        },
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

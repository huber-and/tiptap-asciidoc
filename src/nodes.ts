/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

// Tiptap nodes for the document header, includes and diagrams: a part of each is edited in place,
// the rest of its source is shown and edited in small forms.
import { Node } from '@tiptap/core'
import { headerSource, writeBlock } from './blocks.ts'

/** HTML for AsciiDoc source; an empty string shows the source instead. */
export type Renderer = (source: string) => string

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}

/**
 * A form with one text field per value. It ends once: Enter or leaving it gives the values to
 * `done`, Escape gives null.
 */
export function openForm (host: HTMLElement, values: Record<string, string>, done: (values: Record<string, string> | null) => void): HTMLFormElement {
  const form = document.createElement('form')
  const inputs = Object.entries(values).map(([name, value]) => {
    const label = document.createElement('label')
    const input = document.createElement('input')
    input.value = value
    label.append(name, ' ', input)
    form.append(label)
    return [name, input] as const
  })
  let open = true
  const close = (save: boolean) => {
    // Closing removes the focused field, which fires "focusout" again.
    if (!open) return
    open = false
    done(save ? Object.fromEntries(inputs.map(([name, input]) => [name, input.value])) : null)
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    close(true)
  })
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close(false)
    // A form with several fields and no button is not submitted by Enter.
    if (e.key === 'Enter') {
      e.preventDefault()
      close(true)
    }
  })
  form.addEventListener('focusout', (e) => {
    if (!form.contains(e.relatedTarget as HTMLElement | null)) close(true)
  })
  host.append(form)
  inputs[0][1].focus()
  return form
}

/**
 * The document header: the title is edited like a heading. The lines around it (attribute entries,
 * author, conditions) are shown as source; a double click edits them.
 */
export const AsciidocHeader = Node.create({
  name: 'asciidocHeader',
  group: 'block',
  content: 'inline*',
  defining: true,

  parseHTML () {
    return [{ tag: 'h1[data-asciidoc-header]', priority: 60 }]
  },

  renderHTML () {
    return ['h1', { class: 'asciidoc-header', 'data-asciidoc-header': '' }, 0]
  },

  addKeyboardShortcuts () {
    return {
      // The title is one line, and there is only one: what follows it is a paragraph.
      Enter: ({ editor }) => {
        const { $from, $to } = editor.state.selection
        if ($from.parent.type !== this.type || !$to.sameParent($from)) return false
        return editor.commands.command(({ tr, state, dispatch }) => {
          if (dispatch) tr.deleteSelection().split(tr.selection.from, 1, [{ type: state.schema.nodes.paragraph }]).scrollIntoView()
          return true
        })
      },
    }
  },

  addNodeView () {
    return ({ node, getPos, editor }) => {
      const dom = element('header', 'asciidoc-header')
      const contentDOM = document.createElement('h1')
      const parts = { before: element('pre', 'asciidoc-header-source'), after: element('pre', 'asciidoc-header-source') }
      dom.append(parts.before, contentDOM, parts.after)
      let current = node
      let editing = false
      const show = () => {
        const source = headerSource(current.attrs.src)
        for (const key of ['before', 'after'] as const) {
          parts[key].contentEditable = 'false'
          // Tiptap's own styles collapse line breaks in parts that are not editable.
          parts[key].style.whiteSpace = 'pre-wrap'
          parts[key].textContent = source[key]
          parts[key].hidden = !source[key]
        }
      }
      show()
      for (const key of ['before', 'after'] as const) {
        parts[key].addEventListener('dblclick', () => {
          if (editing || !editor.isEditable) return
          editing = true
          const area = document.createElement('textarea')
          area.value = headerSource(current.attrs.src)[key]
          area.rows = area.value.split('\n').length + 1
          parts[key].replaceChildren(area)
          area.focus()
          area.addEventListener('blur', () => {
            editing = false
            const pos = typeof getPos === 'function' ? getPos() : undefined
            const { [key]: old, write } = headerSource(current.attrs.src)
            if (pos == null || area.value === old) return show()
            editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, src: write(key, area.value) }))
          })
        })
      }
      return {
        dom,
        contentDOM,
        update (updated) {
          if (updated.type.name !== 'asciidocHeader') return false
          current = updated
          if (!editing) show()
          return true
        },
        stopEvent: (e) => e.target instanceof HTMLTextAreaElement,
        ignoreMutation: (m) => m.type !== 'selection' && !contentDOM.contains(m.target),
      }
    }
  },
})

/**
 * `include::target[options]`. The included text belongs to another file; `render` can show it. A
 * double click edits target and options.
 */
export const AsciidocInclude = Node.create<{ render: Renderer }>({
  name: 'asciidocInclude',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addOptions () {
    return { render: () => '' }
  },

  addAttributes () {
    return { target: { default: '' }, options: { default: '' } }
  },

  parseHTML () {
    return [{
      tag: 'div[data-asciidoc-include]',
      getAttrs: (el) => ({ target: (el as HTMLElement).dataset.asciidocInclude, options: (el as HTMLElement).dataset.options ?? '' }),
    }]
  },

  renderHTML ({ HTMLAttributes: { target, options } }) {
    return ['div', { class: 'asciidoc-include', 'data-asciidoc-include': target, 'data-options': options }, `include::${target}[${options}]`]
  },

  addNodeView () {
    return ({ node, getPos, editor }) => {
      const dom = element('div', 'asciidoc-include')
      dom.contentEditable = 'false'
      let current = node
      let form: HTMLFormElement | null = null
      const show = () => {
        form = null
        const { target, options } = current.attrs
        const source = `include::${target}[${options}]`
        dom.replaceChildren(element('div', 'asciidoc-include-label', source))
        const html = this.options.render(source)
        if (!html) return
        const body = element('div', 'asciidoc-include-body')
        body.innerHTML = html
        dom.append(body)
      }
      show()
      dom.addEventListener('dblclick', () => {
        if (form || !editor.isEditable) return
        form = openForm(dom, { target: current.attrs.target, options: current.attrs.options }, (values) => {
          const pos = typeof getPos === 'function' ? getPos() : undefined
          const changed = values && values.target.trim() && (values.target !== current.attrs.target || values.options !== current.attrs.options)
          if (!changed || pos == null) return show()
          form = null
          editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, ...values }))
        })
      })
      return {
        dom,
        update (updated) {
          if (updated.type.name !== 'asciidocInclude') return false
          current = updated
          if (!form) show()
          return true
        },
        stopEvent: (e) => !!form && form.contains(e.target as HTMLElement),
        ignoreMutation: () => true,
      }
    }
  },
})

/**
 * A verbatim block that is shown rendered, such as `[plantuml]` or `[mermaid]`. The text is edited
 * like a code block, with the preview above it. `render` gets the block's AsciiDoc source; without
 * a result only the text is shown.
 */
export const AsciidocDiagram = Node.create<{ render: (source: string) => string | Promise<string>; delay: number }>({
  name: 'asciidocDiagram',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,

  addOptions () {
    return { render: () => '', delay: 300 }
  },

  addAttributes () {
    return { kind: { default: 'plantuml' } }
  },

  parseHTML () {
    return [{ tag: 'pre[data-asciidoc-diagram]', preserveWhitespace: 'full', priority: 60, getAttrs: (el) => ({ kind: (el as HTMLElement).dataset.asciidocDiagram }) }]
  },

  renderHTML ({ node }) {
    return ['pre', { class: 'asciidoc-diagram', 'data-asciidoc-diagram': node.attrs.kind }, ['code', 0]]
  },

  addNodeView () {
    const { delay } = this.options
    return ({ node, getPos, editor }) => {
      const dom = element('div', 'asciidoc-diagram')
      const label = element('div', 'asciidoc-diagram-label')
      const name = element('span', '')
      const toggle = element('button', '')
      const preview = element('div', 'asciidoc-diagram-preview')
      const pre = document.createElement('pre')
      const contentDOM = document.createElement('code')
      toggle.type = 'button'
      label.contentEditable = preview.contentEditable = 'false'
      label.append(name, ' ', toggle)
      pre.append(contentDOM)
      dom.append(label, preview, pre)
      let current = node
      let open = false
      let rendered = false
      let run = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      const layout = () => {
        name.textContent = current.attrs.kind
        toggle.textContent = open ? 'Hide source' : 'Edit source'
        toggle.hidden = !rendered
        preview.hidden = !rendered
        pre.hidden = rendered && !open
      }
      const show = async () => {
        const mine = ++run
        let html = ''
        try {
          html = await this.options.render(writeBlock(current.toJSON(), current.attrs.src ?? undefined) ?? '')
        } catch {
          // A diagram that is being typed is often not valid: keep the last preview.
          if (rendered) return
        }
        // An older, slower result must not replace a newer one.
        if (mine !== run) return
        rendered = !!html
        preview.innerHTML = html
        layout()
      }
      const setOpen = (value: boolean) => {
        open = value
        layout()
        const pos = typeof getPos === 'function' ? getPos() : undefined
        // The button took the focus: put the cursor at the end of the text.
        if (open && pos != null) editor.chain().focus().setTextSelection(pos + 1 + current.content.size).run()
      }
      toggle.addEventListener('click', () => setOpen(!open))
      preview.addEventListener('dblclick', () => editor.isEditable && setOpen(true))
      layout()
      void show()
      return {
        dom,
        contentDOM,
        update (updated) {
          if (updated.type.name !== 'asciidocDiagram') return false
          const same = updated.textContent === current.textContent && updated.attrs === current.attrs
          current = updated
          if (!same) {
            clearTimeout(timer)
            timer = setTimeout(show, delay)
          }
          return true
        },
        stopEvent: (e) => label.contains(e.target as HTMLElement),
        ignoreMutation: (m) => m.type !== 'selection' && !contentDOM.contains(m.target),
        destroy () {
          clearTimeout(timer)
          run++
        },
      }
    }
  },
})

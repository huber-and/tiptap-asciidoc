// The core promise: an unchanged document serialises to exactly its source, and an edit changes
// only the edited block. Checked against real arc42 documentation (read only).
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import Asciidoctor from '@asciidoctor/core'
import { parse, serialize, type PMNode } from '../src/model.ts'

const asciidoctor = Asciidoctor()
const ROOTS = [
  new URL('../architecture-docs/src', import.meta.url).pathname,
  join(homedir(), 'git/huber-and/antora-studio/architecture-docs/src'),
  join(homedir(), 'git/huber-and/atlassian-tools/architecture-docs/src'),
  // More directories, e.g. internal documentation: ROUNDTRIP_DIRS=/a:/b npm test
  ...(process.env.ROUNDTRIP_DIRS?.split(':').filter(Boolean) ?? []),
].filter(existsSync)

function adocFiles (dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (name === 'node_modules' || name.startsWith('.')) return []
    return statSync(p).isDirectory() ? adocFiles(p) : name.endsWith('.adoc') ? [p] : []
  })
}

const files = ROOTS.flatMap(adocFiles)

describe('round trip', () => {
  it(`is byte-identical for ${files.length} real .adoc files`, () => {
    const failures: string[] = []
    let editable = 0
    let total = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      const doc = parse(asciidoctor, src)
      for (const n of doc.content ?? []) {
        total++
        if (n.type !== 'asciidocRaw') editable++
      }
      if (serialize(doc) !== src) failures.push(f)
    }
    console.log(`files ${files.length}, blocks ${total}, editable ${editable} (${Math.round((100 * editable) / Math.max(1, total))} %)`)
    expect(failures).toEqual([])
  })
})

describe('edits stay local', () => {
  const src = [
    '= Title',
    ':toc:',
    '',
    '// a comment that must survive',
    '[[intro]]',
    'First paragraph with *bold* and',
    'a second line.',
    '',
    'ifdef::show[]',
    'Conditional text.',
    'endif::[]',
    '',
    '== Section',
    '',
    '* one',
    '* two `code`',
    '',
    '----',
    'listing',
    '',
    'with blank',
    '----',
    '',
  ].join('\n')

  it('parses the supported subset as editable nodes', () => {
    const types = (parse(asciidoctor, src).content ?? []).map((n) => n.type)
    expect(types).toContain('paragraph')
    expect(types).toContain('heading')
    expect(types).toContain('bulletList')
    expect(serialize(parse(asciidoctor, src))).toBe(src)
  })

  it('changing a word in one paragraph changes only that paragraph', () => {
    const doc = parse(asciidoctor, src)
    const para = doc.content!.find((n) => n.type === 'paragraph')!
    para.content = para.content!.map((t: PMNode) => (t.text?.startsWith('First') ? { ...t, text: t.text.replace('First', 'Opening') } : t))
    const out = serialize(doc)
    // Regenerated and re-wrapped to the paragraph's original width; everything else verbatim.
    expect(out).toBe(src.replace('First paragraph with *bold* and\na second line.', 'Opening paragraph with *bold* and a\nsecond line.'))
    expect(out).toContain('// a comment that must survive')
    expect(out).toContain('ifdef::show[]\nConditional text.\nendif::[]')
  })

  it('changing a list item regenerates only the list', () => {
    const doc = parse(asciidoctor, src)
    const list = doc.content!.find((n) => n.type === 'bulletList')!
    list.content![0].content![0].content = [{ type: 'text', text: 'uno' }]
    expect(serialize(doc)).toBe(src.replace('* one', '* uno'))
  })

  it('a new paragraph after the heading is inserted with blank lines', () => {
    const doc = parse(asciidoctor, src)
    const h = doc.content!.findIndex((n) => n.type === 'heading')
    doc.content!.splice(h + 1, 0, { type: 'paragraph', content: [{ type: 'text', text: 'Inserted.' }] })
    expect(serialize(doc)).toContain('== Section\n\nInserted.\n\n* one')
  })
})

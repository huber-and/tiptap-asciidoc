/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import Asciidoctor from '@asciidoctor/core'
import { parse } from '../src/model.ts'
const a = Asciidoctor()
a.LoggerManager.setLogger(a.NullLogger.create())
const roots = (process.env.DIRS ?? '').split(':')
const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return n.startsWith('.') || n === 'node_modules' ? [] : statSync(p).isDirectory() ? files(p) : n.endsWith('.adoc') ? [p] : [] })
const kinds = new Map<string, number>()
for (const f of roots.flatMap(files)) for (const n of parse(a, readFileSync(f, 'utf8')).content ?? []) {
  if (n.type !== 'asciidocRaw') continue
  const src = String(n.attrs!.source)
  const lines = src.split('\n')
  const first = lines.find((l) => l.trim() && !/^\[|^\.\S|^\/\//.test(l)) ?? ''
  const k =
    /^ifn?def::|^endif::|^ifeval/.test(first) ? 'conditional' :
    /^\|===/.test(first) ? 'table' :
    /^(----|\.\.\.\.|\+\+\+\+)/.test(first) ? 'listing/literal/pass' :
    /^(====|\*\*\*\*|____|--)$/.test(first) ? 'compound block' :
    /^(NOTE|TIP|IMPORTANT|WARNING|CAUTION):/.test(first) ? 'admonition paragraph' :
    /^(\*+|-|\.+|\d+\.)\s/.test(first) ? (lines.some((l) => l.trim() === '+') ? 'list with continuation' : /xref:[^\[]*\[\]|<<[^,>]+>>/.test(src) ? 'list with empty xref' : 'list other') :
    /^=+ /.test(first) ? 'header/title' :
    /^[\w.-]+::/.test(first) ? 'block macro' :
    /^:[\w-]+!?:/.test(first) ? 'attribute entries' :
    /^\S.*::(\s|$)/.test(first) ? 'description list' :
    /xref:[^\[]*\[\]|<<[^,>]+>>/.test(src) ? 'paragraph with empty xref' :
    /\{[\w-]+\}/.test(src) ? 'paragraph with {attr}' :
    /footnote:|kbd:|pass:|\+\+|\^|~|#/.test(src) ? 'paragraph with other inline' :
    'paragraph other'
  kinds.set(k, (kinds.get(k) ?? 0) + 1)
}
console.log([...kinds].sort((x, y) => y[1] - x[1]).map(([k, v]) => `${v}\t${k}`).join('\n'))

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
const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return n.startsWith('.') || n === 'node_modules' ? [] : statSync(p).isDirectory() ? files(p) : n.endsWith('.adoc') ? [p] : [] })
let shown = 0
for (const f of files(process.env.DIR!)) for (const n of parse(a, readFileSync(f, 'utf8')).content ?? []) {
  if (n.type !== 'asciidocRaw' || shown >= 8) continue
  const src = String(n.attrs!.source)
  const first = src.split('\n').find((l) => l.trim() && !/^\[|^\.\S|^\/\//.test(l)) ?? ''
  if (/^(\||-{4}|\.{4}|=|\*|-|\.|\d+\.|:|ifn?def|endif|NOTE|TIP|[\w-]+::)/.test(first)) continue
  shown++
  console.log('-----\n' + src.slice(0, 260))
}

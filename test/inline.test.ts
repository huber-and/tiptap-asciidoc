/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

import { describe, expect, it } from 'vitest'
import { inlineToAsciiDoc } from '../src/inline.ts'

describe('inlineToAsciiDoc', () => {
  it('uses unconstrained markup inside a word', () => {
    expect(inlineToAsciiDoc([{ type: 'text', text: 'Five d', marks: [{ type: 'bold' }] }, { type: 'text', text: 'ecisions' }])).toBe('**Five d**ecisions')
    expect(inlineToAsciiDoc([{ type: 'text', text: 'see ' }, { type: 'text', text: 'x', marks: [{ type: 'bold' }] }, { type: 'text', text: 'y' }])).toBe('see **x**y')
  })
  it('uses constrained markup at word boundaries', () => {
    expect(inlineToAsciiDoc([{ type: 'text', text: 'a ' }, { type: 'text', text: 'bold', marks: [{ type: 'bold' }] }, { type: 'text', text: ' word' }])).toBe('a *bold* word')
  })
  it('looks past a link when deciding', () => {
    expect(inlineToAsciiDoc([{ type: 'text', text: 'x', marks: [{ type: 'italic' }] }, { type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: 'https://a.b' } }] }])).toBe('__x__https://a.b[site]')
  })
})

/*
 * Copyright (c) 2026 Andreas Huber
 *
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 *
 * @author Andreas Huber
 */

import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// Asciidoctor.js 2.x (Opal) breaks when bundled as a strict-mode ES module, so the demo loads its
// browser build as a classic script, asciidoctor.js next to index.html (global `Asciidoctor`).
// The dev server serves it, the build copies it. `base: './'` lets the build run under any path
// (GitHub Pages serves it at /tiptap-asciidoc/).
const require = createRequire(import.meta.url)
const browserBuild = require.resolve('@asciidoctor/core/dist/browser/asciidoctor.js')

export default defineConfig({
  base: './',
  build: { outDir: '../dist-demo', emptyOutDir: true },
  plugins: [
    {
      name: 'asciidoctor-classic-script',
      configureServer (server) {
        server.middlewares.use('/asciidoctor.js', (_req, res) => {
          res.setHeader('content-type', 'text/javascript')
          res.end(readFileSync(browserBuild))
        })
      },
      generateBundle () {
        this.emitFile({ type: 'asset', fileName: 'asciidoctor.js', source: readFileSync(browserBuild) })
      },
    },
  ],
})

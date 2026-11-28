import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// Asciidoctor.js 2.x (Opal) breaks when bundled as a strict-mode ES module, so the demo serves its
// browser build as a classic script at /asciidoctor.js (global `Asciidoctor`).
const require = createRequire(import.meta.url)
const browserBuild = require.resolve('@asciidoctor/core/dist/browser/asciidoctor.js')

export default defineConfig({
  plugins: [
    {
      name: 'asciidoctor-classic-script',
      configureServer (server) {
        server.middlewares.use('/asciidoctor.js', (_req, res) => {
          res.setHeader('content-type', 'text/javascript')
          res.end(readFileSync(browserBuild))
        })
      },
    },
  ],
})

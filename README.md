# tiptap-asciidoc

AsciiDoc for [Tiptap](https://tiptap.dev) / ProseMirror with a **source-preserving round trip**:
open an `.adoc` file in a WYSIWYG editor, change a sentence, and only that sentence's lines change
in the file. Everything the editor does not understand stays exactly as written.

**Status:** spike (2026-11-28). Standalone on purpose, so it can be published separately or
donated (MIT, like Tiptap). It does not depend on Antora; [Antora Studio](../antora-studio) is the
first intended user.

## Idea

1. Asciidoctor (with `sourcemap`) yields the source line of every block. The file is cut into
   segments along that structure. Each segment keeps its exact source: block metadata lines
   (`[...]`, `[[id]]`, `.Title`), the block body, and the gap up to the next block, which holds
   blank lines, comments, attribute entries and preprocessor directives.
2. Segments in the supported subset become editable ProseMirror nodes: section titles, paragraphs,
   and single-level lists, with bold, italic, monospace and URL links inline. A block only becomes
   editable if regenerating it gives back its exact source, so an edit never rewrites markup
   elsewhere in the block.
3. Everything else is an **island** (`asciidocRaw`): kept verbatim, shown rendered, editable as
   source on double click. This covers the document header, tables, delimited blocks, complex
   lists, admonitions, and paragraphs with xrefs.
4. On save, an unchanged node emits its original source. A changed node regenerates only its
   body, wrapped to the block's original width, and keeps its metadata and gap.

```ts
import { parse, serialize, AsciidocSource, AsciidocRaw } from 'tiptap-asciidoc'
const doc = parse(Asciidoctor(), source)          // ProseMirror JSON
const editor = new Editor({ extensions: [StarterKit, AsciidocSource, AsciidocRaw.configure({ render })], content: doc })
const out = serialize(editor.getJSON())          // === source until the author edits
```

## Results

| Check | Result |
|---|---|
| Round trip without edits, 235 real arc42 `.adoc` files (antora-studio, atlassian-tools and two internal documentation projects) | **byte-identical, all files** |
| Editable blocks in those files | 3 534 of 5 905 (**60 %**), the rest are islands |
| Bold on two words in a paragraph (demo, real page) | only that paragraph's 2 lines change |
| Edit a list item / insert a paragraph | only the list / the new lines change |

Most common islands (from 2 371): other blocks (1 134; to be analysed), complex lists (632: nested,
continuations, numbered `1.`), tables (449), document headers and titles with markup (425),
paragraphs with xrefs or links in macro form (292).

## Findings

* Asciidoctor's typographic replacements (`'` becomes `’`) and attribute references broke the
  "regenerates to the same source" check. Inline text is now converted with only
  `specialcharacters`, `quotes` and `macros`. Apostrophes, `--` and `{attr}` stay plain text.
* Tiptap adds default attributes to marks (`target` and `rel` on links) and splits text nodes
  differently. The "unchanged" check therefore compares the AsciiDoc that a node would generate,
  not its JSON.
* Tiptap's trailing-node extension appends an empty paragraph. Empty paragraphs have no AsciiDoc
  form and are skipped.
* Asciidoctor.js 2.x (Opal) breaks when a bundler wraps it as a strict ES module (Vite). The demo
  loads its browser build as a classic script.
* Islands render Asciidoctor HTML. A host that shows untrusted documents must sanitise it.

## Next steps

1. Lists with nesting and continuations, numbered lists, admonition paragraphs, simple tables.
2. xrefs and other macros as atom inline nodes with their source (link text editable).
3. Keep the original line breaks of an edited paragraph where possible (minimal diff).
4. Package build and API docs, then publishing. The arc42 documentation is in
   [`architecture-docs/`](architecture-docs/) (`npm install && npm run build` there).

## Run

```bash
npm install
npm test          # round trip against real docs where present, plus edit cases
npm run demo      # Vite demo: Tiptap editor left, generated AsciiDoc right (changed lines marked)
```

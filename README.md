# tiptap-asciidoc

AsciiDoc for [Tiptap](https://tiptap.dev) / ProseMirror with a **source-preserving round trip**:
open an `.adoc` file in a WYSIWYG editor, change a sentence, and only that sentence's lines change
in the file. Everything the editor does not understand stays exactly as written.

**[Try the live demo](https://huber-and.github.io/tiptap-asciidoc/)**: edit a real arc42 chapter and
watch only the changed lines change in the generated AsciiDoc.

**Status:** early release (0.1, 2026-11-29). Standalone on purpose, so it can be published separately or
donated (MIT, like Tiptap). It does not depend on Antora; [Antora Studio](https://github.com/huber-and/antora-studio) is the
first intended user.

## Idea

1. Asciidoctor (with `sourcemap`) yields the source line of every block. The file is cut into
   segments along that structure. Each segment keeps its exact source: block metadata lines
   (`[...]`, `[[id]]`, `.Title`), the block body, and the gap up to the next block, which holds
   blank lines, comments, attribute entries and preprocessor directives.
2. Segments in the supported subset become editable ProseMirror nodes: section titles, paragraphs,
   lists (nested, numbered, wrapped items), admonition paragraphs (`NOTE:` …), description lists
   (`term:: text`) and simple tables, with bold, italic, monospace, URL links and cross-references
   (`xref:`, `<<…>>`, with or without text) inline. The written form of each mark (`*x*` or
   `**x**`) is kept. A changed table cell is replaced in place; layout and other cells stay. A block only becomes
   editable if regenerating it gives back its exact source, so an edit never rewrites markup
   elsewhere in the block.
3. Everything else is an **island** (`asciidocRaw`): kept verbatim, shown rendered, editable as
   source on double click. This covers the document header, tables, delimited blocks, complex
   lists, admonitions, and paragraphs with xrefs.
4. On save, an unchanged node emits its original source. A changed node regenerates only its
   body, wrapped to the block's original width, and keeps its metadata and gap.

```bash
npm install tiptap-asciidoc @asciidoctor/core@2 @tiptap/core @tiptap/pm @tiptap/starter-kit @tiptap/extension-table
```

```ts
import { parse, serialize, AsciidocExtensions } from 'tiptap-asciidoc'
const doc = parse(Asciidoctor(), source)          // ProseMirror JSON
const editor = new Editor({ extensions: [StarterKit, TableKit, ...AsciidocExtensions], content: doc })
const out = serialize(editor.getJSON())          // === source until the author edits
```

## Results

| Check | Result |
|---|---|
| Round trip without edits, 259 real arc42 `.adoc` files from five repositories | **byte-identical, all files** |
| Same files through Tiptap's real schema (StarterKit, TableKit + these extensions) | **byte-identical, all files** |
| Editable blocks in those files | 5 418 of 6 100 (**89 %**), the rest are islands |
| Change one table cell | only that cell's text changes, in its original line |
| Bold on two words in a paragraph (demo, real page) | only that paragraph's lines change |
| Edit a list item / an xref's text / insert a paragraph | only the list / that reference / the new lines change |

Coverage grew from 48 % (first spike) to 60 % (inline subs without typographic replacements), 62 %
(nested and numbered lists), 67 % (cross-references), 81 % (keeping `**x**` where `*x*` would
also be valid), 82 % (admonition paragraphs, description lists) and 89 % (simple tables). The
largest remaining islands are conditional blocks (`ifdef`), compound blocks, listings and document
headers.

## Findings

* Asciidoctor's typographic replacements (`'` becomes `’`) and attribute references broke the
  "regenerates to the same source" check. Inline text is now converted with only
  `specialcharacters`, `quotes` and `macros`.
* Authors often write unconstrained markup (`**never**`) where constrained would do. The form is
  kept as a mark attribute, so an edit elsewhere never rewrites it.
* Cross-references pass through Asciidoctor as placeholder links to keep target and form.
* Tiptap adds default attributes to marks and splits text nodes differently. The "unchanged" check
  compares the AsciiDoc that a node would generate, not its JSON. A schema test proves that every
  node, mark and attribute survives Tiptap's schema.
* Tiptap's trailing-node extension appends an empty paragraph. Empty paragraphs are skipped.
* Asciidoctor.js 2.x (Opal) breaks when a bundler wraps it as a strict ES module (Vite). The demo
  loads its browser build as a classic script.
* Islands render Asciidoctor HTML. A host that shows untrusted documents must sanitise it.

## Next steps

1. Keep the original line breaks of an edited paragraph where possible (minimal diff).
2. Compound blocks (example, sidebar, delimited admonitions) with editable content.
3. Package build and API docs, then publishing. The arc42 documentation is in
   [`architecture-docs/`](architecture-docs/) (`npm install && npm run build` there).

## Run

```bash
npm install
npm test          # round trip against real docs where present, plus edit cases
npm run demo      # Vite demo: Tiptap editor left, generated AsciiDoc right (changed lines marked)
npm run demo:build  # static demo in dist-demo/, deployed to GitHub Pages by .github/workflows/pages.yml
```

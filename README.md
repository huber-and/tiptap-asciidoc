# tiptap-asciidoc

AsciiDoc for [Tiptap](https://tiptap.dev) / ProseMirror with a **source-preserving round trip**:
open an `.adoc` file in a WYSIWYG editor, change a sentence, and only that sentence's lines change
in the file. Everything the editor does not understand stays exactly as written.

**[Try the live demo](https://huber-and.github.io/tiptap-asciidoc/)**: edit a real arc42 chapter and
watch only the changed lines change in the generated AsciiDoc.

**Status:** early release (0.3, 2026-12-22). Standalone on purpose, so it can be published separately or
donated (MIT, like Tiptap). It does not depend on Antora; [Antora Studio](https://github.com/huber-and/antora-studio) is the
first intended user.

## Idea

1. Asciidoctor (with `sourcemap`) yields the source line of every block. The file is cut into
   segments along that structure. Each segment keeps its exact source: block metadata lines
   (`[...]`, `[[id]]`, `.Title`), the block body, and the gap up to the next block, which holds
   blank lines, comments, attribute entries and preprocessor directives.
2. Segments in the supported subset become editable ProseMirror nodes: section titles, paragraphs,
   lists (nested, numbered, wrapped items, attached blocks after `+`), admonition paragraphs
   (`NOTE:` …), description lists (also nested, with attached blocks), tables and compound blocks
   (example `====`, sidebar `****`, quote `____`, open `--`, `[NOTE]` with `====`), whose content is
   cut into segments the same way, with bold, italic, monospace, URL links and cross-references
   (`xref:`, `<<…>>`, with or without text) inline. The written form of each mark (`*x*` or `**x**`)
   is kept. A changed table cell is replaced in place; layout, cell specifiers (`2+`, `^`, `a`) and
   other cells stay. A cell with block content is an island in its cell. A block only becomes
   editable if regenerating it gives back its exact source, so an edit never rewrites markup
   elsewhere in the block.
   Delimited code blocks (Tiptap's `codeBlock`), block images (`asciidocImage`), thematic breaks
   and page breaks are editable too: their metadata lines and all untouched attributes stay.
   The document title is edited like a heading (`asciidocHeader`), the attribute entries and
   conditions around it as source. An include (`asciidocInclude`) has fields for its target and
   options. A diagram (`[plantuml]`, `[mermaid]` …, `asciidocDiagram`) is edited as text, with a
   preview above it.
3. Everything else is an **island** (`asciidocRaw`): kept verbatim, shown rendered, editable as
   source on double click. Other markup inside a text (images, footnotes, anchors, passthroughs,
   roles) becomes an inline atom (`asciidocInline`) in the same way, and the text around it stays
   editable. Islands cover conditional blocks with content, passthroughs, callout lists and markup
   that Asciidoctor reads in another way than it is written.
4. On save, an unchanged node emits its original source. A changed node regenerates only its
   body and keeps its metadata and gap. An edited paragraph keeps its line breaks: only the lines
   with changed words change, and only a line that grows past the block's width is wrapped again.
   A list is written item by item: a changed item rewrites its own lines, the others stay.
   A compound block keeps its delimiters and metadata; only the edited child changes.

```bash
npm install tiptap-asciidoc @asciidoctor/core@2 @tiptap/core @tiptap/pm @tiptap/starter-kit @tiptap/extension-table
```

Any Tiptap 3 works; 3.35.3 or newer is recommended. Older versions throw an error or lose the
selected text when the author presses Enter in a code block inside a list item
([release notes](https://github.com/ueberdosis/tiptap/releases/tag/v3.35.3)).

```ts
import { parse, serialize, AsciidocExtensions } from 'tiptap-asciidoc'
const doc = parse(Asciidoctor(), source)          // ProseMirror JSON
const editor = new Editor({ extensions: [StarterKit, TableKit, ...AsciidocExtensions], content: doc })
const out = serialize(editor.getJSON())          // === source until the author edits
```

Image targets are paths of the AsciiDoc project. Map them to URLs the page can load with
`AsciidocImage.configure({ resolveSrc: (target) => … })` in place of the default `AsciidocImage`.
`AsciidocRaw` and `AsciidocInline` take `render: (source) => html` to show islands and atoms rendered;
without it they show their source. `AsciidocInclude` takes the same option to show the included text,
and `AsciidocDiagram` takes `render: (source) => html | Promise<html>` for the preview, for example
from a [Kroki](https://kroki.io) server. A result that throws keeps the last preview. See [demo/main.ts](demo/main.ts).

## Results

| Check | Result |
|---|---|
| Round trip without edits, 2 186 real `.adoc` files (arc42 chapters, manuals) | **byte-identical, all files** |
| Same files through Tiptap's real schema (StarterKit, TableKit + these extensions) | **byte-identical, all files** |
| Editable blocks in those files | 37 913 of 38 196 (**99 %**), the rest are islands |
| About 19 000 random single edits in those files | only the edited text changes, everything else stays |
| Change one table cell | only that cell's text changes, in its original line |
| Bold on two words in a paragraph (demo, real page) | only the lines with those words change |
| Edit a list item / an xref's text / insert a paragraph | only that item's lines / that reference / the new lines change |

Coverage grew from 48 % (first spike) to 60 % (inline subs without typographic replacements), 62 %
(nested and numbered lists), 67 % (cross-references), 81 % (keeping `**x**` where `*x*` would
also be valid), 82 % (admonition paragraphs, description lists) and 89 % (simple tables), measured on 259 arc42
files. On the larger set above, version 0.2 reached 82 %; inline atoms, code blocks, images, table
cell specifiers and attached blocks in lists brought it to 93 %, document headers, includes and
diagrams to 99 %. The rest are many small cases; 100 % is not the goal, because a condition can
start and end in the middle of a paragraph or table.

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
* After a nested list, `+` attaches to the last nested item, and with a blank line before it to the
  item of the outermost list. If an edit needs any other attachment, the nested list is written in
  an open block (`--`).
* The description (`dd`) holds paragraphs and other blocks, like a list item. Hosts style `dd > p`.
* Tiptap's trailing-node extension appends an empty paragraph. Empty paragraphs are skipped.
* Asciidoctor.js 2.x (Opal) breaks when a bundler wraps it as a strict ES module (Vite). The demo
  loads its browser build as a classic script.
* Islands render Asciidoctor HTML. A host that shows untrusted documents must sanitise it.

## Next steps

1. Several terms per description list entry, callout lists.
2. API docs.

## Run

```bash
npm install
npm test          # round trip against real docs where present, plus edit cases
npm run demo      # Vite demo: Tiptap editor left, generated AsciiDoc right (changed lines marked)
npm run demo:build  # static demo in dist-demo/, deployed to GitHub Pages by .github/workflows/pages.yml
```

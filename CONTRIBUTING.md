# Contributing

Thanks for looking. Issues, questions and pull requests are all welcome. The most useful report is
an AsciiDoc snippet that does not survive the round trip, or one that should be editable but
becomes an island.

## Building

Requirements: **Node.js 24** (the version CI uses) and npm.

```bash
npm ci
npm run demo     # editor on the left, generated AsciiDoc on the right
npm run build    # the published package, in dist/
```

| File | What it does |
| :--- | :--- |
| `src/model.ts` | cuts the source into segments, parses and serialises them; no editor needed |
| `src/inline.ts` | inline markup: strong, emphasis, monospace, links, cross-references |
| `src/table.ts` | simple tables, edited cell by cell |
| `src/extension.ts` | the Tiptap extensions |

## Tests

```bash
npm run typecheck
npm test
ROUNDTRIP_DIRS=/path/to/docs:/more/docs npm test   # also check your own .adoc files
```

CI sets `ROUNDTRIP_DIRS` to the architecture documentation of
[Antora Studio](https://github.com/huber-and/antora-studio). New behaviour gets a test in the same
pull request.

## The rule that decides everything

**An unchanged document serialises to exactly its source, byte for byte.** A block only becomes
editable if regenerating it gives back its source; everything else stays an island. When in doubt,
an island is the right answer: a block that cannot be edited is an inconvenience, a file changed
behind the author's back is a bug.

## Code style

* TypeScript without semicolons, two spaces, single quotes, matching the surrounding code.
* Comments explain *why*, not *what*.
* MIT licence header in every new source file; copy it from a neighbouring file.
* No new runtime dependencies without a discussion first. The package has peer dependencies only.
* It stays independent of Antora.

## Pull requests

* one topic per pull request, so it can be reviewed and reverted on its own,
* `npm run typecheck` and `npm test` green before you open it,
* commit messages in the imperative mood, first line under about 72 characters, and a body that
  explains the reasoning when the change is not obvious.

CI runs the same checks and CodeQL on every pull request.

By contributing you agree that your contribution is licensed under the MIT License. Please report
security issues privately, see [SECURITY.md](SECURITY.md).

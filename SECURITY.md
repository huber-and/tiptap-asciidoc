# Security Policy

## Supported Versions

Security fixes go into the next release. There are no backports to earlier versions: with a
single maintainer, a backport branch would be a promise that could not be kept reliably.

| Version | Supported |
| :--- | :--- |
| latest release on [npm](https://www.npmjs.com/package/tiptap-asciidoc) | ✅ |
| any earlier version | ❌ upgrade to the latest |

## Reporting a Vulnerability

Please report security issues **privately**, not as a public issue:

> **[Report a vulnerability](https://github.com/huber-and/tiptap-asciidoc/security/advisories/new)**

This uses GitHub's private vulnerability reporting. Only the maintainer sees the report, and it
can be turned into a published advisory once a fix is available.

What helps in a report: the affected version, the AsciiDoc source that triggers the issue, and what an attacker would gain. A proof of concept is welcome but
not required.

What to expect: an acknowledgement within 14 days at the latest, and an honest assessment of when
a fix can happen. This is a single-maintainer project without a paid support commitment. If
something is urgent for you, say so in the report.

Please do not disclose the issue publicly until a fixed version is released, or until we agree
that no fix is needed.

## Threat Model

This is a library that runs inside a host application, in the browser or in Node.js. It opens no
network connections and reads no files.

**Islands show HTML that the library does not sanitise.** Blocks outside the supported subset are
shown through the `render` function the host passes to the extension, and its result is assigned to
`innerHTML`. AsciiDoc allows raw HTML, so **a host that shows untrusted documents must sanitise
the output of `render`**, for example with [DOMPurify](https://github.com/cure53/DOMPurify), and
should add a Content Security Policy. Script execution through a host that does not do this is
expected behaviour, not a vulnerability in this library.

**Everything else must stay inert.** Content that runs a script by any other path, such as through
the editable blocks, marks or attributes, is a security issue.

**No silent changes.** Unchanged blocks serialise to exactly their source. A document that makes
the library alter or drop content the author did not touch is a bug. Please report it as a public
issue, unless it can be used to attack someone.

**Releases** are built and staged by GitHub Actions through npm trusted publishing, with
provenance. No npm token is stored in the repository.

### Out of scope

* Vulnerabilities in Tiptap, ProseMirror or Asciidoctor.js themselves. Please report those
  upstream.
* Outdated development dependencies. They are not part of the published package.

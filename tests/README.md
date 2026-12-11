# PDF editor regression checks

Run from the repository root with Node.js 18 or newer:

```sh
node --test tests/*.test.cjs
```

No dependency install is needed for the Node suite. It generates PDFs with the
bundled pdf-lib and checks actual output bytes, page order, rotations, duplicates,
selected-page exports, filename validation, draft commit failures and revision
isolation during asynchronous export. Downloads use explicit user-clickable links;
there are no native file or directory pickers. Generating a file keeps unsaved
history available because a download link cannot prove a completed disk write.

The native WASM tests verify text replacement and partial-run deletion using
PDF.js to read back the exported bytes. Studio source is rebuilt from the pinned
upstream commit, never patched in its minified bundle. Browser tests require
Playwright and Chromium; PDF_EDITOR_CHROMIUM can select an installed executable.

## Layout-preserving text changes (2026-10-15)

The 47 Node checks cover saving plus text-run boundaries, table-cell detection,
font styles, solid background colors, rule protection, overflow, explicit shrink,
page rotations 0/90/180/270 and text angles 0/45/90/180/270. Saved PDFs are reopened
with PDF.js to verify their actual writing direction and baseline coordinates.

Optional browser integration (requires Playwright and a Chromium installation):

```sh
PDF_EDITOR_CHROMIUM=/path/to/chromium node tests/text-editor-browser.cjs
```

This starts a temporary localhost server and generates a representative six-row
Vietnamese table. It checks no-op edits, Escape, overflow rejection, explicit
shrink, Unicode editing, undo/redo, browser download, rotated editing and export,
home navigation/search/filter, and browser errors. Temporary fixtures/screenshots/output PDFs are kept in the
printed OS temporary directory, not in the repository. The integration checks
passed in Chromium 133.0.6943.0. Poppler independently rendered an exported PDF;
pixel comparison found no changes outside the edited cell, including table rules.
Native operating-system file pickers and permissions remain manual checks.

Known limits: native text editing is not secure redaction; historical objects may remain in the PDF. Original fonts are reused only when
usable Unicode glyphs are available; otherwise the UI names the fallback (Tinos
or Noto Sans). Complex image backgrounds, vertical/Type 3/skewed text and detected
vector overlaps are conservatively blocked. Table detection supports closed,
axis-aligned vector cells; it does not reconstruct arbitrary table semantics.
The user's original PDF behind the supplied screenshot was not available; testing
used generated fixtures with comparable table structure.

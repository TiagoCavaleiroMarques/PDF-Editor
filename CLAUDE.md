# Redact PDF — Instructions for Claude

I'm Tiago. This is a small personal tool. You write and maintain all the code; I test it on my phone
and can't read or debug code. Same working style as my gym-tracker repo:
- Edit files directly and commit with plain-English messages.
- When done, tell me in a few short lines what changed, what to test, and any steps for me (numbered, click-by-click).
- Ask before building if a request is ambiguous.
- Check your work in a headless browser before committing.

## What the app does
A phone-first offline web app (PWA) on GitHub Pages. Its one job: **permanently remove information
from a PDF** so it can't be seen, selected or copied.
1. Open a PDF (never leaves the device).
2. In "Mark" mode, drag black boxes over what should go. Per page: "Black out page", "Remove page".
3. Save → a new `<name>-redacted.pdf`. Every page with a box is rendered to a JPEG (200 dpi) with the
   boxes burned in, so the original text/images/form data on that page are gone. Unmarked pages are
   copied unchanged. Original metadata (author, title…) is not carried over. Encrypted PDFs that
   pdf-lib can't copy → all pages are flattened.
4. The saved file is re-opened and checked: flattened pages must have no text and no annotations.

Never weaken step 3/4: a box that only *covers* content without removing it defeats the purpose.

## Files
- `index.html`, `css/styles.css`, `js/app.js` (all logic), `sw.js` (offline cache; bump VERSION every release), `manifest.json`, `icons/`
- `vendor/pdfjs/` pdf.js 6.5.438 (rendering + check), `vendor/pdf-lib.min.js` pdf-lib 1.17.1 (building the PDF). No CDN, no build step.

## Progress log
- v1.0.0: redaction tool as above. SW cache `redact-v1.0.0`.

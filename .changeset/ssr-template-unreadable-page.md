---
"create-ramonda": patch
---

The SSR template's server renders a baked page it cannot read, instead of answering 500. It checked the file and then read it, so a rebuild clearing `dist/static` under a running server, or a directory where the file goes, threw inside the handler. It reads once now and falls through to the next step, logging anything other than a missing file. The prerender script writes each page beside its place and renames it in, so a request during a rebuild never reads a half-written page.

---
"@ramonda/form": patch
---

A `Date` field no longer shows the server's day. A server does not know the reader's time zone, so a page
rendered in UTC showed a reader east of it the day before, and hydration reported `RMD007` and rewrote
it. `inputValue` and `dateTimeValue` now give `""` for a `Date` on the server and in the hydrating render,
and the day once the form is mounted in the browser — before it paints.

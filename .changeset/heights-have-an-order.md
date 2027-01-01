---
"@ramonda/css": minor
---

Heights are ordered by their number, as widths are. `@media (min-height: 20rem)` and `(min-height: 40rem)` setting one property used to turn round when a file holding only one of the two loaded later; now the taller wins wherever both hold. `max-height` goes the other way, and a container's `inline-size` and `block-size` count as its width and height.

**Breaking:** two conditions that can both hold and have no order between them are refused, `override-out-of-order`, where nothing was said before: two aspect ratios, two resolutions, one width in two units (`640px` and `40rem`), two bands that start at one width. The message gives the spelling to write where one is the answer, `(1/2 <= aspect-ratio < 1/1)`.

A mode with a height in it goes by the height, as one with a width goes by the width. So `(orientation: landscape) and (max-height: 500px)` now beats `prefers-contrast` and `forced-colors`, and `screen and (min-height: 40rem)` beats a width. Where a block was written for the old place, `override-out-of-order` says so.

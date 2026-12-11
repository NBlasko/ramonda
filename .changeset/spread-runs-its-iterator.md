---
"@ramonda/check": minor
---

The props-callback rules count a spread as running the iterator of what it spreads. `seed: [...o]`, where `o` is an object written in the callback with a generator under `[Symbol.iterator]`, was read as only handed over, so a clock read, a read of a field declared below or a read of a plain field inside it went unreported. Any spelling of the key counts, an alias included. A spread of an array still runs nothing: its iterator is the library's. What the value is written as decides first, past any cast: an array literal, or a local holding one, is an array whatever its annotation, and an object literal is not, whatever it is cast to. Only where neither shows does its type answer.

Known boundary: an iterable written outside the callback, at module level, is not followed into its iterator.

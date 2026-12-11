---
"@ramonda/check": minor
---

The props-callback rules count a spread as running the iterator of what it spreads. `seed: [...o]`, where `o` is an object written in the callback with a generator under `[Symbol.iterator]`, was read as only handed over, so a clock read, a read of a field declared below or a read of a plain field inside it went unreported. Any spelling of the key counts, an alias included. A spread of an array still runs nothing: its iterator is the library's. Only what is PROVABLY an array counts, by what it is written as: an array literal, past any cast, `Object.freeze` or branch whose every arm is one, or a `const` whose initializers lead to one, whatever its annotation says. Anything else may carry an iterator the app wrote, and its spread runs; the type is never asked, because a cast changes it.

Known boundary: an iterable written outside the callback, at module level, is not followed into its iterator.

---
"@ramonda/form": minor
"@ramonda/check": minor
---

A `Date` field works in `<input type="datetime-local">`: `field.dateTimeValue` shows it as
`yyyy-mm-ddThh:mm` in the reader's time zone, and a pick is held as a `Date`, emptied as nothing. That is
the control bguard's `date()` gets from `htmlConstraints`, where the field showed nothing and stored the
control's text. `ramonda-check` knows the new `FormDayTime`: a day and a time belongs in
`type="datetime-local"`, and a day there is told to use `dateTimeValue`.

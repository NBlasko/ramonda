---
"@ramonda/core": minor
---

A hook's prop that takes one of a few values is written as that value, with no `as const`: `this.use(Listener, () => ({ on: "document", type: "keydown", run }))`, or `defaultValues: { size: "s" }` for a form whose schema has `size: "s" | "m"`. TypeScript used to read `"document"` as any string and refuse it. Where the same props also held a function with a parameter, such as `run: (event) => …`, the refusal crashed `tsc` instead ("No error for 3 or fewer overload signatures").

`as const` still compiles. A prop that is a tuple is still read as an array.

**Breaking:** one thing can stop compiling: a hook that takes its own type from its props, given a literal through a callback **with a parameter**, or beside a method that says `this`. `this.use(Stored, (self) => ({ key: self.props.id, initial: "light" }))` is now a `Stored<"light">`, and setting it to `"dark"` is refused. Write the type, `this.use(Stored<string>, (self) => …)`, or, for the parameter, leave it out: `() => ({ key: this.props.id, initial: "light" })` is a `Stored<string>`, as before.

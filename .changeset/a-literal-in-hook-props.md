---
"@ramonda/core": patch
---

A hook's prop that takes one of a few values is written as that value, with no `as const`: `this.use(Listener, () => ({ on: "document", type: "keydown", run }))`, or `defaultValues: { size: "s" }` for a form whose schema has `size: "s" | "m"`. TypeScript used to read `"document"` as any string and refuse it. Where the same props also held a function with a parameter, such as `run: (event) => …`, the refusal crashed `tsc` instead ("No error for 3 or fewer overload signatures").

`as const` still compiles. A prop that is a tuple is still read as an array, and a literal beside a type that the hook takes from its props, `this.use(Hook, …)` with the type argument left out, is still read wide.

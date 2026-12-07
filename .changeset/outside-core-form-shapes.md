---
"@ramonda/check": patch
---

`form-field-without-what-the-form-needs` reads four more ways a field reaches a form: a `Form` imported through a namespace (`this.use(rf.Form, …)`), a field kept in a `const` and placed in the form, a field a helper method returns and the form calls (`{this.renderField()}`), and children handed through any number of wrappers before one places them in its form.

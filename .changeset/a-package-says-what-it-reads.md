---
"@ramonda/check": minor
---

A package's graph now says what each component's first render surely reads from the browser, what it builds and whether it shows its children. An app that renders on a server is told where it shows an installed component that reads `window.innerWidth`, `localStorage` or the like, by the new rule `installed-component-reads-the-browser`. An app only a browser runs is told nothing, and so is the package itself. Between the tags of an installed wrapper that shows its children, the first-render rules now look too. A package whose graph is older gets a note in such an app until it is built again. `--certify` lists the components a server cannot render as a browser does.

A class exported in a list, `export { Chart }`, or by `export default Chart` now counts as exported in the graph, and an installed component imported as a default is found in it.

---
"@ramonda/check": patch
---

A core export named through a namespace of an app's own module — `import * as ui from "./ui"` with `ui` handing core on, then `@ui.state` — is core's. It was read as somebody else's, so every class rule went quiet on that component, as an alias once made them. The name on the right is answered by what it resolves to, as a plain import of it is, so a local holding the namespace (`const kit = ui`) is read too, and an app's own `state` through a namespace is still the app's.

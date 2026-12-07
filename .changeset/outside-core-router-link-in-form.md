---
"@ramonda/check": patch
---

`form-field-without-what-the-form-needs` no longer reports the router's `Link` or `HashLevel` inside a form as a component whose render cannot be read: both render no field of their own. They are known by the name `@ramonda/router` exports, through an alias, a re-export or a namespace; an app's own component called `Link` is still reported, and so are `RouteOutlet` and `Router`, which render pages.

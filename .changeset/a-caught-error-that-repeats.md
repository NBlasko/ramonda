---
"@ramonda/core": patch
---

A `@catchError` whose answer has the same component throw again is told ten times in one update, and then the error goes to the next handler above it, or is thrown. `render() { return <Chart failed={this.failed} />; }`, where the handler writes `failed` and `Chart` throws whatever it is given, rendered 100,000 times in a production build before it was stopped with an error about an update loop, and an `ErrorBoundary` above it was never told. Now that boundary shows its fallback. A component that throws as it is made is told of forty times, since each may be another one and the handler may be trying the next. A development build reports the handler that was passed over (RMD009).

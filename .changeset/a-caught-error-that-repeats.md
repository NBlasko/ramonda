---
"@ramonda/core": patch
---

A `@catchError` whose answers never end what throws is asked a thousand times in one update, and then the error goes to the next handler above it, or is thrown. `render() { return <Chart failed={this.failed} />; }`, where the handler writes `failed` and `Chart` throws whatever it is given, rendered 100,000 times in a production build before it was stopped with an error about an update loop, and an `ErrorBoundary` above it was never told. Now that boundary shows its fallback. Only an answer that has something render again is counted, so a handler that logs is always told. A handler that goes through many, taking out one broken card after another, now gets to a thousand in a development build too, where it was stopped at fifty rebuilds. In a production build that used to go on past a thousand, and now the error after that goes to the next handler. A development build reports the handler that was passed over (RMD009).

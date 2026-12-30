---
"@ramonda/query": patch
---

In development a fetcher gets a key that can be copied, as it does in production. Sending `key` to a worker or putting it in IndexedDB failed with a `DataCloneError`. The key is frozen there, so a fetcher that changes it in place gets a `TypeError` instead of changing the component's state.

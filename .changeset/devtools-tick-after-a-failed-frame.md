---
"@ramonda/core": patch
---

The devtools panel keeps refreshing after a frame could not be scheduled. When `requestAnimationFrame` threw while an
update asked the panel to refresh, the request stayed marked as pending for the life of the page, and every later
update was dropped as "already scheduled". The mark is lowered when scheduling fails.

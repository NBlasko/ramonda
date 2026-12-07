---
"@ramonda/check": patch
---

`control-with-no-label` no longer reports an `<output>`. Its role is `status`, a live region read out as it changes, and WAI-ARIA 1.2 requires no name of it — unlike `meter` and `progressbar`, which it marks "Accessible Name Required: True" and which are still reported.

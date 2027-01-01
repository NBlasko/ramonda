---
"create-ramonda": minor
---

**Breaking:** `create-ramonda` needs Node 24.15 or newer, and refuses 24.0–24.14 and 25 with a message, as it refuses older majors. jsdom, which the testing add-on installs, declares `^24.15.0 || >=26.0.0`; on those the project installed with a warning and ran its tests on a jsdom that does not support them.

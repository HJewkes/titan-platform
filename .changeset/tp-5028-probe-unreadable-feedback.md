---
"@titan-design/factory": patch
---

`titan-factory planner probe owner-contact` now prints a line naming a console round whose `feedback.json` cannot be read, and why: a symlink, an oversized file, a non-regular file or a failed open (TP-5028). Before, the round was dropped without a word.

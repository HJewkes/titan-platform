---
"@titan-design/active-work": patch
---

`active-work discover` now serves a non-owner caller only hits tied to initiatives it may read. A hit that names an owner-only initiative, or no initiative at all, is withheld, and a warning counts the withheld hits. Run `active-work discover` from your own terminal to find untracked work; the setup messages, skill and README say so.

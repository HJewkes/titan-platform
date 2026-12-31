---
"@titan-design/active-work": minor
---

Cap `note list` and `source list` with `--all-initiatives` at 100 rows by default, and add `--cursor` to `source list`. Both report `total`, `truncated` and `next_cursor`; a list of one initiative stays whole. `source list --all-initiatives` now returns newest first, and cuts long drift rows to 500 characters.

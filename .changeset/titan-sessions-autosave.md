---
"@titan-design/titan": minor
---

`titan sessions autosave` saves the open iTerm2 layout once if it changed. It keeps the newest 10 autosaves and the last one from before iTerm2 restarted, and writes nothing when no pane holds a Claude session or when iTerm2 or the agent roster cannot be asked. `save` now refuses names that start with `autosave-`.

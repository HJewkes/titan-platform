---
"@titan-design/agent-surface": minor
---

`openItermLayout(layout, plans, launcher)` opens a saved layout in new iTerm2 windows, with its tabs and splits, and runs the launcher in each pane. It returns old-to-new session UUID pairs, reports a pane that failed or may have opened and still opens the rest, puts focus back, and closes nothing. `AppleScriptRunner` takes an optional second parameter, the arguments for the script's `on run argv`.

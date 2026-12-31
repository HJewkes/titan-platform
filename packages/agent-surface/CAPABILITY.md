# agent-surface: use this when

<!-- One to three sentences for a reader deciding whether to reuse this or build something new. Feeds CAPABILITIES.md. -->

A host must present a long-lived agent somewhere: detached and headless, or in an iTerm2 pane, tab or window it can later close and confirm closed. The host injects its launcher argv; `titan-agent-launch <plan.json>` is the launcher that execs a written plan with no shell, stamps its own pid, and keeps a stderr tail. For a bounded `claude -p` run that returns a result, use `runAgent` from `@titan-design/agent` with `harness: "claude-print"` instead. To list the iTerm2 sessions already open, or jump to one by UUID, use `readItermLayout` and `focusItermSession`; to find which one the user is looking at, use `readFocusedItermSession`; to open a saved arrangement of windows, tabs and splits, use `openItermLayout`.

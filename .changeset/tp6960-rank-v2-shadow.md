---
"@titan-design/factory": minor
---

Add rank v2 to the shadow dispatcher (TP-6960). A rule file with a `rank` block orders each lane by direction tier (selected bet, recent owner-intent quote, owner tag or owner-filed, proposed bet, none), then by value over cost, and each would-dispatch row carries `why` with every component. Without the block the owner's bet order stands and rows are unchanged. `dispatch eligible --explain [id]` prints the same components at the starting weights, for every task or the one named. The selection rules also gain a `backlog` basis, which needs no bet, fold or owner_steps list; no rule file can select it yet. The dispatcher still only runs in shadow.

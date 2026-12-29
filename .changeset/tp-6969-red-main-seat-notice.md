---
"@titan-design/factory": minor
---

A red or frozen main opens no `main-red`, `main-red-again` or `main-frozen` owner gate. Shepherd files one priority-1 fix task per red sha and tells the repo's seat how to end the freeze (`sh-main-notice`). On a second red in one episode it also clears the mark of a fix PR that is no longer open (`sh-clear-fix-mark`), so the seat can mark the next one. The freeze itself still ends only on a green main, Shepherd's own green rerun or `shepherd thaw`. Runs already recorded on one of these gates replay it. `GATE_DEMOTIONS.mainRed` is gone.

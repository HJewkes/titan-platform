---
"@titan-design/factory": minor
---

Add the backlog basis, repo and catch-all lanes, and honest unreadable counts to the shadow dispatcher (TP-6961). A rule file with `bets.source: "backlog"` judges each lane's open tasks with no bet required; selected bets still order them. A lane may name a `repo` (tasks tagged `repo:<repo>`, alone or with its `tag`), and one `catchAll` lane per initiative takes the tasks no other lane claims. The shadow policy refuses tasks tagged `parked`, `blocked` or `superseded-at:*`, and sends `needs-decision` and `owner-ask` tasks to the owner round as `owner-decision`. `shadow-compare` counts a sheet-unreadable wake as unreadable. The rule file still accepts only `mode: "shadow"`.

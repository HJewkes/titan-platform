---
"@titan-design/pm": patch
"@titan-design/active-work": patch
---

`withPlanLock` and `loadPlanRecords` in `@titan-design/pm/node` now throw a `not-found` `PlanStoreError` for an initiative that is not a slug, before they touch the filesystem. Such a name, for example `..`, could read or create files outside the active root. The active-work `plan` verbs answer it with a not-found error, and a listing across initiatives skips a directory whose name is not a slug.

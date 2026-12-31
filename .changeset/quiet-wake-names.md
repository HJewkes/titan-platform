---
"@titan-design/session-analytics": minor
---

Wake-episode exports now carry a `Wake` prefix: `wakeNames`, `WakeNames`, `WakeRequestRow` and `DEFAULT_WAKE_ROLES`. `episodeNames`, `EpisodeNames`, `EpisodeRequestRow` and `DEFAULT_EPISODE_ROLES` remain as deprecated aliases.

`MergeOutcome` is now a discriminated union on `status`: a `merged` or `open` outcome always has a `verdict` and `minutes`. Code that builds a `MergeOutcome` by hand must satisfy those pairings.

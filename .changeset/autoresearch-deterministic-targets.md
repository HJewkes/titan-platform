---
"@titan-design/autoresearch": minor
---

The keep rule handles a deterministic target (σ = 0). `metric.noise.minEffect` is a floor the band never drops below, before or after σ locks. `metric.confirmInBand: false` rejects an in-band gain instead of running confirms that such a target always passes. The planner digest scales effects by the band when σ is 0. A target that sets neither field is judged as before.

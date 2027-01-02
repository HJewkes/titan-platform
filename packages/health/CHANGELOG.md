# @titan-design/health

## 0.2.2

### Patch Changes

- Updated dependencies [beff4cb]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
  - @titan-design/store-sqlite@0.6.0

## 0.2.1

### Patch Changes

- c525f57: The store and metrics validator now narrow database rows, stats and the schema id with zod and equality checks instead of type assertions. A schema id that names an inherited object key, such as `toString`, now returns the usual schema-id error instead of throwing.
- 9b42150: Use the shared `isRecord`, `isObjectLike` and `errorCode` from `@titan-design/rpc-protocol/narrow` in place of local copies. Behaviour is unchanged.
- Updated dependencies [c58d555]
- Updated dependencies [6c3c967]
- Updated dependencies [5edd38d]
- Updated dependencies [c1f9297]
  - @titan-design/store-sqlite@0.5.0
  - @titan-design/rpc-protocol@0.4.0

## 0.2.0

### Minor Changes

- 700f490: Add `probeHttp(target, deps)`: one GET of a health route returned as a sample, with a timeout over headers and body, latency on an injected clock, the HTTP code (redirects are not followed), a loose health/v1 read, `observe` dot paths, and a pid/port identity check so a stranger answering on the port reads as `fail`. A down target is a `fail` sample, never a throw; an error inside the probe is `unknown`. A target URL that carries credentials is refused before any request, with text that echoes no part of it.

## 0.1.0

### Minor Changes

- d8ed566: Add `@titan-design/health` with the health/v1 contract after draft-inadarei-api-health-check, with `checks` keyed `component:measurement` and holding arrays as the draft does: `healthReportSchema` (strict write, product keys kept), `parseHealthReport` (loose read: legacy `ok`, the draft's aliases and unknown fields; a mistyped known field at any depth is dropped and named by path in `ignored`; typed `HealthReportReading`; never better than the worst check), `worstStatus`, and the strict `healthSampleSchema` for one stored probe result. zod is a peer dependency.
- d8ed566: Add the `./metrics` subpath: zod schemas for `titan.metrics/v1` registry entries and `titan.measurement-audit/v1` reports, plus `validateEntry(input, "write" | "read")`. Write mode refuses unknown keys; read mode keeps them.
- 060a8a2: Add the append-only sample store and uptime to `@titan-design/health`. `openHealthStore` opens a store-sqlite `health_sample` table, `appendSamples` validates every row and writes a whole tick in one transaction (rows with a `dedupKey` are written once), and `readSamples` and `storeStats` read it back. Nothing deletes, updates or prunes a sample: no export does, and triggers refuse it. `uptime` and the pure `foldUptime` report up, down, unknown and missing epoch-aligned slots separately, with both shares and the gaps; a missing slot is never up.

### Patch Changes

- Updated dependencies [1f7de27]
  - @titan-design/store-sqlite@0.4.0

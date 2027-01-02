# evals

**Product.** Private, never published. Depends on `zod`, `commander` and its sibling `@titan-design/*` packages.

```sh
pnpm --filter @titan-design/evals build
node products/evals/dist/bin.js validate products/evals/fixtures/summarize-note/*.json
```

## The problem it solves

Agent workflows were compared by impression: a new prompt, model or skill "seemed better",
and nothing recorded which exact configuration produced which result. This product is the
eval registry for units of work. Slice E1 (TP-687) adds the vocabulary and the identity
rule everything later depends on.

- **Specs.** zod schemas for a unit (`titan.unit/v1`), a variant (`titan.variant/v1`), a
  case (`titan.case/v1`), a suite with its checks (`titan.suite/v1`) and a scorecard
  (`titan.scorecard/v1`). Strict on write: unknown keys and anything but an exact model id (`MODEL_ID_PATTERN`) are refused.
  Loose on read: unknown keys are kept. The same two modes as `agent-protocol`'s `/trace`.
- **Content hashes.** Canonical JSON (sorted keys, no whitespace), SHA-256. Each hash covers
  every field except the ones listed in `HASH_EXCLUDED_FIELDS`, so a field added later joins
  the identity by default. Locations never count: a prompt's path, a fixture's path, a
  skill's source and the topology module path are dropped, and the prompt content is
  hashed instead. A scorecard key leaves the environment fingerprint out, so a different
  host warns rather than splits.

| Spec | Left out of the hash |
|---|---|
| unit | `title`, `description`, `acceptance`, `visibility` |
| case | `id`, `unit`, `tags`, `humanMinutes`, `solvable`, `visibility`, `provenance.source`, `provenance.ref` |
| variant | `id`, `notes`, `parents` |
| suite | `id`, `version`; the case list is sorted |
| scorecard key | `env` |

A reference from one spec to another is a content hash wherever identity depends on it. A
suite lists cases by hash, so a case's `split` is part of its hash. A `unit` step names its
child as `{ id, version }` and its child variant by content hash, or as `"champion"`, which
resolves when a trial starts; the trial, not the variant hash, records the resolved child.

`startTrial` resolves every `"champion"` once, when the trial starts, and writes a
`titan.trial/v1` record. Its `variant` is always a content hash: a trial run with variant
`"champion"` records the hash of the variant holding the slot at that moment. A `unit` step
whose child is `"champion"` is recorded in `champions`, keyed by step path (`delegate`, or
`delegate/inner` for a champion's own champion step). `scorecardKeysFor` carries `champions`
into the scorecard key, so two different champions never share a key. A trial with no
champion steps omits `champions`, and its key hash is the same as before the field existed.
Old trial records and scorecards without `champions` still load and keep their old key.

## Trials

`createTrialHost` runs one variant on one case in a workflow runtime over the trial's own
SQLite file. Its routes come from the variant's steps: a `code` step runs the topology's
in-process implementation, `agent` and `llm` steps go through an injected launch port, and
`gate` and `unit` steps are refused by name. The record holds every attempt, a call per
`tool_use` block, and cost from the launch's usage. A session that ran a model other than
the step's fails the trial; `rate_limited`, `auth_misconfigured` and `runtime_error`, and a
run parked for recovery after a crash, mark it `infra`.

`runTrials` runs every variant on every case `trials` times, one trial at a time.

- **Identity.** `trialId(variantHash, caseHash, index, runId)` is a SHA-256 of the four, so
  the same run directory and run id always name the same trials.
- **Directory.** `runDir/<trialId>/` holds `trial.sqlite3`, `identity.json`, a `workspace/`
  the agent works in, a `config/` passed as `CLAUDE_CONFIG_DIR`, and `record.json`, written
  by temp file and rename when the trial settles.
- **Resume.** Run it again with the same `runDir` and `runId`. A trial with `record.json`
  is read back, not run. A trial with only a trial file is hydrated: finished steps replay
  from the file and the active one follows its `onRestart`. Any other trial starts. Abort
  `signal` to stop a run the way a crash would.
- **Infra.** An `infra` trial is recorded in `infra.json`, its sandbox is cleared, and it
  runs once more. The second result is the record, infra or not.

`agentRoute(sandbox)` is the default launch port: it calls `runAgent` with `cwd` set to the
trial workspace and `CLAUDE_CONFIG_DIR` set to the trial config dir. Pass `launch` to swap
the launcher; the sealed launch replaces the default in TP-2299. No CLI verb runs trials yet.

```ts
import { agentRoute, runTrials } from "@titan-design/evals";

const records = await runTrials({
  runDir: "runs/2026-10-12",
  runId: "2026-10-12",
  unit,
  variants: [{ variant, topology }],
  cases,
  trials: 3,
  launchFor: (dirs) => agentRoute(dirs),
});
```

## Checks

`evaluateChecks(checks, record, context)` scores one record against a suite's checks, and
`trialPassed(results)` says whether every `required` check passed. The record is a
`CheckRecord`: a `TrialRunRecord` fits as it is, and so does one built from a transcript.

- **Status.** A `CheckResult` is `pass`, `fail` or `error`. A check that throws, is not
  implemented or needs a value the record does not hold is an `error`, never a pass. An
  errored `required` check fails the trial.
- **Implemented.** `metric` checks with `min` and `max`, and `output.regex`, `output.schema`,
  `label.equals`, `trace.tool_called`, `trace.tool_absent`, `trace.file_read`,
  `citation.verified` and `command`. Every other type, every judge check and every `command`
  with `judge: true` is an `error` for now.
- **Closing line.** `output.regex` with `{ closingLine: "Head", equals: "input.head" }` compares
  the last visible `Head:` line with the case's value. Text inside a fence does not count.
- **`trace.file_read`** counts the distinct files of `context.fileSets[anyOf]` that a `Read` call
  opened under one of the set's `roots`. The record keeps a call's `file_path` and no other
  argument, so when too few reads match and the trial also used Bash, the check is an `error`.
- **`command` verdicts.** By default exit code 0 passes. With `verdict`, the check reads
  `pass` from the JSON the command prints, at a path such as `checks[name=l0]`, whatever the exit
  code. Checks that read one command's JSON share one run of it. A `gate` param must match the
  reported `gate`. `in` passes the case's named artifacts as `--in name=value`, `{runId}` is filled
  from `context.values`, and `context.bins` maps the program name to an absolute path.
- **Time limit for `command`.** Each `command` has its own limit: 300,000 ms (5 minutes) by
  default, or the check's `timeoutMs` param. At the limit the command and its child processes get
  SIGTERM, then SIGKILL 2 seconds later, and the check is an `error`. No other check type has a
  time limit.
- **`command` is not a sandbox: it must not run agent-written code.** It runs an argv with no
  shell, in the trial workspace, with only `PATH`, `HOME` and `USER` set. `HOME` is the operator's
  real home, and nothing limits the file system or the network, so the command can read and change
  what the operator can. Name only trusted programs, and never a script, test or build from the
  workspace that an agent could have written. Sandboxing `command` is future work.

## Scorecards

`aggregateScorecard(trials, checks, keys, { snapshot, confidence })` turns one variant's
trials into a `titan.scorecard/v1`. Each trial is its case hash, its record and its results.

| Field | What it holds |
|---|---|
| `n` | cases and trials run; `errored` trials had a check that errored, `infraErrored` trials never tested the variant |
| `success` | share of scored trials that passed, with a Wilson interval |
| `passAllK` | share of cases where every trial passed, with a Wilson interval; a case with an infra trial is left out |
| `checks.metric`, `checks.deterministic` | passed, failed and errored trials per check |
| `criteria` | judge criteria; empty until the judge runner lands |
| `metrics` | median and p90 over the `n` trials that recorded the metric |
| `costPerSuccess` | cost of the scored trials over the passes; null when nothing passed or a cost was not recorded |
| `perCase` | one row per case, kept so two scorecards can be paired |

- **No total.** Metric checks, deterministic checks and judge criteria keep separate rows, and
  nothing adds them into an overall number.
- **Intervals.** Every interval carries its `confidence` (0.95 unless set) and its `n`. With
  `n` 0 the rate is unknown and the interval is 0 to 1.
- **Infra trials** are counted in `n` and `perCase`, and left out of every rate, metric and cost.

`pairedDelta(challenger, champion, metric)` pairs the two `perCase` lists by case hash and
bootstraps the mean of challenger minus champion. On `success` a challenger win reads above 0;
on `cost_usd` a cheaper challenger reads below 0. It refuses scorecards whose suite or judge
hashes differ. Its `n` is the number of cases paired.

```ts
import { aggregateScorecard, evaluateChecks, pairedDelta } from "@titan-design/evals";

const trials = records.map((record) => ({
  case: record.identity.case,
  record,
  results: evaluateChecks(suite.checks, record, contextFor(record)),
}));
const scorecard = aggregateScorecard(trials, suite.checks, keys, { snapshot: { builtAt, split: "dev" } });
const { delta, lower, upper } = pairedDelta(scorecard, championScorecard, "success");
```

## Review outcome corpus

`titan-evals corpus --db <factory.sqlite3> --repos-root <dir>` writes one JSONL row per
`(repo, pr, head)` that Shepherd recorded a review verdict for, and prints the row count and
label histogram to stderr. `buildCorpus` is the same thing as a function, for the replay
runner. It opens the database through a `mode=ro` URI and never writes. Git is read with
`log`, `diff`, `merge-base` and `cat-file` only; nothing fetches.

A row carries the verdict, reviewer, findings and cited paths, `Closer`, the class and
touches `classifyPr` gives the head's diff, the reviewer session's list-price cost,
dispatch-to-verdict latency, and five raw labels: `revert`, `main-red`, `later-fix`,
`owner-override` and `fixer-changed-cited-paths`. From those comes one `label`:

| Label | Rule |
|---|---|
| `pending` | the verdict is under 14 days old, or the owner overrode it with no recorded reason |
| `escaped` | MERGE, and the merge was reverted, read red on main, or had a fix over its lines within 14 days, or the owner abandoned it |
| `clean` | MERGE, merged, and none of those |
| `caught` | FIX_FIRST, and the next head changed a path the review cited |
| `false-block` | FIX_FIRST, and the next head changed no cited path, or the owner merged over it |
| `unresolved` | old enough, but the evidence cannot decide: the PR never merged, the head is missing from the clone, or there is no next head or cited path |

## Review workflow replay

`replayCase(case, variant, worldFor)` runs one `titan.case/v1` case through
`@titan-design/review-workflow`'s `reviewRunner` over a fresh in-memory run store, under one
variant: the `ReviewHeadPolicy` (panel table, roles, retry policy, timing) a hill-climb changes.
`replaySuite` runs every case under every variant. Each result carries the case's content hash,
the variant's policy hash, the outcome, the reviewer agents spawned, and three scores:

- `hit`: the outcome is FIX_FIRST and a finding cites the case's `path` at lines that exist at
  the head. A FIX_FIRST that cites another path, or a line past the file's end, is no hit.
- `falseCatch`: a hit on a case expected to pass.
- `matched`: the expected outcome kind, fixer fingerprint and session count all held.

Two case sets ship, all synthetic text and public PR facts:

| Set | Cases |
|---|---|
| `SEED_CASES` | three heads to block (tp#747 at `1d9e6287`, tp#754 at `a60be999`, tp#755 at `ea0bf5f4`) and tp#755's fixed heads `84dc2b72` and `00ec6c05` |
| `FAILURE_FIXTURES` | tp#1986's adversary lowered to an uninstalled profile, tp#2145's mutants-proved vacuous proof, an unproved workflow-only CI proof, tp#2138's carried test-support spec error, and synthetic malformed, timeout and usage-limit members |

In CI the suite runs with the deterministic fake ports in `src/review-workflow/test-fixture.ts`:
one broker and one clock, each member's scripted reply, no model, network or disk.

**Live run.** A live replay passes `worldFor` real ports instead: the factory's PR facts, line
source and agent-chat dispatch and reader, with each case's `target` pointing at a clone that
holds its head. It spawns real reviewers, so it costs a review per member per case. Run it by
hand on a candidate variant and the incumbent, from a scratch directory outside every repo,
then compare the two result lists.

**Scorecard and accept rule.** `reviewScorecard(variant, cases, results)` scores one variant
on catch rate (with a Wilson interval), false blocks, sessions per head, verdicts reached, and
no-verdict heads by outcome kind. Only the kinds a replay produced are listed. A replay spends
nothing and takes no wall time, so sessions stand for cost and no latency is reported.
`compare(candidate, incumbent)` picks the track from the plan policy hash:

| Track | When | Accept |
|---|---|---|
| reliability | only retry or timing rows changed | no new loop (a no-verdict head with more sessions than the incumbent's), no fewer verdicts reached, sessions per head not higher |
| verdict | the plan changed | catch not lower and fewer sessions, or catch higher, with the delta reported; then 10 live heads in shadow |

Seed cases are a floor on both tracks: a missed blocking seed or a falsely blocked passing seed
rejects the candidate.

## Model-routing bench

- `titan-evals bench run --track r|i|p --cases <dir> --out <run dir>` runs one headless `claude -p` job per
  (case, arm), one block at a time. A block is one case under every arm, in a seeded shuffled order. At most 6 jobs
  run at once (`--max-inflight`).
  - Each job starts from `env -i`. Its PATH is an allowlist of tools, and its own HOME replaces the operator's.
  - Each job runs under a dead-end proxy, `--safe-mode`, and the run's own `bench-settings.json` deny list.
  - Rows go to `jobs.jsonl` (`titan.bench-job/v1`) and `scores.jsonl`. A restart skips finished keys and re-runs an
    `infra` job once.
  - Dispatch pauses under machine pressure. It stops, writing `STOPPED`, at seven-day account use ≥ 92 %.
  - Track plugins implement `prepare`, `score` and `cleanup`.
- `titan-evals bench cases --track r --source <cases-v1 dir> --corpus <corpus.jsonl> --out <dir> --repo-root name=path`
  samples real-defect, planted and clean review cases into a stratified `queue.jsonl`. Then
  `bench run --track r --cases <dir>` reviews each case's bundle with the live reviewer brief and scores its verdict
  block and citations.
- `titan-evals bench rescore --track r --run <run dir> --cases <dir> --repo-root name=path` re-scores a run's saved
  final messages at three catch levels (`caughtVerdict`, `caughtPath`, strict `caught`) and rewrites `scores.jsonl`,
  with no model calls.
- `titan-evals bench judge review-fa-controls --cases <dir> --repo-root name=path --out <controls.json>` writes the false-alarm
  controls; `bench judge review-fa --run <run dir> --cases <dir> --repo-root name=path --controls <controls.json>` then judges each false alarm.

## When to reach for it

You need a stable identity for "this workflow configuration on this suite", or you want to
check that a committed spec still matches the prompt files it names. Retrieval quality has
its own harness, [`retrieval-eval`](/reference/retrieval-eval).

## Example

The product is private, so the import resolves only inside this monorepo's workspace.

```ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseSpec, pinVariantPrompts, variantHash } from "@titan-design/evals";

// Prompt paths are relative to the unit directory, the one holding unit.json.
const unitRoot = "fixtures/summarize-note";
const variant = parseSpec(JSON.parse(await readFile(join(unitRoot, "variants/single-pass.json"), "utf8")));
if (variant.schema === "titan.variant/v1") {
  const pinned = await pinVariantPrompts(variant, (path) => readFile(join(unitRoot, path)));
  console.log(variantHash(pinned));
}
```

## What it deliberately does not do

No judge runner yet, and no CLI verb scores or compares trials; those are slices E6 and E7. A
resumed trial records only the attempts made after the restart: steps that finished before
the crash replay from the trial file without a dispatch, so their attempts and cost are not
in the record. Skill trees and topology modules are hashed by their stored digests, not re-read.

## Gotchas

- `variantHash` trusts the stored prompt digests. Call `pinVariantPrompts` first, or use
  `titan-evals validate`, which exits 1 when a stored digest is stale.
- Prompt paths are relative to the unit directory, the nearest ancestor holding `unit.json`.
  Absolute paths, `~`, `..` and backslashes are refused, so a spec never names a machine path.
- Hash a parsed spec, not raw JSON. Parsing fills defaults such as a suite's `trials` and a
  check's `scope`, so a raw spec that omits them hashes differently.
- Array order is significant. A suite's case list is the one exception: it is sorted before
  hashing.

## Where it came from

New. Design: the workflow eval registry design, sections 1 and 9 (Stage 1, slice E1).

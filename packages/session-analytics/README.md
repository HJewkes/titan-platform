# @titan-design/session-analytics

Pricing, session classification, roles, episodes, banding and the standing cost report for
mined Claude Code sessions. The pricing, classification, role, episode and band functions are pure. `costReport`
reads a session graph through a read-only connection and never writes it; `writeEpisodes` is
the one function here that writes.

Tier 2 of the titan-platform DAG. It depends on `@titan-design/session-graph` for table
names, on `@titan-design/store-sqlite` for the `Db` type, and on `@titan-design/session-read`
and `@titan-design/agent-protocol` for the observations the session timeline folds. `zod` is a
peer dependency.

```ts
import { classifySession, contextBand, priceRequest } from "@titan-design/session-analytics";

priceRequest(
  { inputTokens: 4, cacheReadTokens: 129_291, cacheCreation1hTokens: 1_359, outputTokens: 306 },
  "claude-fable-5-1",
  "2026-09-18T14:48:40.512Z",
).costUsd; // 0.07484275
```

## What it exports

- `PRICE_TABLE`, `PRICE_TABLE_VERSION`, `findPrice(model, ts, prices?)` — USD per million
  tokens by longest model prefix, then the latest row effective at `ts`. A prefix matches only
  at a model-id boundary (the id, a `-YYYYMMDD` date, or a `[..]` suffix), so `claude-opus-5`
  never prices `claude-opus-5-5`.
- `priceRequest(tokens, model, ts, prices?)` — the five cost components, `costUsd` and
  `priced`. A row with a `longPrompt` tier (Haiku 5.5, above 100K prompt tokens) bills every
  component, output included, at the long rates once input plus cache read plus cache write is
  strictly above the threshold, as session-graph's `request_cost` view does.
- `classifySession(facts)` — `agent_spawned`, `human_interactive`, `headless_sdk` or
  `other_headless`, plus `coordinator` or `adhoc` for human sessions.
- `CONTEXT_BANDS`, `GAP_BANDS`, `bandOf`, `contextBand`, `gapBand`.
- `costReport(db, { since, until, days, top, transcriptsDiscovered, facetVersion, actionRules,
  mechanicalClasses, episodeRoles, noActionClasses, brokerLogLines, handoff })` — the standing cost report as one JSON
  object, and `costReportSchema`, its zod schema. `byAction` gives each role's cost by action
  class, and `mechanicalShare` the cost of the `mechanicalClasses` (default
  `DEFAULT_MECHANICAL_CLASSES`) over the window total, with each role's share over that role's
  cost. `wakeEpisodes` cuts the wakes of the `episodeRoles` (default `DEFAULT_WAKE_ROLES`:
  `coordinator` and `worker:coordinator`) into episodes; see "Wake episodes" below.
  `handoffThreshold` fits the handoff model per role and model; see "Handoff threshold" below.
- `buildWakeEpisodes`, `summarizeWakeEpisodes`, `wakeNames`, `wakeEpisodesSchema`,
  `WAKE_FROM_KINDS`, `DEFAULT_NO_ACTION_CLASSES` — the pure pieces behind `wakeEpisodes`.
  `episodeNames` and `DEFAULT_EPISODE_ROLES` are deprecated aliases of `wakeNames` and
  `DEFAULT_WAKE_ROLES`.
- `handoffThreshold(rows, teleports, agentSessions, options?)`, `sweepK`, `costPerRequest`,
  `isBootAction`, `parseTeleportEvents`, `handoffThresholdSchema` — the pure pieces behind
  `handoffThreshold`.
- `ACTION_CLASSES`, `DEFAULT_ACTION_RULES`, `DEFAULT_MECHANICAL_CLASSES`,
  `classifyRequest(calls, rules?)` — one action class per request from its tool calls: the
  first rule in list order that any call matches, `text-only` with no calls, `other` with no
  match. Rules match a tool name, a Bash command head, or a read or written path.
- `readRequestToolCalls(db, window)` — each request's tool calls as `ActionCall`s, with the
  `command_heads`, `file_read` and `file_write` signals session-read extracted for them.
- `renderCostReportText(report)` — the same report as plain-text tables, ending with
  `LIST_PRICE_CAVEAT` and the price-table and coverage footer.
- `renderCostReportSections(report, sections)`, `COST_REPORT_SECTIONS` — chosen sections of that
  text under the same header, with the caveat and footer last; one question's answer, not the
  whole report.
- `scope` on `costReport` and `cacheTtlReport` options (`ReportScope`: `sessionIds`,
  `agentPrefix` on agent-chat names, `roles`), and `scopeFilter(db, scope)` behind it — narrows
  every request-keyed field to some sessions. Compactions and coverage stay window-wide.
- `roleFromProfile`, `workerRole(facts)`, `sessionRole(classification, facts)` — worker-v1
  roles, including the standing-peer overlay.
- `buildEpisodes(input, "worker-v1" | "coordinator-v1")` (pure), `readEpisodeInput`,
  `writeEpisodes(graph, sessionIds)` and `assignmentCount(rows)` — provisional episode
  segmentation, written through session-graph's `replaceEpisodes`.
- `staleEpisodeSessions(db, ids?)` — the sessions `writeEpisodes` would change, most recently
  active first: see "Stale episodes" below.
- `blockedFlowReport(input)`, `livenessReport(input)`, `reviewFillReport(db, window)` and the
  parsers under them (`parseVerdict`, `parseDenials`, `parseSeatJournal`, `parseBrokerLog`) —
  agent-chat operations reports; see "Blocked flow", "Liveness" and "Review fill" below.
- `successorReworkReport(db, window, options?)` — how much a successor re-reads what its
  same-named predecessor read; a handoff-quality guardrail. See "Successor rework" below.
- `renderReviewFillText(report)`, `renderSuccessorReworkText(report)`,
  `renderWindowComparisonText(comparison, columns)` — the guardrail reports and their
  before/after comparisons as plain-text tables.
- `compareWindows(run, before, after, spec)`, `REVIEW_FILL_COMPARISON`,
  `SUCCESSOR_REWORK_COMPARISON` — one guardrail report over a before and an after window with
  per-row deltas; see "Before and after" below.
- `initiativeFromCwd(cwd)`, `sessionInitiative(tasks, cwd)` — a session's initiative from its
  task edges, falling back to the `cf_analyze.py` cwd rule.
- `buildSessionTimeline(observations, options?)`, `SessionTimelineAccumulator`,
  `countAtOrBefore(sortedMs, targetMs)` and the `SessionTimeline` types — the read model behind
  a session view; see "Session timeline" below. A browser bundle imports `countAtOrBefore` and the
  timeline types from the `@titan-design/session-analytics/timeline` subpath, whose import graph
  holds no Node module.
- `resolveLineage(ports, subject)`, `formatCitation`, `parseCitation` from the
  `@titan-design/session-analytics/recall` subpath: an agent's past sessions; see "Lineage" below.
- `openLineageIndex(file)`, `refreshLineageIndex(index, lineage, ports)`, `recall(index, request)` and
  `neighbours(index, hit, k)` from the same subpath: search over those sessions; see "Recall" below.

```ts
import { openDatabase } from "@titan-design/store-sqlite";
import { costReport, renderCostReportText } from "@titan-design/session-analytics";

const report = costReport(openDatabase(graphPath, { readonly: true }), { days: 7 });
process.stdout.write(renderCostReportText(report));
```

## Session timeline

`buildSessionTimeline(observations, { gapMinMs, maxTextChars, prices })` is a pure fold over
session-read's normalized observations, so it reads Claude Code and Codex sessions alike and
needs no graph. It returns one `SessionTimeline`, plain JSON that a daemon can send as it is:

```ts
import { claudeSourceFromPath, readSessionObservations } from "@titan-design/session-read";
import { SessionTimelineAccumulator, countAtOrBefore } from "@titan-design/session-analytics";

const accumulator = new SessionTimelineAccumulator();
for await (const observation of readSessionObservations(claudeSourceFromPath(file, namespace))) {
  accumulator.add(observation);
}
const timeline = accumulator.result();
countAtOrBefore(timeline.tools.atMs, scrubbedMs); // tool calls made by that time
```

| Field | What it holds |
|---|---|
| `turns` | `TimelineTurn[]`. A user message opens a turn. Each has `user`, `assistant` messages, `toolCalls`, `errorCount`, `tokens`, `costUsd` and `gapBeforeMs`. Sort a turn's messages and tool calls by `seq` to interleave them. |
| `buckets` | `TimelineMinuteBucket[]`, one per clock minute that held activity, with event, message, tool call and error counts, output tokens and cost. |
| `gaps` | `TimelineGap[]`: each idle stretch of `TIMELINE_GAP_MIN_MS` (10 minutes) or more. The bucket and the turn after a gap carry `gapBeforeMs`. The wait on a tool call that later returned is not idle and is never a gap. |
| `tokens` | `TokenTimeline`: one `TimelineTokenPoint` per API request (prompt size, output, cost, running totals, `afterCompaction`), the `CompactionMark`s and the models used. |
| `tools`, `files`, `errors`, `agents` | Calls by name and by session-read tool family, first touch of each file by access, failed calls, and subagent dispatch spans. Each carries ascending `atMs` arrays for `countAtOrBefore`. |
| `totals` | Counts, the four disjoint token classes and the cost. |

Every `*Ms` field is epoch milliseconds. The model holds no time zone, so a session that
crosses midnight is one unbroken run of buckets and the renderer picks the zone. Text is capped
at `TIMELINE_TEXT_CAP` characters with `truncated` set, and each message and tool call keeps the
`byteOffset` of its transcript line for reading the full record. `SESSION_TIMELINE_VERSION`
changes when a field is removed or changes meaning.

A turn's `origin` is `prompt`, `injected` (a harness block such as a channel message or a task
notification, named in `injectedMarker`), `compaction` (a continuation summary) or `none`
(activity before any user message). It is read from the head of the opening text with
session-read's injected markers, so a typed prompt that the harness prefixed with a reminder
block reads as `injected`.

Cost comes from `priceRequest` over `PRICE_TABLE`. The normalized usage has no 5m and 1h split
of cache writes, so every cache write is priced at the 5m rate and the figure under-reads a
session that wrote 1h caches. A source that reports only running totals (`basis: "snapshot"`)
gets token totals and no points, and nothing is priced: `totals.costUsd` and every turn's
`costUsd` are 0, and `totals.requests` is null.

Claude Code writes one compaction as a boundary line and then a summary line. The timeline
reports it as one `CompactionMark`, at the boundary's time, with the summary.

`result()` returns a fresh copy each time, so a result is safe to keep while more observations
are added. `ToolFamily`, the type of a tool call's `family`, is re-exported from session-read.

## Lineage

```ts
import { resolveLineage } from "@titan-design/session-analytics/recall";

const links = await resolveLineage(ports, { agentName: "my-seat" }); // or { agentId } or { sessionId }
```

`resolveLineage` returns the sessions that are one agent's past, oldest first and ending with the
subject. Each `LineageLink` has the agent name and id, session id, transcript path, start, end, how
it `began`, and its `compactionCuts` as byte offsets in that transcript.

| `began` | Evidence |
|---|---|
| `teleport` | the spawn row's `teleportFrom`, or a committed handoff that names this agent as successor |
| `successor` | the spawn row's `predecessor`, resolved to the newest holder of that name spawned before it |
| `resume` | a resume row, or a new agent launched on an earlier agent's session |
| `spawn` | none of these |

A shared name alone links nothing, so an unrelated holder of a reused seat name stays out. What a
predecessor did in a launch after the handover is left out too. A compaction is a cut inside a link,
not a link. Gaps show as nulls: `transcriptPath` when the file is gone, and `start` and `began` when
the log has no launch row for an agent that a later one names.

`resolveLineage` opens no database and no file. The host implements `LineagePorts`: spawn, resume,
handoff (`readHandoffs` rows) and exit rows, a transcript's path, and its compaction boundaries.

A citation is `t:<first 8 of session id>:L<line>` for a transcript line or `e:<event id>` for an
event row. `parseCitation` returns null for anything else, and `formatCitation` throws rather than
write one that cannot be read back.

## Recall

```ts
import { neighbours, openLineageIndex, recall, refreshLineageIndex } from "@titan-design/session-analytics/recall";

const index = openLineageIndex("/path/to/my-seat.sqlite3"); // one file per lineage
await refreshLineageIndex(index, links, ports); // links from resolveLineage
const hits = await recall(index, { query: "why the walnut queue", about: "acme/demo#123", limit: 5 });
const around = await neighbours(index, hits[0]!, 3);
```

The index covers assistant text, what the owner typed, compaction summaries, the inputs of message,
spawn, handoff, task and git tool calls (the first 16 KB of each), and every bus message to or from
the lineage while it held the name. Tool results, injected blocks, subagent lines and the brief an
agent was launched with are left out. The file holds search terms and positions, not text, so every
quote is read back from its source through `RecallPorts`.

- **Refresh before reading, in the same process.** `recall` and `neighbours` use the ports of the
  last refresh and throw without one. A refresh over unchanged sources (same size and modified time,
  no later event) reads no bytes.
- **Transcripts are taken as append-only, and checked.** Before reading on, a refresh compares the
  last 1 KB it had read. A transcript that is shorter than that point, or differs there, is
  indexed again from its first line. One that is gone keeps its entries.
- **`pruned`** is true, and `quote` null, when the transcript or event is gone or the line no longer
  holds what was indexed. `quote` is also null for a line under three characters, which no citation
  check can confirm.
- **`about`** matches whole and as written: `#123` is never `#1234`, and a short sha does not find the
  full one. A number or `#123` means that pull request in any repository; `acme/demo#123` or its URL
  only that one. An agent name that is a plain word matches senders and recipients, not prose.
- **`generation`** counts from 1, the oldest. A resume carries on the generation before it.
- **Checking a quote again**: each one passes `verifyCitation` from `@titan-design/evidence` against
  the text of the cited line. For a transcript that is the decoded text, not the JSON around it.

`neighbours` returns the nearest indexed lines on each side, so it skips tool output.

### Recall by kind

`recall(index, { kind: "owed" })` returns the lines of one kind, newest first, and combines with `query`,
`about` and `generation`. No model is called. Each of these hits has a `basis`: `structural` when the log's own
fields make it a hit, `phrase` when its wording does.

| `kind` | What it finds | `basis` |
|---|---|---|
| `decided` | the owner's answers, a decider's answers the owner did not overrule (sent or received), and endorsed messages | `structural` |
| `owed` | messages and questions to the agent with no later message from it to the asker | `structural` |
| `promised` | the agent's messages that say what it will do, with no later message to the same recipient on the same pull request, task or message id | `phrase` |
| `asked` | what the owner typed in a session or sent from the console; `filed` is true when a message to the owner or an active-work task add (command or MCP tool) followed in the same generation | `structural` |
| `reported` | messages received that open with a `Status:` line | `structural` |

- **A reply in any thread clears `owed`**, since many replies name no thread. So does the asker taking the ask
  back ("never mind", "ignore my last message"), which a phrase list finds. Broker notices, automation that writes
  as the owner, and `Status: DONE` reports are never owed.
- **A promise that names no pull request, task or message** stays open until a later message replies to it or to
  the same message it replied to.
- **An overrule goes to the asker, not to the decider**, so `decided` reads it through `RecallPorts.eventsAbout`.
- **`filed: false` means no filing was found.** An answer given only in the session's own text is not counted, and
  neither is a task add in a transcript that is gone.
- **The phrase lists are measured** on invented, labelled messages in `src/recall/kinds-fixture.ts`; the test prints
  their precision and recall and fails below 0.8. That is not a measurement on real traffic.

## Wake episodes

An episode is one arrival that wakes a session and the requests after it, up to the next
arrival in the same transcript. An arrival is a turn-start record or a mid-loop delivery, the
`queued_command` that reaches a busy seat inside a tool loop. A tool result is never an arrival.
Mid-loop deliveries are most of a busy coordinator's events, so leaving them out would show a
handful of expensive wakes and hide the rest.

`wakeEpisodes.byCause` gives, per cause, episodes, mid-loop episodes, requests, cost,
`requestsPerEpisode`, `costPerEpisode`, and the no-action count and cost. Causes are
session-read's, except that `channel_system` is reported as `agent_lifecycle`: agent-chat's
notice that an agent exited or changed state. Requests in the window whose arrival came before
it are counted under `unattributed`.

**No-action rule.** An episode is no-action when every one of its requests has an action class
in `noActionClasses`, by default `read-investigate`, `text-only` and `other`. An episode with no
requests, such as the second report of a burst, is no-action. Anything else, including a
journal write, a PR check or a message, counts as action. The rule reads the TP-501 facet
rather than regexes over tool input, so the default action rules and a seat's own `actionRules`
decide it the same way they decide `byAction`.

**From.** Each episode has a sender kind. `broker` is agent-chat itself, the sender of the
lifecycle notice. `broadcast` is a message whose channel tag carries `broadcast="true"`. `seat`
is a name carried by a top-level session or by a session spawned with a coordinator profile.
`agent` is any other named sender, and `none` is an arrival with no sender. `pairs` is the
sender-by-receiver matrix. A seat sender is named, and every other sender collapses to its kind,
because spawned agents have one-off names.

## Handoff threshold

When should a session hand over to a fresh one? Each session's terms come from its own requests,
main thread only, priced from `PRICE_TABLE` rather than the graph's stored price table:

- **Boot cost B**: the cost of every request up to and including the first action, a dispatch,
  a send (`BOOT_TOOL`) or a file write.
- **Boot fill f0**: the context tokens at that request.
- **Growth g**: the mean rise in fill per request after boot. Only rises count, so a
  compaction's drop does not cancel the growth before it.
- **Read price p**: the model's cache-read rate.

A cycle runs from f0 to the threshold K in n = (K - f0) / g requests, so a request costs
B / n + p x (f0 + K) / 2. `cohorts` averages the terms over each role and model, sweeps K over
`DEFAULT_K_SWEEP` and reports the best K, the extra cost per request at each `configuredK`
(the charter's `teleport_k` and `retire_k`), and the same sweep in `halfBoot`, where only half
the boot is overhead. `sessions` carries the per-session terms and best K. A session with no
boot action, or on an unpriced model, counts in `unbootedSessions`.

`teleports` gives the exit fill of each handover: the fill of the outgoing session's last
request at or before the broker's `teleport_started` line. The package does not open the broker
log. Pass its lines as `brokerLogLines`; the `from` agent id maps to sessions through
`session_origin.agent_id`.

`reviewers` compares `reviewerPrs` reviews (default 10). A fresh reviewer per PR pays its boot
and its own reads each time. A standing reviewer, priced from the `standingRole` cohort, boots
once and then reads a context that every earlier PR grew. A row's requests per PR come from the
reviewer sessions on its own model; a standing model with no reviewers of its own takes the
mean of the newest reviewer cohort, the model whose latest session ends last; `requestsFrom`
names that model. With no reviewer session at all it is 0 and `requestsFrom` is `"pooled"`.
A session with no request after boot does not count toward its cohort's growth. A reviewer's
review often sits inside its boot (its first write or send comes late), so requests per PR
count only what follows it and can understate a reviewer that does its work before it writes.

The report reads a window, so a session that started before it has its boot cut short.

## Cache TTL what-if

`cacheTtlReport(db, { since, until, days })` asks what `CLAUDE_CODE_PROMPT_CACHE_TTL=5m` would
have saved against the 1h TTL. `cacheTtlWhatIf(rows, prices?)` is the pure core over
`TtlRequestRow`s, which `readTtlRows(db, window)` reads with the cost report's roles and each
session's spawn profile. `cacheTtlWhatIfSchema` is its zod schema and `renderCacheTtlText` its
text form.

- **Reprice.** Every 1h write is priced at the 5m write rate instead, from `findPrice`.
- **Rebuild.** A request whose gap falls in `REBUILD_GAP_BANDS` (the `gapBand`s from 5 minutes
  up) finds a 5m cache gone. Its cache read is charged again at the 5m write rate, less the read
  it no longer pays. Past an hour the 1h cache had expired too, so the read is already near zero
  and only the reprice applies.
- **Reverse replay.** A session observed purely on 5m is replayed toward 1h: a request after a
  5-60 minute gap reverts `min(5m write, previous prompt)` to a read, saving the 5m write rate
  less the read rate (`reverseReverts`, `reverseTokens`, `reverseSavingUsd`, per role and per
  profile, with `reversePremiumUsd` and `reverseNetUsd` after the 1h-over-5m write premium on the writes kept, beside the 1h-to-5m direction). It claims nothing for a first request, a gap over an
  hour, or a session with any 1h write.
- **Net.** Per role and per profile: reprice saving less rebuild cost, and the same per session.
  `lossRoles` lists the roles whose net is negative, typically seats that wait on CI.
- **No cache.** Per role and per profile, `noCacheNetUsd` prices every prompt token at the input rate
  with no cache writes or reads, as cost today less that cost. Positive means no cache is cheaper
  (`noCacheCheaper`), typically a one-shot profile that writes a cache and never reads it. The text
  table adds a `no-cache net` column and flags those buckets. `TtlRequestRow` gains
  `cacheWrite5mTokens`; the 5m-against-1h numbers do not change.
- **Gap cause.** `byGapCause` splits the rebuilds by the last action before the gap: `ci-wait` (a
  Bash call whose command head is `gh pr checks`, `gh run` or `ci-wait`), `other-bash`, or
  `end-of-turn` (no tool call, or a non-Bash last call). `readTtlRows` sets `previousAction` from
  the previous request on the same thread (same `is_sidechain`), so a subagent's calls never
  stand in for the main thread's; the graph has no per-agent id, so nested subagents share one
  chain. A row without `previousAction` reads as `end-of-turn`. The text render adds a by-cause table.

The gap is the request's `gap_ms` when the miner stored one. Otherwise it is the time since the
session's previous request on the same thread, which may fall before the window.

## Stale episodes

`staleEpisodeSessions(db, ids?)` answers which sessions need `writeEpisodes` again. A session
is stale when its class has a heuristic and its last main-thread request in `request_dedup` is
later than the last episode stored for that heuristic, or none is stored. It chooses the
heuristic through the same `readSessionContexts` and `classifySession` step as
`writeEpisodes`, so the two never disagree about a session. Headless sessions and sessions
with no main-thread request are never stale. `ids` limits the answer to those sessions; the
result is ordered by last request, newest first.

```ts
for (const sessionId of staleEpisodeSessions(graph.db).slice(0, 200)) writeEpisodes(graph, [sessionId]);
```

## Blocked flow

`blockedFlowReport(input)` answers where merges and dispatches stall across the agent-chat
seats. It gives the wait from a reviewer's MERGE verdict to the merge per repo, the PRs still
open with a MERGE verdict, the auto-mode classifier denials by reason, action and seat, and the
minutes a seat sat with free implementer slots, with the reason its journal gave. `renderBlockedFlowText` prints
it and `blockedFlowSchema` is its zod schema.

It is pure and opens nothing. The caller reads four sources and passes the records:

| Input | From | Parser |
|---|---|---|
| `verdicts` | `message` rows of agent-chat's `events.db` whose body starts `Verdict:` | `parseVerdict(body)` reads the block with session-read's gate parser (full 40-hex head, `owner/name#n` PR; null otherwise, which `readVerdicts` counts for `unparsedVerdicts`); `readVerdicts` adds the row's id, time, target seat and sender |
| `pulls` | `gh api repos/<owner>/<repo>/pulls/<n>`, one per PR a verdict names | none; map `.state`, `.merged_at`, `.head.sha` |
| `denials` | each seat's transcript JSONL | `parseDenials(lines, seat)`, which joins each refusal to the tool call it refused |
| `journals` | each seat's dated journal file | `parseSeatJournal(text, seat, date, utcOffsetMin)` reads `HH:MM` lines with `impl <used>/<cap>` and `No dispatch: <reason>` |

`readVerdicts(db, window, seats)` reads the `verdicts` from an `events.db` connection the caller
opened read-only, and counts the refused ones for `unparsedVerdicts`.
`BLOCKED_FLOW_SOURCES` names the command and field behind each section, so a number in the
report can be checked by hand. `asOf` is the moment waits are measured to, `window` clips every
section, `splitAt` splits the wait by verdict time, and `seats` keeps only those seats.

## Liveness

`livenessReport(input)` answers which agents went quiet without saying so: seats dark past
`DARK_MIN` minutes, routed messages that missed their recipient, agents that exited without a
report to their spawner (by spawn profile), and agents stuck on a permission prompt past
`PROMPT_STALE_MIN` minutes. Broker findings cite their broker.log line numbers and prompt
findings their `events.db` row.
`renderLivenessText` prints it and `livenessSchema` is its zod schema.

It is pure and opens nothing. The caller passes:

- `broker`: agent-chat's `broker.log` lines through `parseBrokerLog(lines)`, which keeps each
  JSON entry with its 1-based line number and skips the rest.
- `spawns`: the `agent_spawned` rows of `events.db`, as `SpawnRecord`s (agent id, name,
  profile).
- `lastEvents`: each actor's newest `events.db` row before `asOf`, as `LastEventRecord`s, with
  any resolution or exit row that follows it.

`readSpawns(db)` and `readLastPrompts(db, asOf)` read `spawns` and `lastEvents` from an
`events.db` connection the caller opened read-only.
`LIVENESS_SOURCES` holds the grep and sqlite commands that re-read each section.

### The printed events.db commands run the readers' SQL

Each events.db reader runs one exported constant, `VERDICTS_SQL`, `SPAWNS_SQL` or
`LAST_PROMPTS_SQL`, and its `*_SOURCES` command is `eventsDbCommand(sql)` over that constant.
The command binds each `@name` parameter through sqlite3's `.parameter set` to a placeholder
such as `<asOf epoch ms>`; replace it with epoch milliseconds and the command runs as printed.
The package never opens the file: the caller checks it exists and opens it read-only.
`EVENTS_TABLE_DDL` is agent-chat's events table as the readers expect it, for test fixtures.
`parseTeleportEvents(lines)`, under "Handoff threshold", reads the teleport lines of the same
broker log.

## Review fill

`reviewFillReport(db, window)` answers whether a reviewer's verdicts get worse as its context
fills. It reads the session graph's `pr_review`, `tool_call` and `request` tables, which the
miner fills from transcripts. Each chat verdict is placed in the context band of the request
that sent it, per model, and an approve counts as an error when the same PR later got
`changes_requested`. A GitHub-surface review has no issuing request in the graph and counts in
`unfilled`. It takes an open graph connection, never a path, and does not call `gh`.
`reviewFillSchema` is its zod schema. `renderReviewFillText(report)` prints it as one table per
band and model, with a null rate as `-`; it has no dollars, so no price caveat.

## Successor rework

`successorReworkReport(db, window, { bootRequests? })` answers whether handoffs leave a successor
re-learning what its predecessor already knew. A successor is the next session to start under the
same agent name after the previous one ends. For each pair whose successor starts in the window,
it counts the paths the successor reads in its first `bootRequests` main-thread requests (default
`DEFAULT_BOOT_REQUESTS`, 30) that the predecessor's `file_read` signals already name, and costs the
boot requests that re-read at least one of them. Rows are per role: pairs, mean boot reads and
re-reads per pair, re-read share, and re-read cost at list prices.

It is a proxy for handoff quality, not a cost to minimise: some re-reading is the successor doing
its job. `fileReadData` is false when the graph holds no `file_read` signal at all, and then zero
rework means no data, not no rework. `renderSuccessorReworkText(report)` prints that warning,
the per-role table and the list-price caveat. `successorReworkSchema` is its zod schema.

## Before and after

`compareWindows(run, before, after, spec)` answers whether a guardrail got worse across a change,
such as a new handoff threshold or cache TTL. It calls `run` once per window, before first, and
pairs the two reports' rows by `spec.key`. Each row carries both sides and a `delta` per numeric
field, always after minus before. A delta is null, never zero, when the key is missing from one
window, the field is null on either side, or either window fails `spec.hasData` (default: it has
rows). Top-level counters such as `unfilled` or `bootRequests` stay on `before` and `after`
without deltas.

`REVIEW_FILL_COMPARISON` keys `reviewFillReport` rows by band and model.
`SUCCESSOR_REWORK_COMPARISON` keys `successorReworkReport` rows by role, and treats a window with
no `file_read` signal as no data. `run` closes over the connection and options, so the module
never touches the database:

```ts
compareWindows((w) => successorReworkReport(db, w, { bootRequests: 20 }), before, after, SUCCESSOR_REWORK_COMPARISON);
```

A window means what that report's own filter makes it mean: `reviewFillReport` filters verdicts
by their timestamp, and `successorReworkReport` filters pairs by when the successor started.

`renderWindowComparisonText(comparison, columns)` prints one row per key with each named column
as `before → after (Δ)`, a signed delta, and `-` for anything null or missing. A column whose
name ends in `Usd` prints in dollars and adds the list-price caveat.

## Cost per outcome

`costPerOutcome(db, assignments, { since, until, mergedOutcomes?, doneOutcomes? })` answers what
a merged or done outcome cost, per seat, kind, initiative and value tag. Each assignment
(`assignmentSchema`: seat, agent, task, kind, initiative, outcome, value, pr, ts) is a generic
record; parsing a seat log into them is the caller's adapter. An agent's sessions are those whose
`session_origin.agent_name` is the agent, else those whose `task_ids` name one of its tasks, else
the agent is listed in `unmatchedAgents`; `joinSource` counts assignments by route. The agent's
`request_cost` in the window is split evenly over its assignments, so a fix round does not cost it
twice. `usdPerMerged` is a bucket's whole cost, parked tries included, over its merged count, and
null at zero. `requests` splits the agent's window requests the same way, and `requestsPerFinished`
is a bucket's requests over its merged plus done count, null at zero. A seat's own sessions go to
`seatCostUsd`, never a bucket. `costPerOutcomeSchema` is
its zod schema and `renderCostPerOutcomeText(report)` prints it with the list-price caveat.

## Scorecard rows

`scorecardJournalRows({ eventsDb, dispatchRecords, since, now })` returns four W41 scorecard
rows, ported from agent-chat's `scripts/seat/scorecard` with its values and wording: `rework`
(first-pass FIX_FIRST share: the first verdict other than WAIT per PR in the window), `mechanical`
(the share of FIX_FIRST rounds, deduped by reviewer, PR and head, whose `Class:` line is neither
`defect*` nor `test*`), `autonomy` (coordinator-seat share of milestone dispatches) and `cost`
(retired `usd_est` per task merged in the window, summed over every seat and any earlier
window). `eventsDb` is an `events.db` connection the caller opened read-only, or null when the
file is absent. `readDispatchJournal(dir)` reads every `<dir>/<seat>/dispatch.jsonl` record, taking
the seat from the directory; an absent directory reads as none. A row whose source is absent or
empty has `value: null` and `measured: false`, never 0, and `scorecardRowText(row)` prints it as
`not measured`. The cost row stays unmeasured below `MIN_COST_COVERAGE` (0.8) of merged tasks
carrying a `usd_est`, and its `coverage` field says how many did. Baselines and targets are
program data and stay with the caller.

## Ticket scorecard

The pure core of the per-task scorecard (TP-5446): one row per dispatched task, weekly cells
over those rows, and the store they live in. It reads no file, clock or network. The caller
reads events.db, factory.sqlite3, the graph and the task files, groups what it read per task,
and passes in the class and source labels, each `recorded` or `inferred:<heuristic-id>`.

- `taskRow(input)` — the row for one task, or null when no spawn outside Shepherd dispatched
  it. The first such spawn is the dispatch. A PR counts only when a Shepherd registration
  names it for the task. Fix rounds are the `await-new-head` and `sh-await-new-head` steps
  plus the lineage successors. An inferred `mixed` class is stored as `upkeep`. `provenance`
  gives each labelled column's origin, and `inputsHash` (sha256 over the canonical input,
  list order ignored) lets a run skip a row that has not changed.
- `rulePick(pool, k)` and `rulePlacement(pick, taskId)` — E1's simple rule: product before
  upkeep, then rank ascending, then oldest first, ties by task id; take K.
- `weekRows(rows, thresholds)` — one cell per ISO week (UTC) of first dispatch and per
  dimension (`all`, `initiative`, `dispatcher`), with `WeekMetrics` and its red flags. A
  share is null when nothing in the cell was measured.
- `redFlags(metrics, thresholds)` and `DEFAULT_THRESHOLDS` — upkeep above 25%, owner-sourced
  below 10%, rule agreement below 20%, cost above $10 per merged task. A value equal to its
  bound is not red, and an unmeasured value trips nothing.
- `SCORECARD_MIGRATIONS`, `upsertTaskRows`, `readTaskRows`, `upsertWeekRows`, `readWeekRows`,
  `writePoolSnapshot` and `readPoolSnapshot` — the SQLite store. Every write is an upsert on
  the row's key, so a rerun is idempotent. A week's pool snapshot is written once.
- `phaseWeeks(runs)`, `upsertPhaseWeeks` and `readPhaseWeeks` — Shepherd phase medians
  (TP-467): the median and p90 minutes finished runs spent in each stage, per ISO week of
  completion, per repo and over `all`. An unchanged cell is not rewritten.
- `recordRun(db, run)` logs one pass of the job, and `clearDerivedRows(db)` empties the task,
  week and phase tables for a rebuild; the pool snapshot, run log and watermarks stay.
- `isoWeek(ts)` — `2026-W45`.

## Things that will bite you

Fable's cache read is **0.025** of its input rate, not the 0.1 every other model uses.
Misreading it overstated the 2026-09-20 audit by about $1,700.

An unknown model is **unpriced**: `priced: false` and zero cost. There is no default row,
because defaulting bills a new model at an old model's rate without saying so. The cost
report lists such models under `unpricedModels`.

The cost report prices through the graph's `price` table, not through `PRICE_TABLE`. A graph
whose price rows were never synced reports every request as unpriced, and one synced from an
older `PRICE_TABLE` keeps pricing at the old rates. The cost report takes a caller-opened,
read-only graph and never writes it. Before reporting, the caller must run session-graph's
`reconcilePrices(graph, PRICE_TABLE, { tableVersion: PRICE_TABLE_VERSION, source: "session-analytics" })`
through a writable connection; `titan-miner` does so on every open, other openers do not.

The default action rules are generic. Rules that name a seat's own journal files or scorer
scripts belong in the caller's config, passed as `actionRules`, never in this package. The
defaults read session-read's `command_heads` signal, which keeps only a path's shape, so
`gh api -X PUT repos/o/r/pulls/5/merge` reaches the classifier as `gh api PUT pulls/merge`. The
default rules classify that head as `merge`. Other `gh api` heads stay `other`, except the two
`GET` heads `gh api GET commits/check-runs` and `gh api GET commits/status`, which are
`pr-ci-check`.

A tool call belongs to the latest request at or before it in its transcript, the request that
issued it. The `context_contribution` view maps the other way, to the request a block feeds.

session-read keeps `from`, `msg_id` and `broadcast` from a channel tag, and session-graph stores
the flag in `inbound.broadcast`. A tag without the attribute is a direct message, even when a
forked or resumed session copied it into a second transcript. Rows extracted before session-read's
`EXTRACT_VERSION` 8 hold NULL there; for those a broadcast is still inferred from the `msg_id`
reaching more than one session, which miscounts a copied direct message, until session-graph's
`backfillFacets` re-extracts them.

Coordinator seats spawned with the `opus-coordinator` profile report as `worker:coordinator`.
Before that profile was mapped they fell into `worker:unknown`, and the `coordinator` role held
only human-driven seats.

Full reference: `site/reference/session-analytics.md`.


### Shared pricing implementation

The existing pricing exports now delegate to `@titan-design/agent-protocol/pricing`. Their signatures, dated rows, matching, arithmetic and unavailable-result behavior remain unchanged; this package retains its compatibility entrypoints. The canonical pure implementation is shared with agent. No current prices are fetched and no stored costs are rewritten.

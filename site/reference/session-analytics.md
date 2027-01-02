# session-analytics

**Tier 2 · domain.** Depends on [`session-graph`](/reference/session-graph),
[`store-sqlite`](/reference/store-sqlite), [`session-read`](/reference/session-read) and
[`agent-protocol`](/reference/agent-protocol). `zod` is a peer dependency.

```sh
npm install @titan-design/session-analytics
```

## The problem it solves

A cost and context audit of mined Claude Code sessions needs three answers that nothing in
the graph can give it: what an API request cost, what kind of session made it, and which
bucket a context size or an idle gap falls into. The 2026-09-20 audit answered all three in
a one-off Python script, and one wrong constant in that script overstated the total by about
$1,700.

This package holds those three answers as pure functions with tests, so the next audit reads
them instead of rewriting them. It also holds the standing report built from them:
`costReport` reads a session graph and returns the audit's tables as one JSON object, and
`renderCostReportText` prints that object for a terminal.

## When to reach for it

You have token counts, a model string and a timestamp and you want a cost. You have a
session's origin row and entrypoint and you want its class. You have a context size in
tokens or an idle gap in milliseconds and you want a band label. You have a session graph
and want to know where a week's spend went. You have agent-chat's broker log, events rows,
seat journals or transcripts and want to know why merges stall or which agents went dark.

Reading sessions out of a transcript is `@titan-design/session-read`; storing them is
`@titan-design/session-graph`. The graph stores facts and prices them in its `request_cost`
view. Deciding what a session *is* (its class, role and initiative) happens here, so the
graph never grows a policy opinion.

## Example

Verified against 0.1.0.

```ts
import { classifySession, contextBand, priceRequest } from "@titan-design/session-analytics";

const cost = priceRequest(
  { inputTokens: 4, cacheReadTokens: 129_291, cacheCreation1hTokens: 1_359, outputTokens: 306 },
  "claude-fable-5-1",
  "2026-09-18T14:48:40.512Z",
);
// cost.costUsd === 0.07484275, cost.priced === true

classifySession({ startType: "sdk-cli", origin: { depth: 1, profile: "implementer" } });
// { sessionClass: "agent_spawned", humanRole: null, reason: "origin depth >= 1" }

contextBand(130_654); // "100-200k"
```

The cost report takes a read-only connection:

```ts
import { openDatabase } from "@titan-design/store-sqlite";
import { costReport, costReportSchema, renderCostReportText } from "@titan-design/session-analytics";

const report = costReport(openDatabase(graphPath, { readonly: true }), { days: 7, top: 10 });
costReportSchema.parse(report); // the --json shape
process.stdout.write(renderCostReportText(report));
```

`since` is inclusive and `until` exclusive, both compared against request `ts`. `days`
counts back from `until`, or from now. The report groups cost by token class, account, model,
session class, role, episode count, initiative, context band and wake cause. It also crosses wake cause
with gap band and lists cold rebuilds, compactions, top sessions, unpriced models and
coverage. `byAction` splits each role's cost by the action class of its requests, and
`mechanicalShare` reports the cost of the `mechanicalClasses` over the window total.

`wakeEpisodes` answers what wakes a coordinator and what each wake costs. It cuts the wakes of
the `episodeRoles` (default `coordinator` and `worker:coordinator`) into episodes: one arrival,
turn-start or mid-loop, and the requests up to the next one. Per wake cause it gives requests
and cost per episode, and how many episodes took no action. An episode takes no action when
every one of its requests falls in `noActionClasses`, by default `read-investigate`,
`text-only` and `other`. The agent lifecycle notice is its own cause, `agent_lifecycle`. Each
episode has a sender kind (`seat`, `agent`, `broadcast`, `broker` or `none`), and `pairs` is the
sender-by-receiver matrix. The text renderer lists the ten costliest causes per episode.

`cacheTtlReport(db, { since, until, days })` answers what a 5-minute cache TTL would save
against the 1h TTL that Claude Code writes today. The pure core, `cacheTtlWhatIf(rows)`, reprices
each 1h cache write at the 5m rate. After every request gap of 5 minutes or more (the
`REBUILD_GAP_BANDS` of `gapBand`), it charges a rebuild: the tokens the 1h cache still served
as a read, written again at the 5m rate. It reports the net saving per role and per spawn
profile, and `lossRoles` names the roles whose rebuilds make 5m a loss. It also prices a
no-cache alternative, every prompt token at the input rate: `noCacheNetUsd` is the cost today less
that, and `noCacheCheaper` flags a role or profile where dropping the cache would pay.
It also replays sessions already on 5m toward 1h: after a 5-60 minute gap, the rebuild write
reverts to a read of `min(write, previous prompt)`, reported as `reverseSavingUsd` per role and
profile, with `reversePremiumUsd` and `reverseNetUsd` after the 1h write premium. Sessions with any 1h write, first requests and gaps over an hour claim nothing.
`byGapCause` splits the rebuilds by the last action before the gap (`ci-wait`, `other-bash` or
`end-of-turn`), read from the previous request's tool calls on the same sidechain, and the text
render adds a by-gap-cause table.
`TtlRequestRow` gains `cacheWrite5mTokens`. `renderCacheTtlText` prints both tables with a
`1h replay saving` and a `no-cache net` column.

Both reports take an optional `scope` of `sessionIds`, an agent-chat `agentPrefix` and
`roles`, which narrows every request-keyed field; compactions and coverage stay window-wide.
`renderCostReportSections(report, ["byAction", "mechanicalShare"])` prints just those sections
of the cost report, framed by its header, caveat and footer. The session miner's
`titan-miner insights <question>` is built from these two pieces.

## Session timeline

`buildSessionTimeline(observations)` is the read model behind a session view. It folds
session-read's normalized observations, so it covers Claude Code and Codex and needs no graph.
`SessionTimelineAccumulator` is the same fold for a streamed read.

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

The result is plain JSON. `turns` groups messages and tool calls under the user message that
opened them. `buckets` has one entry per clock minute that held activity, and `gaps` lists
each idle stretch of 10 minutes or more. The wait on a tool call that later returned is not
idle and is never a gap. `tokens` has one point per API request with its
prompt size, output, cost and running totals, plus the compaction marks. `tools`, `files`,
`errors` and `agents` are the breakdowns, each with ascending time arrays that
`countAtOrBefore` searches for a scrubbed time.

A browser bundle imports `countAtOrBefore` and the `SessionTimeline` types from the
`@titan-design/session-analytics/timeline` subpath. Its import graph holds no session-graph,
store-sqlite, session-read or `node:*` module, which `src/browser-safe.test.ts` checks.

Every `*Ms` field is epoch milliseconds and the model holds no time zone. A session that
crosses midnight is one unbroken run of buckets, and the renderer picks the zone.

## Lineage

`resolveLineage(ports, subject)`, from the `@titan-design/session-analytics/recall` subpath,
returns the sessions that are one agent's past, oldest first. A link begins with a `spawn`,
`resume`, `teleport` or `successor` launch and carries its transcript path, start, end and the byte
offsets of its compactions. Use it to find what an agent knew before its context was replaced.

The host supplies the event rows, transcript paths and compaction boundaries through
`LineagePorts`; resolving a lineage opens no database and no file. A link whose transcript is gone stays,
with a null path. A reused name links nothing by itself. `formatCitation` and `parseCitation`
write and read the two citation forms, `t:<session8>:L<line>` and `e:<event id>`.

### Recall

`openLineageIndex(file)` and `refreshLineageIndex(index, lineage, ports)` keep a full-text index of one
lineage: assistant text, owner prompts, compaction summaries, the inputs of message, spawn, handoff,
task and git tool calls, and bus messages. `recall(index, { query, about, generation, limit })` returns
at most 20 hits, 8 by default, each with a citation, time, speaker and a quote of at most 400
characters read back from the source. `neighbours(index, hit, k)` returns the lines around one.

The index stores no text, and a refresh reads only what was added. `about` matches a pull request,
task id, agent name, message id, commit sha or path whole. A hit whose source line is gone has
`pruned: true` and no quote. The host supplies file sizes, byte ranges and event rows through
`RecallPorts`.

`recall(index, { kind })` returns one kind of line: `decided`, `owed`, `promised`, `asked` or `reported`. It
combines with `query`, `about` and `generation`. Each of these hits has a `basis`, `structural` for a fact of
the log and `phrase` for a match on wording, which only `promised` uses. An `asked` hit also has `filed`: whether
a message to the owner or a task add followed in the same generation. A reply in any thread clears an `owed` hit.

## Operations reports

Three reports read agent-chat's own records rather than the cost data. Each takes what the
caller already read: the package opens no file, database or network connection for them.

### blockedFlowReport

`blockedFlowReport(input)` answers where merges and dispatches stall. It gives the wait from
a reviewer's MERGE verdict to the merge per repo, the PRs still open with a MERGE verdict, the
auto-mode classifier denials by reason, action and seat, and the minutes a seat sat with free
implementer slots, with the reason its journal gave. Use it when work is done but not landing.

| Input | Read by the caller from | Parser |
|---|---|---|
| `verdicts` | `message` rows of agent-chat's `events.db` whose body starts `Verdict:` | `readVerdicts(db, window, seats)`, which applies `parseVerdict(body)` |
| `pulls` | `gh api repos/<owner>/<repo>/pulls/<n>` for each PR a verdict names | none |
| `denials` | each seat's transcript JSONL | `parseDenials(lines, seat)` |
| `journals` | each seat's dated journal file | `parseSeatJournal(text, seat, date, utcOffsetMin)` |

`BLOCKED_FLOW_SOURCES` names the command and field behind each section, so any number can be
checked by hand. `renderBlockedFlowText` prints the report; `blockedFlowSchema` is its shape.

### livenessReport

`livenessReport(input)` answers which agents went quiet without saying so: seats dark past
`DARK_MIN` (5) minutes, routed messages that missed their recipient, agents that exited
without reporting to their spawner, and agents stuck on a permission prompt past
`PROMPT_STALE_MIN` (10) minutes. Use it when a seat or worker stops answering.

| Input | Read by the caller from | Parser |
|---|---|---|
| `broker` | agent-chat's `broker.log` lines | `parseBrokerLog(lines)` |
| `spawns` | `agent_spawned` rows of `events.db` | `readSpawns(db)` |
| `lastEvents` | each actor's newest `events.db` row before `asOf` | `readLastPrompts(db, asOf)` |

Broker findings cite broker.log line numbers. `LIVENESS_SOURCES` holds the commands that
re-read each section. `parseTeleportEvents(lines)`, used by the handoff threshold, reads the
teleport lines of the same log.

### events.db readers

`readVerdicts`, `readSpawns`, `readLastPrompts` and `readHandoffs` read agent-chat's `events.db` through a
connection the caller opened read-only; the package never opens the file or checks it exists.
Each runs one exported SQL constant (`VERDICTS_SQL`, `SPAWNS_SQL`, `LAST_PROMPTS_SQL`, `HANDOFFS_SQL`), and the
matching `*_SOURCES` command is `eventsDbCommand(sql)` over that same constant, so the printed
re-read runs the reader's own query. `eventsDbCommand` binds each `@name` parameter with
sqlite3's `.parameter set` to an epoch-millisecond placeholder such as `<asOf epoch ms>`.
`EVENTS_TABLE_DDL` is agent-chat's events table as the readers expect it; a test fixture
creates it with this rather than a copy.

### seatGenerations

`seatGenerations({ handoffs, broker, agentSessions, seat, since })` lists the agent processes
that held one seat's name, in start order: `{ generation, agentId, agentName, sessionIds,
start, end, endedBy }`. A committed `agent_handoff` row (`readHandoffs(db)`) or a
`teleport_completed` broker line ends a generation and starts its successor; the row wins when
both record the same handover. An `agent_exited` line ends one with `exit`, an `agent_spawned`
line starts one, and a generation with neither end is `open`. An aborted handoff, one the
predecessor never stood down after, ends nothing. `since` drops generations that ended before it
and keeps the one running at it, so read handoffs without a bound. `sessionIds` comes from
`readAgentSessions(db)` over the session graph and is empty, not dropped, when the graph has no
session for the agent. `start` is null when the spawn line has rotated out of the broker log.

### reviewFillReport

`reviewFillReport(db, window)` answers whether a reviewer's verdicts get worse as its context
fills. It reads the session graph's `pr_review`, `tool_call` and `request` tables, which the
miner fills from transcripts, and places each chat verdict in the context band of the request
that sent it, per model. An approve counts as an error when the same PR later got
`changes_requested`. GitHub-surface reviews have no issuing request and count as `unfilled`.
It takes an open graph connection and never calls `gh`. `renderReviewFillText(report)` prints it
as a table per band and model, null rates as `-`, with no price caveat because it has no dollars.

### successorReworkReport

`successorReworkReport(db, window, { bootRequests? })` answers whether handoffs leave a successor
re-learning what its predecessor knew. It pairs each session with the next one to start under the
same agent name, keeps pairs whose successor starts in the window, and counts the paths the
successor reads in its first `bootRequests` main-thread requests (default 30) that the
predecessor's `file_read` signals already name. Rows are per role, with the re-read share and
the list-price cost of the boot requests that re-read. It is a proxy for handoff quality, not a
cost to minimise. `fileReadData` is false when the graph has no `file_read` signal, so zero rework
then means no data. `renderSuccessorReworkText(report)` prints that warning, the table and the
list-price caveat.

### compareWindows

`compareWindows(run, before, after, spec)` runs one guardrail report over a before and an after
window and pairs the rows by `spec.key`. Each row has `before`, `after` and a `delta` per numeric
field, after minus before. A delta is null, not zero, when the key is missing from one window,
the field is null on either side, or either window fails `spec.hasData`. `run` is called once per
window, before first, and closes over the connection and options.
`REVIEW_FILL_COMPARISON` keys review-fill rows by band and model; `SUCCESSOR_REWORK_COMPARISON`
keys successor-rework rows by role and treats a window with no `file_read` data as no data.
`renderWindowComparisonText(comparison, columns)` prints each named column as
`before → after (Δ)`, nulls as `-`, and adds the list-price caveat only for a column ending in
`Usd`.

### costPerOutcome

`costPerOutcome(db, assignments, { since, until })` costs generic assignment records
(`assignmentSchema`) against `request_cost` and reports `bySeat`, `byKind`, `byInitiative` and
`byValue` buckets with `usdPerMerged` and `usdPerDone` (bucket cost over its merged or done
count, null at zero), plus `requests` and `requestsPerFinished` (bucket requests over merged plus
done, null at zero). An agent joins by `agent_name`, then by `session_origin.task_ids`; one with
neither lands in `unmatchedAgents`, and `joinSource` counts each route. An agent's window spend is
split over its assignments, so it is costed once however many rounds it ran. Seat sessions are
reported in `seatCostUsd` and kept out of every bucket. `renderCostPerOutcomeText` prints the
tables with the list-price caveat.

### scorecardJournalRows

`scorecardJournalRows({ eventsDb, dispatchRecords, since, now })` returns the scorecard rows read
from `events.db` verdicts and seat `dispatch.jsonl` journals: first-pass FIX_FIRST share,
mechanical first-blocker share, coordinator spawns for milestone tasks and cost per merged PR.
`readDispatchJournal(dir)` reads the journals. An absent or empty source gives `value: null`,
which `scorecardRowText` prints as `not measured`; the cost row also stays unmeasured below the
0.8 `usd_est` coverage floor (`MIN_COST_COVERAGE`). Baselines and targets are the caller's.

### taskActuals

`taskActuals(minerDb, tasks, options)` returns what each done task cost in agent time. The
caller reads the done tasks (`id`, `initiative`, `doneAt`) and passes them with an
`initiatives` allowlist; a task outside it gets no row. It reads the spawn record's task ids and
profile, request timestamps and cost, never briefs or transcript text.
`doneAt` may be an ISO datetime or a date alone.

A row carries `implAgentHours` and `reviewAgentHours`, each as `capped` (the 15 minute idle
cap, or `capMinutes`), `at5m` and `at60m`. Active time is the sum of request gaps, each
capped, so a first request adds nothing. `usd` is `request_cost` at list price. Sessions are
linked by `session_origin.task_ids`; a reviewer session is also picked up through a PR its
task's implementer linked. `implSessions`, `firstImplAt` and `lastImplAt` describe the
implementer sessions, and `prs` lists each linked PR with its `merged_at`.
`peakContext` is the largest main-thread `context_tokens` over the implementer sessions.
`contextAtFirstDeliverable` is the context of the first implementer request at or after the
earliest `status_report` or `pr_create` signal, in that signal's session. Reviewer sessions count
toward neither, and each is null when there is nothing to read.

| Flag | Meaning |
|---|---|
| `no-impl-session` | No implementer session links to the task, so `implAgentHours` is 0 and `implSessions` is 0. |
| `weak-link` | A session's link came from `brief-paragraph` or `brief-anchor`, which can mis-link. |
| `multi-task` | A session names k tasks, so its hours and cost split 1/k. |
| `reopened` | An implementer session started after `doneAt`. All work still counts. |
| `unpriced` | A request ran on a model with no price row, so `usd` is a floor. |
| `unmapped-role` | A task-linked session counts toward neither total; `unmappedSessions` counts them. |
| `pr-diff-missing` | `prDiffs` was passed but lacks a merged PR of the task, so the PR features are null. |

A session's role comes from its spawn profile alone (`roleFromProfile`, plus `fable-implementer`
as implementer and `fable-reviewer` as reviewer), so a resumed or fix-round implementer counts
however long it lived. The worker report's standing-peer override is not applied. Every session
linked to the task either counts in `implAgentHours` or `reviewAgentHours`, or is counted in
`unmappedSessions` and raises `unmapped-role`: planner, researcher, coordinator and peer profiles,
and profiles with no role. Nothing is dropped without the row saying so. `capMinutes` must be positive.

#### PR-diff features

Pass `prDiffs`, a map from PR ref (`pr:<owner/repo>#<n>`) to a `PrDiff` (`repo`, `pr`, `head`,
`files` with path and line counts, `truncated`), and each row gains `prClass`, `touches` and
`changedLines`. The files of all the task's merged PRs form one `PrFacts`, classified once by
review-panel's `classifyPr` with the task's `kind` (absent classifies strict), so two medium PRs
can together be `large`. `changedLines` is review-panel's `changedLineCount`, which leaves
generated files out. `classRules` overrides `DEFAULT_CLASS_RULES`.

A task with no merged PR gets `prClass: null, touches: [], changedLines: 0`. A merged PR missing
from the map gives all three null and the `pr-diff-missing` flag, since a partial diff would read
short. A `truncated` diff (GitHub's 3,000-file cap) gives `changedLines: null` and is classified
by file count. Without `prDiffs` rows carry none of the three keys.

`listMergedPrRefs(db, since?)` lists the miner index's merged PR refs, sorted, for a backfill to
fetch; `parsePrRef(ref)` reads the repo and number back out of one.

### seatContext

`seatContext(db, { window, sessions })` measures how full each standing seat's context runs.
The caller names each seat and passes its session ids (`{ name, sessionIds }`); the function
does not detect seats. Per seat it returns `requests`, `p50`, `p90` and `max` of the context
per call, and `compactions: { auto, manual }` from the `compaction` table of those sessions alone.

A call's context is input plus cache read plus cache write tokens. Sidechain requests and
`<synthetic>` records are left out, and a request copied into a second transcript counts once.
A percentile is `v[floor(n * q)]` of the sorted values, the method of the `ctx.py` script it
replaces, so its p90 is the upper of two neighbours rather than an interpolation.
The miner exposes it as `titan-miner seat-context --since 7d --seat name=id,id [--p90-max N]
[--auto-max N]`, which prints one line per seat ending in `PASS` or `FAIL <reason>` and exits 1
on any failure.

### Coordinator duty meter

`mergeCopies(copies, options)` splits a coordinator seat's spend by duty: merges, CI watching,
briefing, pacing, no-op ticks and so on. Each copy is one transcript file: its `seat`,
`sessionId`, byte `size`, its pool's window start `lo` and the raw JSONL `lines`. Pass `lines`
as an iterable, so a large file streams. The meter reads raw lines rather than the graph,
because the rules need tool inputs the graph does not keep, such as a `chat_send` recipient or
a resume message. `seatOf(lines, seats)` names a file's seat from its `as seat <seat>` boot
prompt or its `chat_register` call.

- **Calls and turns.** A call is an assistant message id with usage; `<synthetic>` is dropped.
  A turn runs from one prompt that is not a tool result to the next. Sidechain records are skipped.
- **Copies.** The copies of a session run largest first, and a message id is priced only the
  first time it is seen. A turn counts only if it holds a newly priced call.
- **Window.** A call counts when `lo <= ts < hi`. A bound with no offset is UTC.
- **Triggers and outcomes.** Each turn gets a trigger, such as `cron-heartbeat`, `boot` or
  `peer-seat msg`, from its prompt prefix. `ops` names the operator sessions. Its outcome is the
  first of `dispatch`, `merge`, `retire`, `task`, `peer-reply`, `file-write` and `teleport`
  that its tools hit, or `NO-OP`.
- **Duties.** `rules` is `TP1550_RULES` (the 2026-10-04 baseline) or `V3_RULES` (2026-10-09). In
  both, the first matching rule wins, and `owners` holds the recipient prefixes that count as
  owner communication. Every call of a NO-OP turn becomes `noop:<trigger>`, unless the trigger
  is `boot`; reads in a boot turn count as handoff. An unclassified call inherits a duty: with
  `inherit: "nearest"` from the nearest earlier classified call, and with `"dominant"` from the
  turn's highest-dollar duty.
- **Pricing.** Calls go through `priceRequest`. A model with no price row costs 0 and is counted
  in `inputs.unpriced`. A cache write with no 5m/1h split prices at
  `SPLITLESS_CACHE_WRITE_TTL` (5m); `splitlessCacheWrite: "1h"` reprices it for comparison.

`dutyTable(result, { window, seats, rules, mergedPrs })` totals the result for each duty: calls,
USD, share, $ per merged PR, kind (`det`, `judge`, `half`, `handoff` or `incident`), its TP-1550
report group, and dollars per seat. It also lists turns, NO-OP turns and dollars per trigger,
and validates against `coordDutyTableSchema`.

## What it deliberately does not do

It does not open a transcript, a log or the network, it never writes the graph, and it does
not fetch live prices. The timeline takes observations a caller already read, and the
operations reports take lines, rows and API results the caller read.
`PRICE_TABLE` is a checked-in constant fitted against 392 `cost-state` rows, and
`PRICE_TABLE_VERSION` exists so a report can say which fit produced its numbers.

It does not decide what a session cost **you**. These are list prices; the accounts behind
the audit run on subscription plans. Relative rankings hold, the absolute figure is not a
bill.

## Gotchas

**Fable's cache read is 0.025 of its input rate, not 0.1.** Every other model in the table
reads at a tenth of input. Reading fable the same way is what cost the audit $1,700, and
`fable cache read is 0.025 of input` pins the ratio by name.

**An unknown model returns `priced: false` and zero cost.** There is no default price row.
A default silently bills a new model at an old model's rate, which is worse than a visible
hole; callers are expected to surface `unpricedModels`.

**The origin row beats `startType`.** Agent-chat workers run `claude -p`, so they report
`start_type = "sdk-cli"` exactly like a headless miner. Only the origin row separates them.
A depth-0 origin is the human's own pane, including one that was adopted or inherited.

**AskUserQuestion answers count as `human`.** The report's `human` wake cause holds both
`human_typed` and `ask_user_answer`, with the two visible under `parts`. The 2026-09-20
audit called this its largest interpretive choice ($535); the human settled it this way.
Mid-loop deliveries are counted separately inside every wake cause, because the audit
attributed them to the surrounding tool result.

**Initiative prefers a task edge over the cwd.** A session with a `ran` edge to a task whose
`initiative` is set reports that initiative. Otherwise the `cf_analyze.py` cwd rule gives
`repo:<name>`, `active-work:<name>`, `ac-fork(tmp)` or `other:<basename>`.

**The report prices from the graph's `price` table, not `PRICE_TABLE`.** A graph with no price
rows reports every request as unpriced, and the footer says which table version priced it.

**Roles and episodes are heuristic version 1, and provisional.** A human session is
`coordinator` or `adhoc`. A worker is `worker:<role>`, its spawn profile mapped by the worker
forensics report's table (`PROFILE_ROLES`), with one overlay: a worker living 12 hours or more
that served 2 or more assignments is `worker:standing_peer`. An unmapped profile is
`worker:unknown`; the report's behaviour fallback is not ported.

**Two episode heuristics, on purpose.** `buildEpisodes(input, heuristic)` is pure.
`worker-v1` segments by assignment: it opens at the brief, at a `channel_message` arriving
after a `status_report` in the current episode (channel messages within 10 minutes of the
previous one cluster), and after an idle gap of 30 minutes. It records the first deliverable
and the first status report separately, because a commit fires early in an implementer's
life. `coordinator-v1` segments by work phase: idle gap, PR merge (one per 15 requests),
spawn wave complete, wrap or task done, and a context drop over 20k, with no episode shorter
than 8 requests. `writeEpisodes(graph, sessionIds)` picks the heuristic by session class
(headless sessions get none) and writes through session-graph's `replaceEpisodes`.
`staleEpisodeSessions(db, ids?)` lists the sessions it would change, newest last request
first: their last main-thread request runs past the stored episodes of their heuristic, or none
are stored. It picks the heuristic through the same step as `writeEpisodes`, so a refresh loop
never segments a session it then still reports stale.

**Episodes order by timestamp, transcript id, and byte offset.** `readEpisodeInput(db,
sessionId, spawned)` returns main-thread requests with their `transcriptId`, because a
session resumed into a second transcript restarts its byte offsets. Each episode row records
`startTranscriptId` and `endTranscriptId` (session-graph migration 6). The query ranks only
the copies of request ids that session holds, so reading one session no longer ranks the
whole graph.

**Only assignment episodes count toward standing peer.** An idle-gap episode is the same
assignment resumed, so a worker idle for 13 hours with one brief stays what it was spawned as.

**The report reads stored episodes.** `byEpisodeCount` and the standing-peer overlay read the
`episode` table, so run `writeEpisodes` first; a session never segmented lands under `none`.

**A tool call belongs to the request that issued it.** `readRequestToolCalls` gives each call
to the latest request at or before it in its transcript, then keeps only requests in
`request_dedup`, so a fan-out copy's calls drop out with it. The `context_contribution` view
maps a block the other way, to the request it feeds. Seat-specific action rules (a seat's
journal files or scorer scripts) are passed as `actionRules`; the package keeps generic ones.

**The timeline prices every cache write at the 5m rate.** Normalized usage carries one cache
write count with no 5m and 1h split, so a session that wrote 1h caches under-reads. Use
`costReport` for a figure that must match the audit.

**A turn's `origin` is read from the head of its opening text.** A typed prompt that the
harness prefixed with a reminder block reads as `injected`, not `prompt`.

**A snapshot-only source has token totals, no points and no cost.** A source that reports
running totals instead of per-request usage gets `tokens.basis: "snapshot"`, an empty `points`
list and `totals.requests: null`. Nothing is priced, so `totals.costUsd` and every turn's
`costUsd` are 0. Check `basis` before showing a cost.

**A call that never returned does not cover a gap.** Only a tool call with a result counts as
work in flight. Quiet time after a call the session abandoned is still an idle gap.

**`bandOf` returns `null`, not a fallback label**, for a value no band covers. A negative
gap means clock skew upstream and should be reported rather than bucketed.

## Where it came from

New for TP-263, under the session-mining audit epic TP-256. The price table, the
classification rule order and the band edges are ports of `cf_analyze.py` from the
2026-09-20 cost forensics run, with that script's two inferred-spawn rules dropped (they
fired on zero sessions) and its sonnet default price removed. It also absorbs the package
scaffold TP-239 asked for. The cost report and its renderer are TP-272. Roles and both episode heuristics are TP-273, moved
in from the worker and coordinator forensics reports and `wf_analyze.py` / `co_analyze.py`.

The session timeline is TP-843. It replaces the precompute and binary-search helpers of an
earlier dashboard, and a timeline regex behind them that read clock times with no date.


### Pricing compatibility

Existing pricing exports re-export `@titan-design/agent-protocol/pricing`, which owns the unchanged catalog and accounting functions. Callers retain their existing input and output types. This extraction changes neither prices nor stored costs; native account and harness behavior is unaffected.

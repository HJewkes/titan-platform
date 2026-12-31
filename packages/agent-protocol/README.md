# @titan-design/agent-protocol

Dependency-free identity and usage contracts shared by agent execution and session
readers (TP-44). The `./trace`, `./worker-facts` and `./wire` subpaths add zod schemas and need `zod` as an optional peer. This package neither launches a harness nor reads its logs.

`ConversationIdentity` names a native thread by harness, corpus namespace and native
ID. `conversationRef()` escapes each component into a `conversation:` reference;
`conversationItemRef()` additionally scopes a turn, call, item or response ID. Existing
`session:<id>` references are not rewritten: their compatibility mapping belongs to
session-graph's later migration.

Agent, execution, conversation and surface identities are separate. An agent may have
several conversations; an execution can begin before its conversation is known. A
surface's ownership indicates teardown authority, not liveness.

`UsageMeasurement` distinguishes idempotent per-response deltas from ordered snapshots
within a reset epoch. Null token fields and null cost mean unreported, never zero.
Input includes cache reads/writes, and output includes reasoning. Those counters are subsets. A reader must never add snapshots
to response deltas or add subset counters to input/output totals.

`foldUsage(measurements)` picks the measurements that describe distinct spend and
returns them with their `basis`. Deltas count once per `responseId`, the last report
winning. Any delta supersedes every snapshot. Without deltas it keeps the
highest-sequence snapshot per scope, scope ID and epoch (a tie goes to the later one),
and a conversation snapshot supersedes the other scopes in its epoch. It returns the
measurements unchanged; summing them, and what a null count means in a sum, stays
with the caller. An empty list folds to no measurements on a `snapshot` basis.

The lifecycle protocol records one invocation from durable preparation through terminal
evidence. Every transition carries an event ID and expected revision, while owner
generations and leases fence stale supervisors. `cancel_requested` records intent,
and a recovery keeps a requested cancellation, so an observed run after it stays
`cancel_requested`; `cancelled` requires observed terminal evidence, and `cancellation_unknown` remains an
absorbing honest outcome. `recovery_required` blocks automatic resubmission until a
reconciler supplies positive running, terminal, or retry-safe absence evidence.
The record keeps the caller's durable execution identity separate from an adapter's
own invocation identity, even when a failure occurs before a conversation is known.

`ended` is the terminal outcome for a process a supervisor saw exit without a harness
result. It carries nonempty `evidence` and an optional `exit` (`code` and `signal`, each
nullable). It never implies success. `TERMINAL_EXECUTION_PHASES` is the single list of
terminal phases; consumers derive from it rather than copying it.
`observe_launched` records the `runnerRef` and `surface` of a launch before the harness
confirms it is running. It is allowed only from `dispatching`, and it leaves the phase
unchanged. A later `observe_running` must agree with both values.

A target is one of four kinds. `fresh` may carry `pinnedNativeId`, in which case `prepare`
records the conversation up front and any other observed ID is refused. `resume` continues
a known conversation. `fork` names a `parent`; the new conversation must fall in the fork's
`namespace` and differ from the parent. `handoff` carries a `HandoffIdentity` (`handoffId`,
`lineageId`, a `generation` of at least 2, the `predecessor`, and the brief as a `ref`,
lowercase `sha256` and `bytes`, never the text). The successor's agent must differ from the
predecessor's, and its conversation from the predecessor's. The predecessor conversation is
checked for shape only, so a handoff may cross harnesses.

`prepare` may carry `correlations`, a map of namespaced keys to strings that no later
transition can change. The record stores a frozen copy.

| Aspect | Rule |
|---|---|
| Key form | `<prefix>.<name>` matching `CORRELATION_KEY_PATTERN`; an unprefixed key is invalid |
| Limits | at most 32 keys; each value a nonempty string of at most 512 characters |
| `broker.*` | reserved for broker facts (requester, callerClass, depth, config_dir, backfilled) |
| `agent-thread.*` | reserved; `agent-thread.thread` holds the thread ID |
| Caller data | any other prefix names its system, for example `relay.run`, `relay.item`, `health.item` |
| Lookup | exact `(key, value)` match, done by the ledger |

`RESERVED_CORRELATION_PREFIXES` lists the reserved prefixes. The reducer cannot know who
wrote a key, so each reserved prefix's producer enforces that only it writes there.
`correlationKey(prefix, name)` builds and checks a key.

`reduceExecutionTransition(current, transition, options)` takes an optional
`fencing` mode. The default, `{ kind: "execution" }`, fences each row by its own owner
lease. `{ kind: "supervisor", lease }` fences by one supervisor-wide lease that the ledger
reads inside its atomic operation. A fenced transition then needs its fence to equal the
lease, the lease to outlive `occurredAt`, the row to belong to the same supervisor, and the
row's generation to be no newer than the lease's. Each accepted write stamps the lease onto
the row, so a restarted supervisor adopts its rows without per-row events. `prepare` must
name the lease as owner, and `claim_owner`, `renew_owner` and `release_owner` are refused.

`reduceExecutionTransition()` is the dependency-free state machine used by durable
ledgers. Persistence, wall-clock enforcement, process supervision, and transcript
indexing remain outside this package.

## Trace schemas

The `@titan-design/agent-protocol/trace` subpath (TP-390) defines `titan.trace/v1`, one
record set for a factory run. It needs `zod` 4 as a peer, which is optional for root-entry
consumers. The root entry never imports it, and it has no `node:` import, so it runs in
Workers.

A trace is a projection of state that is already durable (workflow runs, hitl gates, the
execution ledger, transcripts), not a new store. Every id is a pure function of source ids,
so re-projecting a run yields the same records and a consumer can upsert by `id`.

| Kind | One record per | Id |
|---|---|---|
| `run` | workflow run | `WorkflowRun.id` |
| `attempt` | step, iteration and attempt | `workflowStepRequestKey`, matched by `ATTEMPT_ID_PATTERN` |
| `call` | model response or tool call in a transcript | `conversationItemRef` of the call or response |
| `gate` | human gate (`gateKind: "human"`) or policy decision (`"policy"`) | `gateIdFor` / `assistedGateId` (both `@titan-design/workflow`; the latter internal), or `policyGateId(attemptId, table, rowId)` |
| `artifact` | commit, pull request or file version (`artifactKind`) | `commitRef(repo, sha)`, `pr:<repo>#<n>`, `file:<repo>/<path>@<sha>` |
| `cost` | usage measurement | `costId(conversation, measurement)` |

Every record carries `schema`, `kind`, `id`, `runId` and `at`; the four step-level kinds add
an optional `attemptId`. Enums derive from the existing tuples (`phase` is
`EXECUTION_PHASES`), `cost.measurement` is a `UsageMeasurement` unchanged, and
`TranscriptSpan` (`sourceId`, `byteOffset`, `byteLength`, `contentHash`) accepts
session-read's `SourceLineEvidence` as is. Prompts, outputs and payloads appear only as
SHA-256 digests.

`parseTraceRecord` is the producer parse and rejects unknown keys. `parseTraceRecordLoose`
is the consumer parse: it keeps unknown keys and returns an unknown `kind` or
`artifactKind` as `{ kind: "unknown", value }`. A known kind must still be valid in both.

`TRACE_FIELD_PRIVACY` classifies every leaf field of every kind as `export`, `digest`,
`public` (kept only for repos listed as public), `local` (dropped), `mcp-local` (tool names
of MCP servers) or `actor` (`agent:` actors digested). `redactTraceRecord(record, {
publicRepos, key })` applies it and resolves to a plain object. Digests are
`hmac-sha256:<hex>`, an HMAC-SHA-256 via Web Crypto keyed by the required per-export `key`:
equal values join within an export, and without the key a low-entropy value such as a line
number or PR number can't be recovered by hashing guesses. Keep the key out of the export;
reuse it only for exports meant to join. An empty key is an error. Exports made with the
old unkeyed `sha256:` digests do not join new keyed `hmac-sha256:` ones. Correlation keys
survive redaction and their values do not.

Fixtures for a synthetic documentation run ship in the package under
`fixtures/trace/v1/`: `doc-run.jsonl` holds all 17 records in order, and one JSON file per
kind holds the same records split by kind.

## Worker facts

The `@titan-design/agent-protocol/worker-facts` subpath (TP-1712) exports `WorkerFactsSchema` and
the `WorkerFacts` type: what a spawned worker's completion carries. It holds the agent name,
profile, spawner and exit facts (`code`, `signal`, `inferred`), plus, when known, the task id,
the last Status or Verdict (`report`: message id, kind, text of at most 2,000 characters), the
PR (`{ repo: "owner/name", number }`), `tokens` and `costUsd`. A no-report exit is valid and
carries the exit facts only. The producer truncates the report; the schema rejects one over the
cap. It is a subpath, like `./trace`, so the root entry stays free of zod.

## Agent-chat wire

The `@titan-design/agent-protocol/wire` subpath (TP-643) holds zod schemas and types for
agent-chat's dispatch frames: the `spawn`, `resume`, `retire`, `agents` and `surface`
requests, their `spawn_result`, `agents_result` and `switch_result` replies, and the
`AgentProfile`, `RemoteProfile`, `RemoteLaunch` and `AgentRecord` records they carry. It
matches agent-chat's `src/protocol.ts` and `src/agents/types.ts` as of 2026-10-28. Like
`./trace`, it needs `zod` as a peer, and the root entry never imports it.

Each schema is written once and its type derived from it. The exported `*Schema` constants
parse loosely: a key the contract does not name survives at every depth, so a reader one
release behind forwards a newer peer's frame intact, while the derived types drop the catch-all
index signature. `buildRequestSchemas("exact")` and `buildResultSchemas("exact")` build the
same schemas refusing unnamed keys; a consumer's golden test parses its captured frames with
them to catch drift. `RemoteProfileSchema` refuses `env`, `mcpServers` and `warnings` even
loosely, since that type exists so none of them crosses to a remote host. Parsing a frame
grants no launch, account or permission authority; those stay broker checks.

These are legacy projections of agent-chat's vocabulary, not neutral contracts:

| Wire | Canonical |
|---|---|
| `AgentRecord.agentId` | root `AgentIdentity.agentId`; the wire record is named apart so the two never clash |
| `sessionId`, `resumeSession` | `ConversationIdentity.nativeId`, harness `claude` |
| `configDir`, `account` | `HarnessAccountRef` in `./harness`, resolved by the host, never by this package |
| `AgentProfile.model`, `effort` | `HarnessModelIntent` |
| `SpawnResult` (`ok: false` with `code`) | `HarnessDispatchReceipt` `refused` |
| `AgentLifecycle` | a roster state, not an `ExecutionPhase` |

The MCP argument schemas for `agent_spawn`, `agent_resume`, `agent_surface`, `agent_list` and
`agent_profiles` (`AgentSpawnArgsSchema` and so on) are plain objects in the snake_case a model
types, so a key a tool does not name is stripped, where a socket frame keeps it. They carry no
`.describe()` text. That help is written for the product's models and changes often, so the product
adds it with `.extend()`. `requiredString`, `nonBlank`, `oneOf` and `isWorkRole` keep the refusal
wording callers already match on.

Synthetic fixtures ship under `fixtures/wire/v1/`. `socket-frames.json` and `records.json` hold
one fully populated value of each frame and record, and `mcp-args.json` one call to each tool.
All of them parse under the exact schemas.

`SURFACE_NAMES` is owned by `@titan-design/agent-surface`, a tier above; the wire keeps a copy
and agent-surface's test pins the two equal.

## Harness execution contracts

Import @titan-design/agent-protocol/harness for SDK-free execution targets,
capability and limit assessments, bounded-run progress, results and failures.
Harness IDs are open strings; BoundedRunBase<H> carries the same harness type
through its progress callback. Conversation identity retains its harness,
namespace and native ID. Unsupported and unverified assessments remain explicit.

Native request options and execution stay in agent. Its existing exports keep
the legacy Claude/Codex defaults through compatibility aliases. This is the
execution-contract checkpoint of TP-3426 (TP-3372 S01); account, pricing, policy and bus adapters and later consumer migration remain unfinished. TP-643 wire schemas are separate.

The same subpath now exports the existing transcript source, semantic observation,
locator, decoder and continuation DTOs. These declarations moved from session-read;
its old import paths remain compatible. Parsing, discovery, text reads and identity
helpers still run in session-read. Shared source DTOs do not register a new decoder
or imply that a native format is supported.

### Source port contracts

The harness subpath also exports HarnessSourcePort, HarnessSourceCapabilities,
HarnessSourceQuery and HarnessSourceLookup. Roots and account selection belong
to the injected adapter; callers supply scoped conversation identity and an
optional cwd hint. Found lookups contain one or more physical sources.
Not-written lookups retain one or more expected paths; unavailable lookups carry
a reason. An empty discovery result does not establish not-written evidence.

Read operations keep the existing observation continuation callback and semantic
text locator signatures. Null text stays unavailable, and unknown observations
remain unknown. Required unsupported/unverified operations must refuse before
invocation. Semantic finality remains unverified until decoder semantics are
qualified: this port adds no classifier, adapter or claim that EOF, a native turn
completion or the last assistant message proves session completion.

This is another partial TP-3426 S01 checkpoint. It changes no existing source
discovery, default account, billing, native execution, policy or bus behavior.

### Execution service port

`HarnessExecutionPort<H>` accepts a bounded `HarnessExecutionRequest<H, T>` and
returns the existing run result. Its harness parameter is open: a third adapter
can implement the port without extending a core vendor union. `HARNESS_CONTRACT_VERSION`
is the interface version, independent of any native executable version.

`HarnessExecutionBinding` carries the selected profile, host/account/billing-pool
references, model intent and policy revision. Producers persist that binding for
resume; fallback selects a new execution. These are structural TypeScript metadata
and intent, without runtime validation, authenticated identity or permission grants.
Keep native homes, credentials and SDK options inside the adapter. For structured
output, the adapter validates the returned unknown value with the supplied parser;
its JSON schema is an optional native constraint, not proof of valid output.

`HarnessDispatchReceipt` distinguishes accepted, running and refused dispatches.
Accepted or running receipts cannot stand in for completed results. Neither receipt
nor an adapter capability assessment establishes broker delivery, cancellation,
process reattachment or other native runtime evidence.

The fixture adapter only demonstrates observable in-process work, scoped resume and
output parsing. No native runtime is qualified by this port. Account/quota, policy and bus service ports remain unfinished; policy and bus capabilities stay
unavailable pending their enforcement and identity gates. Existing provider SDK
compatibility types and execution functions are unchanged by these declarations.

### Pricing service port

`HarnessPricingPort<H>` quotes one existing `UsageMeasurement` at an explicit
event time in epoch milliseconds. Its adapter supplies a reported cost, a catalog
estimate, or an explicit unpriced reason. A catalog estimate identifies the provider,
model, effective date, catalog version and matching/accounting policy versions.
Reported costs have their own source evidence and do not require a matching catalog.
An actual reported zero remains distinct from unavailable pricing.

These structural contracts provide no price table, matching algorithm, calculation,
validation or usage aggregation. The adapter owns those behaviors. The fixture uses
a synthetic flat request charge to exercise the injected service; it does not qualify
existing provider arithmetic. The later shared pricing extraction must preserve
Claude cache TTL/long-prompt behavior and Codex inclusive cached/reasoning subsets,
with unknown costs explicit and existing compatibility results preserved.


## Shared pricing engines

The pure `@titan-design/agent-protocol/pricing` subpath owns the dated Claude price table, `findPrice`, `priceRequest`, and the supplied-row Codex `priceCodexUsage`/`validateCodexPrices` policies. Existing session-analytics and agent entrypoints re-export these implementations. The table stays at version 4; this extraction changes no rates, matching rules, arithmetic, stored costs or account configuration.

Claude request pricing retains explicit 5-minute/1-hour cache writes, total-only fallback and the strict long-prompt threshold. Its compatibility result uses `priced: false` with zero components for an unknown model; callers must preserve that flag. Codex input includes cached input and output includes reasoning: subsets are not charged twice. Missing required counters leave cost null, and existing reported/estimated costs are retained. Supplied Codex rate rows are policy, with no runtime price fetch or built-in rate assumptions.

These engines retain the rich legacy input contract. A harness-neutral usage quote also needs evidence for any known cache-write TTL split; a single total cannot reconstruct it. Shared account/harness composition, neutral quote integration, SQL projection generation and published consumer adoption remain separate work.

### Pricing evidence context

`HarnessPricingPort.quote` accepts an optional readonly `HarnessPricingContext` carrying the existing normalized `CacheWriteSplit`. Forward the split from the same usage observation to preserve known 5-minute and 1-hour write evidence; a total alone cannot reconstruct it. Existing two-argument callers and implementations remain valid. Total-only legacy fallback belongs to the selected accounting policy, rather than a new promise that missing data is zero.

An existing source-provided estimate keeps estimate kind and the current normalized record source through the `existing_estimate` basis. This does not reconstruct or attest its original catalog. Existing reported or estimated costs, including zero, precede model/counter/event-time availability checks; only a new catalog computation needs those inputs. New catalog estimates still require dated catalog and matching/accounting revision metadata. These are structural contracts and a synthetic adapter proof over the shared pure arithmetic, without native account, policy, billing-reservation or quote-adapter qualification.

## Pure Codex pricing service

`createCodexPricingPort({ prices, catalog })` from `@titan-design/agent-protocol/pricing` binds a caller-supplied dated rate table and catalog/policy references. It copies and freezes these inputs; the package supplies no Codex rates or catalog identity. Quotes reuse the existing exact-model/date selection and inclusive-token calculation. The selected row supplies model/effective date evidence; caller references are descriptive policy metadata, not authenticated native evidence.

A valid existing reported or estimated cost takes precedence over catalog matching, including when model, counts or event time are unavailable. Invalid known USD (negative/nonfinite) or cost kind throws `TypeError`. When computing a new estimate, missing/invalid required counts, nonfinite event time, no matching row or nonfinite computed USD yield `unpriced`; known zero remains priced. `priceCodexUsage` retains its legacy behavior.

Pricing does not authorize execution, account access, policy/bus activation or native billing selection.

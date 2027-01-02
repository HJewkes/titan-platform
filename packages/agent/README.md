# @titan-design/agent

Run one headless Claude Code session and get back either a typed answer or a
typed failure. A thin wrapper over the Claude Agent SDK's `query()` that adds the
three things a production caller always has to add itself: a scrubbed child
environment, mandatory circuit breakers, and a failure taxonomy you can branch on.

Tier 1 of the titan-platform DAG (TP-11). Depends on `@titan-design/agent-protocol`,
`@titan-design/agent-lifecycle`, and `@anthropic-ai/claude-agent-sdk`; `zod` is a peer (v4).

## Run an agent

```ts
import { z } from "zod";
import { runAgent } from "@titan-design/agent";

const result = await runAgent({
  prompt: "Summarise the failing tests in this repo.",
  cwd: "/path/to/worktree",
  maxTurns: 12,
  maxBudgetUsd: 2,
  outputSchema: z.object({ failing: z.array(z.string()), likelyCause: z.string() }),
});

if (result.ok) {
  console.log(result.output.likelyCause, result.usage.totalCostUsd);
} else if (result.failure.kind === "rate_limited") {
  scheduleRetry(result.failure.retryAt);
}
```

`runAgent` never throws for anything the agent does. The only throws are caller
mistakes caught before the session starts: a missing or non-positive budget.

## Budgets are required, not defaulted

The SDK leaves `maxTurns` and `maxBudgetUsd` unlimited. Rather than pick a
default nobody would notice was wrong, both are required fields on
`AgentRunConfig` and `runAgent` throws a `TypeError` before it calls `query()`
if either is missing, zero, negative, or not finite.

## The environment scrub

`prepareEnv(env, { allowApiKeyBilling })` copies the environment and hands the
result to `options.env`. It never mutates its argument and never reads
`process.env` except as the default first argument.

| Variable | Action | Why |
|---|---|---|
| `CLAUDECODE`, `CLAUDE_CODE_SSE_PORT`, `CLAUDE_CODE_ENTRYPOINT` | strip | a child CLI that inherits these refuses to start inside a parent session |
| every other `CLAUDE_CODE_*` (e.g. `CLAUDE_CODE_EXECPATH`) | strip | describes the parent session and confuses the child's config inference |
| `CLAUDE_CODE_OAUTH_TOKEN` | keep | the subscription credential |
| `CLAUDE_CODE_USE_BEDROCK` / `_VERTEX` / `_FOUNDRY` | keep | a deliberate provider choice |
| `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` | keep | a deliberate opt-out |
| `CLAUDE_CODE_REMOTE` | keep | the only switch that stops the CLI's subagent warmup in a headless `claude -p` run |
| `CLAUDE_CODE_MAX_RETRIES` | keep, default `3` | the built-in default of 10 turns an outage into a long silent hang |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` | strip unless `allowApiKeyBilling` | either one silently outranks the OAuth token and bills the API account |
| `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` (both cases) | strip | leak from the parent shell and re-route the child's API traffic |
| everything else | keep | ordinary process environment |

Two guards sit either side of the run. `assertAuthEnvOk` is the pre-flight: it
refuses to start when the OAuth token is missing, or when a metered credential
survived the scrub. The claude-print harness passes `requireOAuthToken: false`,
because the CLI's keychain login is its credential; the metered-credential check
still applies. The post-flight reads `apiKeySource` off the first
`system/init` message and ends the run as `auth_misconfigured` if it names the
env API-key path. That check is a **blacklist**, not a whitelist: the SDK's
`ApiKeySource` union grows over time, and an unknown new member is far more
likely to be another benign route than a billing one.

## Failures

One `kind` per recovery strategy:

| kind | Means |
|---|---|
| `rate_limited` | usage or burst limit; carries `retryAt` when the stream or the message said when |
| `budget_exceeded` | `maxBudgetUsd` was reached |
| `max_turns` | `maxTurns` was reached |
| `schema_invalid` | the SDK exhausted its structured-output retries, or the answer failed the caller's zod schema |
| `refusal` | the model declined |
| `auth_misconfigured` | the pre-flight or the `apiKeySource` check failed |
| `runtime_error` | anything else, including a dead subprocess |
| `aborted` | the caller's `AbortSignal` fired |
| `inactivity_timeout` | no message arrived for `inactivityTimeoutMs` (default 600 000) |

`classifyResult(resultMessage, options?)` is exported so a product can map a
result message it captured itself.

## Structured output

Pass `outputSchema` and the SDK is asked for `outputFormat: { type: "json_schema" }`.
The SDK validates and retries on its own; this package re-parses
`structured_output` with the same zod schema so the value you receive is the one
TypeScript promises. `result.output` is the final assistant text when no schema
was given.

## Cost

`result.usage` is `{ totalCostUsd, modelUsage, turns, durationMs }`. These are
the SDK's **client-side estimates**, priced from a bundled table. Use them as a
budget signal, never as a billing statement. The SDK's cost fields are already
cumulative across a `query()` call, so this package reads the latest result
rather than summing; `modelUsage` is the fallback when a crash result arrives
with the total zeroed.

## Subagents and permissions

`agents`, `mcpServers`, `hooks`, `allowedTools`, `disallowedTools`, `model`,
`resumeSessionId` and `settingSources` pass straight through. So do `tools`,
the built-in tool set (`[]` runs with no tools, for a pure judgement call), and
`systemPrompt`, which replaces the Claude Code default prompt. Leaving either
unset keeps the SDK default. Two defaults are chosen for headless safety:

- `permissionMode` defaults to `"dontAsk"`, so nothing runs that was not
  pre-approved.
- `settingSources` defaults to `[]`, so no CLAUDE.md, settings file, or
  `.mcp.json` is picked up off the filesystem unless you ask for it.

**Gotcha:** a subagent *inherits* `bypassPermissions`, `acceptEdits` and `auto`
from the parent and cannot narrow them per-subagent. A parent running wide open
gives every subagent that same reach regardless of what its `AgentDefinition`
says. Prefer `allowedTools` wildcards over a permissive mode.

This package runs one session. It does not pool, schedule, or retry; that
belongs to the workflow tier.

## The claude-print harness

`harness: "claude-print"` makes `runAgent` spawn the `claude` CLI in print mode
instead of calling the SDK. Use it for one-turn structured answers, such as a
triage or judgement step, on a machine where the CLI is already logged in. The
CLI's own keychain login is the credential, so `CLAUDE_CODE_OAUTH_TOKEN` is not
required. `harness` defaults to `"claude-code"`, and the SDK path is unchanged.

```ts
const result = await runAgent({
  harness: "claude-print",
  model: "sonnet",
  prompt: "Is this diff a refactor? Answer as JSON.",
  outputSchema: z.object({ refactor: z.boolean() }),
  cwd: process.cwd(),
  maxTurns: 1,
  maxBudgetUsd: 0.5,
});
```

| Aspect | claude-print behaviour |
|---|---|
| Binary | `CLAUDE_BIN`, else the first executable file named `claude` on the scrubbed env's `PATH`; never a shell function or alias |
| Fixed flags | `-p --output-format json --tools "" --strict-mcp-config --mcp-config '{"mcpServers":{}}' --setting-sources "" --max-budget-usd <maxBudgetUsd>` |
| `maxTurns` | `--max-turns <maxTurns>`, raised to at least 2 when `outputSchema` is set, because the CLI can need a second turn to emit the structured answer |
| Prompt | written to stdin, so large prompts avoid the argv size cap |
| `model` | `--model <model>` |
| `systemPrompt` | `--system-prompt <text>`, which replaces the default Claude Code prompt |
| `outputSchema` | `--json-schema <schema>` without the `$schema` header, which the CLI rejects; `structured_output` is then re-parsed with the zod schema and a mismatch is `schema_invalid` |
| `inactivityTimeoutMs` | a wall deadline, because JSON output arrives only at the end; SIGTERM to the process group, then SIGKILL after `CLAUDE_PRINT_KILL_GRACE_MS` |
| `signal` | kills the process group the same way and returns `aborted` |
| `allowApiKeyBilling` | same scrub as the SDK path: `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are stripped unless it is set |
| Result | the JSON result has the SDK result-message shape, so `classifyResult` and `usageFromResult` apply unchanged; `onMessage` receives that one message |
| `init` | only `model` is known, taken from `modelUsage`; the JSON output carries no init message, so there is no `apiKeySource` post-flight |
| Logged-out CLI | an error result that says to log in becomes `auth_misconfigured` |
| `error_max_turns` | `runtime_error`, which callers such as the workflow `agentRunner` treat as retryable; with no tools the cap is hit only on a structured-output retry, which a fresh call usually clears |
| Rejected options | `tools` (other than `[]`), `allowedTools`, `disallowedTools`, `permissionMode`, `resumeSessionId`, `agents`, `mcpServers`, `hooks` and a non-empty `settingSources` throw a `TypeError` before anything spawns |

`claudePrintCapabilities()` reports the same limits in the shared capability
vocabulary: fresh runs, structured output, external cancellation and token
reporting are supported; resume, tools and every interactive capability are not.
There is no `HarnessAdapter<"claude-print">` yet, so `dispatchHarnessRun` and the
durable dispatcher cannot use it; claude-print is selectable only through `runAgent`.
Without `systemPrompt` the default Claude Code prompt costs about 7,600 input
tokens per call. A short `systemPrompt` brings that down to about 1,000.

### File mentions are escaped

`claude -p` replaces a mention such as `@/abs/path` or `@notes.txt` in the prompt with
that file's contents, even with every tool off. The harness therefore sends each `@` that
could start a mention as U+FF20, the full-width at sign. Email addresses are untouched, and
so is `systemPrompt`, which the CLI does not expand. U+FF20 in the reply becomes `@` again
before the schema parse, unless the prompt already held one. `onMessage` and a failure's
`raw` carry the CLI's message as it came. There is no way to turn this off: put a file's
text in the prompt when the model should read it.

`maxInputTokens` fails a call whose fresh, cache-read and cache-creation input tokens add up
to more than the limit, as a `runtime_error` with its `usage`. It fails the same way when the
CLI did not report all three counts for every model. It is checked after the call, so it
detects unexpected input and does not prevent the spend. Leave room for the second turn a
schema call can take. The SDK harness throws a `TypeError` when given it.

Neither covers the Agent SDK path (`harness: "claude-code"`) or code that starts its own
`claude -p`, as the evals bench does for its agent arms.

`usage.input_tokens` in the CLI's JSON result counts only the non-cached input
tokens. A live triage run saw `input_tokens: 2` beside 2,100 to 37,000
`cache_creation_input_tokens` per call. `modelUsage` splits input the same way.
Read the cache fields, or use `totalCostUsd`, when judging what a call cost.

## Judge harness

`createJudgeHarness(config, deps?)` returns one function that asks a model for a single
answer, schema-bound or plain text, on either runtime. `JudgeConfigSchema` parses the config: `provider`
(`claude-print` or `codex`), `model`, and optional `reasoning_effort`, `max_budget_usd`,
`wall_time_s` and `executable_path`. Keep it in a file, so that swapping the judge is a
config change.

```ts
const judge = createJudgeHarness(JudgeConfigSchema.parse({ provider: "claude-print", model: "haiku" }));
const reply = await judge({ prompt, schema: z.object({ pass: z.boolean() }) });
if (reply.ok) console.log(reply.output.pass, reply.usd);
```

| Call field | claude-print | codex |
|---|---|---|
| `system` | replaces the CLI's default prompt | sent as `developer_instructions`, on top of Codex's own; not yet proven against a live Codex |
| no `schema` | the reply is the model's text | refused as `{ ok: false }` before anything runs |
| `maxInputTokens` | checked after the call, as above | checked after the call against the reported input, cached tokens included |

Put your instructions in `system` and the text being judged in `prompt`. `system` is trusted
text and is sent as written. It skips the file-mention escape, because the `claude` CLI expands
mentions only in the prompt, so an `@` in your instructions reaches the model unchanged. Never
build `system` from untrusted text.

A failed run or an answer that misses the schema is `{ ok: false, reason }` with its spend.
A Codex judge is read-only, not tool-less, so run it from an empty `deps.cwd`. Its
`max_budget_usd` is not enforced; `wall_time_s` is its limit. `deps.namespace` names its
conversations and defaults to `"judge"`. `reasoning_effort` reaches Codex only.
`judgeIdentity` gives the fields that can change a verdict, for hashing into an eval version;
`judgeLabel` gives a short name.

## Explicit multi-harness contracts

`dispatchHarnessRun(request, adapter)` is the new, explicit contract for Claude
Code and Codex adapters. It does not replace or reroute `runAgent()`. Every request
has a discriminating `harness`, a fresh or resume target, and a required positive
finite `wallTimeMs`. Claude's Anthropic SDK fields live only under the
`claude-code` branch; Codex model, reasoning, sandbox, approval, and native JSON
Schema fields live only under the `codex` branch.

Optional limits name their unit (`usd`, `model_requests`, `agent_iterations`, or
`tokens`), scope (`execution` or `conversation`), and enforcement (`hard` or
`advisory`). These are not interchangeable: an agent iteration is not a model
request, and an estimated SDK dollar stop is not a hard financial cap.

Adapters supply a `HarnessCapabilityDescriptor` that marks every operation and
declared limit `supported`, `unsupported`, or `unverified`, with evidence or a
reason. Core declares no adapter capabilities itself. Before invoking an adapter,
the dispatcher checks the operation, resume identity, structured-output and
cancellation needs, caller requirements, mandatory hard execution deadline, and
all optional limits. Unsupported and unverified requirements return an
`unsupported_requirement` result with no adapter call.

Support for the hard `milliseconds` execution limit means the adapter can stop
the local execution at its deadline. It does not claim that a remote model request
has stopped unless the adapter separately reports verified cancellation support.
Normalized progress, results, usage measurements, execution identity, conversation
identity, and transcript source hints contain no harness-native event types.

## Supervised Codex exec adapter

`createCodexExecAdapter({ auth: "cached-cli" })` runs the installed `codex` on PATH
through `codex exec --json`; `executablePath` can select an explicit absolute path.
The caller must select a model and an
absolute working directory. Fresh runs persist a native thread; resumes always use
the supplied native thread ID and never `--last`. The adapter ignores user config,
strips API-key credentials from the child environment, accepts only the
noninteractive `never` approval policy, and leaves persistence enabled so
`@titan-design/session-read` can discover the rollout by thread ID and namespace.

The adapter requires Codex **>=0.162.1**, including newer versions without an allow-list.
Before every launch it checks `--version` and probes `exec --help`. Resumes also
probe `exec resume --help`: required flags come from the invoked subcommand,
while sandbox values come from `exec --help`, because both commands set
`sandbox_mode` through `--config`. Required capabilities follow the arguments
the adapter builds. Both help probes share the setup deadline. Missing or unrecognized
capabilities fail as `harness_mismatch` before starting a model; help is surface evidence, not sandbox or
policy enforcement proof. `MIN_CODEX_EXEC_VERSION` names the floor; deprecated
`SUPPORTED_CODEX_EXEC_VERSION` remains an alias for compatibility, not an exact pin.

Use exported `checkCodexAvailable({ executablePath?, env?, timeoutMs?, signal?,
resume?, sandbox?, requiredCapabilities? })` for model-free runtime availability.
It uses the same path rule and version/capability probes as the adapter: the
default `codex` is resolved through PATH by the version probe; explicit overrides
must be absolute. Success returns executablePath, versionOutput and inspection;
failure returns a categorized failure, including version-probe error context.
It starts no model and does not certify login or permission parity. The default
probe budget is five seconds, shared across version and command-help probes.

Managed callers must declare extra requirements using `requiredRuntimeCapabilities`,
including `mcp_config`, `tool_policy` and `rollout_rate_limits` for a bus-connected
profile. The default help probe cannot establish those semantics, so such requirements
are refused unless a trusted `inspectCapabilities` dependency supplies independent
evidence. Only explicit true satisfies a requirement. This runtime seam does not
implement an MCP configuration or permission-policy adapter, or enable a profile.
Never claim a CLI help flag or an account API schema proves rollout compatibility.

The mandatory wall deadline covers version/capability probes, temporary output-schema
setup, and the run itself. Timeout or
caller abort terminates the owned process group, then sends `SIGKILL` after the
configured grace period. JSONL output becomes normalized progress, conversation
identity, final text or locally validated structured output, and token usage with
Codex event provenance. Hard dollar, request, iteration, and token caps remain
unsupported and fail preflight before either version probing or process spawn.

A zero exit is successful only after Codex emits `turn.completed`. Its usage is a
turn snapshot: the adapter uses Codex's native turn ID when one is present and an
execution-correlated synthetic turn ID otherwise. It is never labeled as a
conversation total. If an abort or wall deadline stops the OS process without a
native terminal turn event, the result is `cancelled_unknown` and retains the
requested cause and process exit evidence. Temporary schema cleanup completes
before the terminal progress event, so cleanup failure cannot follow a reported
successful finish.

Turn usage carries `cost: null` unless the caller passes `prices` or `pricingService`.
`prices` is a dated table of
`CodexPriceRow` entries (`model`, `effectiveFrom` as a UTC `YYYY-MM-DD` date, and
input, cached-input and output rates in USD per million tokens). The adapter then
fills `cost: { usd, kind: "estimate" }` from the row for the run's model with the
latest `effectiveFrom` not after the time the turn completed, on both the
returned result and the live `usage` progress events. Pricing needs a pinned model:
the adapter already requires `native.model`, and that name must match a row. Cached input is billed at the cached
rate and the rest of input at the full rate; reasoning tokens are already inside
output. A model with no row in force keeps `cost: null`, so budgets see the cost as
unknown rather than zero. The package ships no rates: pricing is the product's
policy and a checked-in table would go stale. `createCodexExecAdapter` rejects a
negative or non-finite rate, a bad date, or a duplicate `(model, effectiveFrom)` row.
`priceCodexUsage(measurements, prices, atMs)` applies the same rule to any
measurements.

## Codex app-server client

`startCodexAppServer({ cwd, env, executablePath?, args? })` spawns `codex app-server`
(stdio JSON-RPC), runs the `initialize` handshake, and returns a client with
`threadStart`, `threadResume`, `turnStart` and `turnSteer`. Use it to keep one Codex
thread alive and feed it input: `turnSteer` adds input to the active turn at its next
sampling point without interrupting a running tool, and `turnStart` wakes an idle thread.

```ts
const server = await startCodexAppServer({ cwd, env });
const { threadId } = await server.threadStart({ cwd });
const { turnId } = await server.turnStart({ threadId, input: [{ type: "text", text: "go" }] });
try {
  await server.turnSteer({ threadId, expectedTurnId: turnId, input: [{ type: "text", text: "more" }] });
} catch (error) {
  if (!(error instanceof CodexSteerPreconditionError)) throw error;
  await server.turnStart({ threadId, input: [{ type: "text", text: "more" }] });
}
```

A steer that finds no active turn, or a different one, rejects with
`CodexSteerPreconditionError`; any other JSON-RPC error is a `CodexAppServerRpcError`.
`onEvent` reports `turn_started`, `turn_completed`, `thread_status` (`idle`, `active`
and the rest), every other notification as `notification`, and `exit`. When the child
exits, pending and later calls reject with `CodexAppServerExitedError`. The client
declines server requests such as approvals with a JSON-RPC error. Choose an approval
policy at `threadStart` that never asks.

## Launch identity and per-agent TMPDIR

A host that launches long-lived agents marks each launch's process tree and gives it a private
temp dir. These modules come from agent-chat, which still owns the policy around them: when to
reap, which roster rows count, and what to log.

- `AGENT_ID_ENV` and `LAUNCHER_PID_ENV` mark a launch. A process belongs to a launch only when
  both match, so a resumed agent's live successor is never mistaken for a finished launch's stray.
- `withoutLaunchIdentity(env)` and `clearLaunchIdentity(env)` drop the identity, any restart
  token and any launch's private temp dir. Run one before starting shared infrastructure from
  inside an agent; otherwise that infrastructure inherits the agent's identity.
- `ensureAgentTmpDir({ name, pid, root })` makes `<root>/ac-<name>-<pid>` with mode 0700, on
  Linux only. `root` is `/tmp`, `diskTmpRoot(home)` or `diskHarnessRoot(home)`. The dir is not
  made, and the function returns undefined, when the path is a symlink, is not a directory or
  belongs to another uid.
- `removeOwnTmpDir` runs at the launcher's exit. `sweepAgentTmpDirs` runs periodically and
  covers finished launches. Each removes only the exact path rebuilt from a validated name and
  pid, and keeps the dir while a process of the launch is alive or holds its cwd or an fd inside.
- `reapOwnLaunch(agentId, launcherPid, deps)` sends TERM and then KILL to the processes a
  finished launch left behind. It spares the caller, the caller's ancestors and daemons.

Path length: Linux caps a Unix socket path at 108 bytes. `<home>/.cache/agent-chat/tmp/ac-<name>-<pid>`
reaches about 80 bytes with a 32-character name, so a tool that opens a pipe under TMPDIR, as
tsx does, can exceed the cap and fail with `listen EINVAL`. The format stays fixed because
`isLaunchTmpDir` must recognise dirs made by older launchers; keep agent names short instead.

## Ending a run

Every run ends cleanly. The inactivity watchdog resets on each streamed message
and, like the caller's `AbortSignal`, ends the run through the SDK's
`abortController` and then `query.close()`, so no CLI subprocess is left behind.

## Bounded Claude adapter

`createClaudeCodeAdapter({ maxTurns, maxBudgetUsd, inactivityTimeoutMs?, deps? })`
wraps the existing `runAgent` in the common `HarnessAdapter<"claude-code">`
contract. Both native circuit breakers remain required. Every request also supplies
`wallTimeMs`; expiration aborts and closes the owned SDK query. A local stop cannot
prove that native execution was cancelled, so the durable dispatcher records an
unknown cancellation unless terminal evidence is available.

Fresh and resumed requests keep invocation identity separate from native session
identity. Native options, permission settings, MCP servers, schema validation, and
cached-auth handling flow through `runAgent`. Structured output remains validated
by the caller's Zod schema. SDK query usage is aggregated across its main, subagent, and internal model calls
into one turn-scoped snapshot with estimated cost. Multiple models yield a null
model label so their totals do not overwrite each other. Total input includes cache
reads and cache creation; those subset counters must not be added again.

The adapter does not translate SDK `maxTurns` into a generic model-request or
agent-iteration limit, or treat the SDK budget estimate as an exact monetary cap.
Generic optional limits remain unsupported until their semantics are verified.
A run that reaches the native `maxTurns` still reports `limit_exceeded` with unit
`agent_iterations`, the closest shared unit, so callers see a definite limit failure.
No process reattachment, visible terminal, or semantic-interrupt capability is
claimed by this wrapper. Legacy `runAgent` callers retain their existing API.

## Durable harness dispatch

`createDurableHarnessDispatcher(adapter, { ledger, supervisorId, leaseMs })`
wraps either harness adapter with an early durable acknowledgment and a completion
promise. Apply `executionLedgerMigration(version)` from
`@titan-design/agent-lifecycle` to the authoritative database before constructing
the ledger. Each dispatch requires caller-generated `executionId` and `requestKey`
values. The dispatcher commits `prepare` and `begin_dispatch` before calling the
adapter, renews its captured owner lease while the call is live, and commits the
terminal result before resolving completion.

`reconcile(executionId)` returns a live handle only in the same dispatcher instance
while its exact owner generation and lease remain valid. After restart it can read
back a durable terminal result. An expired record that never committed
`begin_dispatch` is closed as a retryable failure because the ledger proves the
adapter was not called. A missing record or any post-dispatch record without an
attachment handle returns unknown or recovery-required evidence and never
authorizes resubmission. The dispatcher does not infer liveness from a PID or a
transcript.

Cancellation intent is stored before the local abort signal fires. Without a
native terminal acknowledgment after a deadline or abort, the ledger records
`cancellation_unknown`. Lease-renewal, stale-owner, and local persistence failures
settle completion promptly even when the adapter ignores abort; they cannot write a
terminal result through a newer owner's fence. Durable results must be JSON-safe.

Only a `runtime_error` failure is treated as ambiguous transport loss and parks the
record in `recovery_required`. A Claude run that reaches its native `maxTurns`
fails as `limit_exceeded` (unit `agent_iterations`), and a Codex CLI refused by
the version or capability check fails as `harness_mismatch` before spawn, as does
a version or help probe that throws (for example ENOENT). Both persist as terminal
`failed`.


### Shared pricing implementation

The existing pricing exports now delegate to `@titan-design/agent-protocol/pricing`. Their signatures, dated rows, matching, arithmetic and unavailable-result behavior remain unchanged; this package retains its compatibility entrypoints. The canonical pure implementation is shared with session-analytics. No current prices are fetched and no stored costs are rewritten.

## Injected Codex pricing service

`createCodexExecAdapter` accepts optional `pricingService: HarnessPricingPort<"codex">`. Supplying both `prices` and `pricingService` is a configuration error. The adapter validates the service harness/callability, then quotes normalized turn usage once at the captured turn-completed timestamp. Progress and returned usage share the same observation and cost. An unpriced quote leaves cost null. A thrown/malformed quote becomes a runtime failure retaining raw normalized usage; cleanup still runs with its existing failure precedence. Without a service, legacy caller-table and no-table behavior is unchanged.

Pricing does not authorize execution, account access, policy/bus activation or native billing selection.

# Package families

Most packages here are used alongside a few others that share their job. This page groups
them by that job and says which one to open first. Each entry is one line; the reference
page has the detail. [Architecture](/guides/architecture) has the tier rules these
groupings sit inside.

## Storage and provenance

[`store-sqlite`](/reference/store-sqlite) is the base almost everything that persists
builds on: table factories for entities, bi-temporal edges, contentless FTS5, watermarks and
cache blobs, plus forward-only migrations. [`locator`](/reference/locator) points at a byte
range in a source file, so the FTS index never copies text.
[`cluster`](/reference/cluster) and [`embed`](/reference/embed) are the other two
domain-free primitives: Drain template mining and embeddings with a hash fallback.
[`retrieval`](/reference/retrieval) fuses FTS, vector, and graph retrievers over them.
The [retrieval eval](/guides/retrieval-eval) product scores candidate retrievers against
labels mined from transcripts, so a retrieval change can be measured.
[`app-paths`](/reference/app-paths) decides where those files live: an app's per-user data,
config, cache and log directories, and active-work's data root.
[`test-timing`](/reference/test-timing) keeps vitest per-file timing records in a SQLite corpus.
[`text-ingest`](/reference/text-ingest) cleans a transcript deterministically before it is
indexed, and keeps the byte ranges of what it kept and removed.

## Command surfaces

- [`registry`](/reference/registry): one zod command definition projected to a CLI, an MCP
  tool list, and an HTTP route.
- [`daemon`](/reference/daemon): hosts a registry on a loopback port with `/rpc`, `/mcp`,
  SSE events, a health route, and a pid file.
- [`service-supervisor`](/reference/service-supervisor): renders a systemd user unit or a
  launchd plist for a long-running job, with the escaping each format needs.
- [`health`](/reference/health): the health/v1 report a health route answers with, a
  reader that also takes legacy `ok` payloads, and the sample row a probe stores.

[Case study: adopting registry and daemon](/guides/adopting-a-package) shows the two
replacing a product's hand-written server.

## The front-end kit

A daemon's web front end, or a static report that needs no daemon, uses three packages.
[`apps/codewatch`](https://github.com/HJewkes/titan-platform/tree/main/apps/codewatch)
composes all three.

- [`rpc-protocol`](/reference/rpc-protocol): the wire contract as dependency-free data and
  types (envelope, exit codes, routes, SSE vocabulary, `CommandMap`). On the server side,
  `registry` re-exports its envelope and exit codes, and `daemon` its SSE message type.
- [`rpc-client`](/reference/rpc-client): a browser-safe typed client over a `DataSource`,
  either `liveSource` against a running daemon or `staticSource` over one snapshot file.
- [`react-app`](/reference/react-app): a provider and hooks typed from the command map, and
  a Vite preset. Components and styling live in the separate design system,
  [`react-ui`](/reference/react-ui), which no package here imports.

## Agent execution

- [`agent-protocol`](/reference/agent-protocol): harness-neutral identity, execution
  phases, and usage types. It launches nothing.
- [`agent-lifecycle`](/reference/agent-lifecycle): a SQLite ledger of execution state with
  fenced ownership, for supervisors that must survive a restart.
- [`agent`](/reference/agent): headless Claude Code and Codex runs with an environment
  scrub, required budgets, a failure taxonomy, and a durable dispatcher.
- [`anthropic-account`](/reference/anthropic-account): a Claude Code account's state with no
  token in it: usage readings in the status-line shape, login state and its expiry, account
  labels, and secret redaction.
- [`openai-account`](/reference/openai-account): read-only Codex login state and rollout
  quota observations, with age, quota admission, account labels and secret redaction.
- [`agent-dispatch`](/reference/agent-dispatch): a client for the `agent-chat` CLI. It starts
  an agent under a named profile with the brief on stdin, resumes an ended session, and reads
  the roster. Use `agent` instead to run one headless turn in process.
- [`agent-surface`](/reference/agent-surface): where a spawned agent is presented, headless
  or an iTerm2 pane, tab or window, and the launcher that execs its plan from disk.
- [`worktree`](/reference/worktree): one branch and one directory per agent under a
  per-repository budget, with release, park, re-create and sweep.
- [`coordinator`](/reference/coordinator): the zod schema and types for the seat config an
  autonomy coordinator reads.
- [`seat-spec`](/reference/seat-spec): the owner-held `titan-seat/v1` definition every launch
  path loads, its fail-closed file checks, and a pure resolver that builds the launch from it.
- [`dispatch-ledger`](/reference/dispatch-ledger): the burndown claim ledger's zod schema,
  its claim-phase transition table, and a byte-preserving `burndown.json` parse and export.
- [`pm`](/reference/pm): the zod schema and type for an active-work task record.
- [`hitl`](/reference/hitl): a durable `gate()` that a human resolves from any process.
- [`workflow`](/reference/workflow): an ordinary async function whose `dispatch`, `seed`,
  and `assisted` steps are memoized, with `mapItems` fan-out under a budget.
- [`autoresearch`](/reference/autoresearch): a keep-if-better research loop on top of
  `workflow`, driven by a target's metric config and run against injected ports.

[Multi-harness contracts](/guides/multi-harness-contracts) covers how the Claude and Codex
paths share these types.

## Session mining

[`session-read`](/reference/session-read) parses Claude Code and Codex transcripts into
typed events with locators. [`session-graph`](/reference/session-graph) folds them into an
incrementally maintained graph. [`session-analytics`](/reference/session-analytics) prices
requests, classifies sessions and roles, cuts episodes, and renders the cost report over
that graph. [`throughput`](/reference/throughput) turns per-task actuals into per-class
quantiles of agent-hours and cost. [`memory`](/reference/memory) keeps a decaying rule
playbook that such mining can feed. [Case study: the session miner](/guides/session-miner)
runs the first two end to end.

- `session-layout` (private): the save file for an iTerm2 layout of Claude sessions, the builder that
  writes one, the planner that says which panes a restore may open, and the store for each session's
  marks and the recently closed sessions.

## Code audit

- [`code-parser`](/reference/code-parser): tree-sitter WASM parsing for TypeScript, TSX,
  and Python, the source-file filter, and the `Extractor` contract.
- [`code-graph`](/reference/code-graph): the import, reference, and call graph with
  index-time metrics, the `check.json` rules engine, stored findings and verdicts, and git
  history. This repo's own `pnpm dag:check` runs on it.
- [`code-read`](/reference/code-read): a versioned read contract over one snapshot,
  answered by pure functions a daemon and a browser both call.
- [`graph-layout`](/reference/graph-layout): collapses a snapshot to packages, directories,
  or one focused package, and lays it out with ELK layered, flat or nested, the same way for
  any input order.
- [`style-analyzer`](/reference/style-analyzer), [`style-profile`](/reference/style-profile),
  and [`style-checker`](/reference/style-checker): observe a repo's style, hold it as one
  profile exported to ESLint, ruff, and agent rules, then run those tools and the Python
  audit runners and normalize their diagnostics.
- [`evidence`](/reference/evidence): checks that a model's citations name lines it was
  shown and quote them exactly, and scores planted controls.
- [`eslint-plugin`](/reference/eslint-plugin): ESLint rules for the code-quality limits,
  such as functions of at most 30 lines and TODOs that name a task.
- [`test-kit`](/reference/test-kit): typed test doubles, such as `partialFake<T>()` for a
  fake that sets only the fields a test reads, without a double cast.

## Landing a change

These packages decide whether a change may leave the machine and whether a pull request may
merge. The [factory](/guides/factory) product composes `github`, `authority`, `hitl`, and
`workflow` into the land and [Shepherd](/guides/shepherd) workflows.

- [`github`](/reference/github): a GitHub REST port over the caller's `gh` login. Every write
  reads first, so a step that repeats after a crash repeats no effect. `requiredChecks` reads
  the branch rules, `mergeReadiness` decides without I/O, and `fakeGitHub()` stands in for
  tests.
- [`authority`](/reference/authority): the decision table as data, and a pure `evaluate`.
  For each action class and actor class it answers `allow`, `gate`, or `deny`, and it names
  who may resolve a gate. `hitl` takes its resolver classes from it.
- [`fix-proof`](/reference/fix-proof): decides whether a fix pull request's new tests fail on
  the merge base and pass at head. It plans the overlay and classifies two vitest reports; a
  runner does the git and test work.
- [`owner-proof`](/reference/owner-proof): verifies a statement the owner signed with a
  P-256 key, over its exact bytes, before parsing it; the caller supplies the schema and keeps
  the nonce ledger.
- [`review-panel`](/reference/review-panel): the review-panel types, the reviewer ports a
  caller satisfies, and `classifyPr`, which picks a pull request's review class from its
  signals.
- [`review-burden`](/reference/review-burden): a pure 0 to 100 review-burden score from diff
  facts with every part shown, the one-way door facts a revert cannot undo, and the parser for
  the author's merge-danger footer.
- [`review-workflow`](/reference/review-workflow): PR review as a resumable workflow over
  ports; its types, step ids, outcome union, failure classes and the retry policy as data.
- `tool-guard` (private, unpublished): classifies a Claude Code tool call into the guarded
  `authority` actions it would take, such as a merge, a release or a credential read.
- [`egress-scan`](/reference/egress-scan): refuses home paths, private-workspace paths, and
  private terms in a diff bound for a public repo. The `titan-egress-scan` bin backs this
  repo's pre-push hook and its CI job.

## Writing

- [`prose`](/reference/prose): coded measures of English prose, with the range human narration
  falls in and the place of each match, plus a writing gate and score for narration. It calls
  no model.

## Messaging and the human queue

- [`chat-protocol`](/reference/chat-protocol): one message document, the AI SDK `parts[]`
  model plus an envelope, shared by every agent-chat surface.
- [`messaging`](/reference/messaging): a one-method `MessageTransport` with BlueBubbles
  (iMessage) and Telegram adapters, inbound validators, and liveness probes.
- [`matrix-bus`](/reference/matrix-bus): the slice of the Matrix client-server API the
  human queue needs, over `fetch`, with the `io.titan.item` codec and an owner-only
  resolution fold.
- [`queue-mirror`](/reference/queue-mirror): mirrors a local queue of approvals and
  questions, such as pending `hitl` gates, into a Matrix room and folds the owner's
  verdicts back.
- [`owner-queue`](/reference/owner-queue): one `OwnerItem` schema across every store of
  record, the `QueueSource` port, and merge-by-keys and rank as pure functions.
- [`decider`](/reference/decider): the owner-decision ledger. Its row schema, outcome
  classifier, exclusion check and append-only store record how the owner answered.

## Video capture

- [`frame-capture`](/reference/frame-capture): renders any page that publishes the
  `__titanMotion` protocol (`seek`, `ready`, `duration`) to PNG frames under a virtual clock,
  in parallel chunks, and encodes them with ffmpeg. It knows nothing of beats or React.
- `render-qa` (private): the render QA gate. It seeks a `__titanMotion` page to cue moments, measures the DOM
  for overlaps, off-frame, small or low-contrast text and the frame rules, and holds a finding only when it
  persists. Pages mark their intent with `data-qa-*` attributes.
- `png-delta` (private): decodes an untrusted PNG under a pixel cap, measures how much changed between a base and a
  head screenshot, and draws the changed pixels as a delta PNG.

## Speech

- [`speech-tts`](/reference/speech-tts): one `TtsProvider` contract with declared
  capabilities. A registry picks a provider from a deployment's profile and `TITAN_SPEECH_*`
  env. The `commandTts` and `httpTts` adapters fit any external engine. It is the first of the
  speech packages; G2P, STT and vetting follow.
- [`speech-stt`](/reference/speech-stt): a CPython-parity `SequenceMatcher`, `align` to
  time script words from a transcript, `diff` and `normalize` to score a take, the `Word`
  and `Transcript` schemas, and a pure TypeScript resampler. No model runtime yet.
- [`speech-vet`](/reference/speech-vet): text-side pronunciation vetting. It parses override
  and declaration markup, checks G2P heteronym readings against the declarations, defines
  the `lexicon.v1` schema, and spells out initialisms. It runs no G2P or model.
- [`speech-g2p`](/reference/speech-g2p): English text to misaki phoneme tokens in pure
  TypeScript. This first release carries the `G2pToken`, `Tokenizer` and `PosTagger` types and
  the vendored misaki 0.9.4 US lexicon; the engine, tokenizer and tagger follow.
- `media-replay` (private): the corpus side of a replay bench. Clip and manifest schemas with a
  required licence, a sha256 content-addressed blob store with verification, and test-audio DSP
  that mixes noise at a measured SNR and joins phrases with sample-exact turn labels.
- `speech-vad` (private): a Silero v4 voice activity session over `onnxruntime-node` that
  carries the recurrent state between 32 ms frames, and a segmenter that cuts the probability
  stream into utterances with hysteresis, hangover and pre-roll. The caller fetches the model.
- `speech-keyword` (private): a streaming keyword spotter and a speaker embedder over the
  optional `sherpa-onnx-node` addon. It turns plain phrases into the model's own tokens, and adds
  `cosine` and an `enrol` that averages L2-normalised embeddings.
- `turn-detect` (private): end-of-turn detection from audio. Runs the Smart Turn v3 classifier on
  `onnxruntime-node` over the last 8 s, with its Whisper log-mel front end on transformers.js.

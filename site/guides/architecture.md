# Architecture

## The rule

A package may import only packages in its own tier or a lower one. Never sideways across a
higher tier, never upward. That single constraint is what keeps the packages from
collapsing back into the one big system they were extracted from.

It is not a convention. `.codewatch/check.json` lists every package, product and app under a
tier in the `$tiers` map of its `package-layers` rule, and CI fails any pull request that adds
an import against the order. This page takes its tiers from that map. See
[working in the repo](/guides/contributing) for how to run that check locally.

## The dependency graph

Every edge below is a real `dependencies` entry in a `package.json`, not an aspiration.
Packages with no outgoing edge depend on nothing from this repo.

<!-- generated:arch-graph start -->
```mermaid
graph TD
  subgraph T0["Tier 0 · primitives and contracts"]
    agentProtocol["agent-protocol"]
    anthropicAccount["anthropic-account"]
    appPaths["app-paths"]
    authority["authority"]
    chatProtocol["chat-protocol"]
    clusterPkg["cluster"]
    codeParser["code-parser"]
    embed["embed"]
    eslintPlugin["eslint-plugin"]
    evidence["evidence"]
    fixProof["fix-proof"]
    locator["locator"]
    machinePressure["machine-pressure"]
    openaiAccount["openai-account"]
    ownerProof["owner-proof"]
    pngDelta["png-delta"]
    reviewBurden["review-burden"]
    rpcProtocol["rpc-protocol"]
    seatSpec["seat-spec"]
    storeSqlite["store-sqlite"]
    testKit["test-kit"]
    toolGuard["tool-guard"]
  end
  subgraph T1["Tier 1 · engines"]
    agent["agent"]
    agentDispatch["agent-dispatch"]
    agentLifecycle["agent-lifecycle"]
    agentSurface["agent-surface"]
    daemon["daemon"]
    egressScan["egress-scan"]
    frameCapture["frame-capture"]
    github["github"]
    health["health"]
    hitl["hitl"]
    matrixBus["matrix-bus"]
    mediaReplay["media-replay"]
    messaging["messaging"]
    registry["registry"]
    retrieval["retrieval"]
    rpcClient["rpc-client"]
    serviceSupervisor["service-supervisor"]
    speechG2p["speech-g2p"]
    speechKeyword["speech-keyword"]
    speechStt["speech-stt"]
    speechTts["speech-tts"]
    speechVad["speech-vad"]
    testTiming["test-timing"]
    textIngest["text-ingest"]
    turnDetect["turn-detect"]
    worktree["worktree"]
  end
  subgraph T2["Tier 2 · domain"]
    autoresearch["autoresearch"]
    codeGraph["code-graph"]
    codeRead["code-read"]
    coordinator["coordinator"]
    decider["decider"]
    dispatchLedger["dispatch-ledger"]
    graphLayout["graph-layout"]
    memory["memory"]
    ownerQueue["owner-queue"]
    pm["pm"]
    queueMirror["queue-mirror"]
    renderQa["render-qa"]
    reviewPanel["review-panel"]
    reviewWorkflow["review-workflow"]
    sessionAnalytics["session-analytics"]
    sessionGraph["session-graph"]
    sessionLayout["session-layout"]
    sessionRead["session-read"]
    speechVet["speech-vet"]
    styleAnalyzer["style-analyzer"]
    styleChecker["style-checker"]
    styleProfile["style-profile"]
    throughput["throughput"]
    workflow["workflow"]
  end
  subgraph UI["UI"]
    reactApp["react-app"]
  end
  subgraph P["Products"]
    activeWork["active-work"]
    corpusQuery["corpus-query"]
    evals["evals"]
    explainer["explainer"]
    factory["factory"]
    fleetPanel["fleet-panel"]
    perception["perception"]
    retrievalEval["retrieval-eval"]
    sessionMiner["session-miner"]
    titan["titan"]
    ytScout["yt-scout"]
    codewatch["codewatch"]
    console["console"]
    docs["docs"]
  end

  agent --> agentLifecycle
  agent --> agentProtocol
  agent --> rpcProtocol
  agentDispatch --> agentProtocol
  agentDispatch --> rpcProtocol
  agentDispatch --> storeSqlite
  agentDispatch --> worktree
  agentLifecycle --> agentProtocol
  agentLifecycle --> storeSqlite
  agentSurface --> rpcProtocol
  anthropicAccount --> rpcProtocol
  autoresearch --> fixProof
  autoresearch --> rpcClient
  autoresearch --> workflow
  codeGraph --> codeParser
  codeGraph --> embed
  codeGraph --> evidence
  codeGraph --> fixProof
  codeGraph --> retrieval
  codeGraph --> reviewBurden
  codeGraph --> rpcProtocol
  codeGraph --> storeSqlite
  codeRead --> codeGraph
  codeRead --> registry
  codeRead --> rpcProtocol
  coordinator --> agentDispatch
  coordinator --> rpcProtocol
  daemon --> registry
  daemon --> rpcProtocol
  decider --> locator
  decider --> memory
  decider --> sessionRead
  decider --> storeSqlite
  dispatchLedger --> storeSqlite
  egressScan --> fixProof
  egressScan --> worktree
  eslintPlugin --> rpcProtocol
  graphLayout --> codeGraph
  health --> rpcProtocol
  health --> storeSqlite
  hitl --> authority
  hitl --> evidence
  hitl --> storeSqlite
  matrixBus --> rpcProtocol
  mediaReplay --> evidence
  mediaReplay --> speechStt
  memory --> embed
  memory --> retrieval
  memory --> storeSqlite
  messaging --> rpcProtocol
  openaiAccount --> anthropicAccount
  ownerQueue --> evidence
  ownerQueue --> pm
  pm --> locator
  queueMirror --> hitl
  queueMirror --> matrixBus
  queueMirror --> rpcProtocol
  queueMirror --> storeSqlite
  reactApp --> rpcClient
  reactApp --> rpcProtocol
  registry --> rpcProtocol
  renderQa --> frameCapture
  retrieval --> embed
  retrieval --> storeSqlite
  reviewBurden --> fixProof
  reviewBurden --> rpcProtocol
  reviewPanel --> evidence
  reviewPanel --> fixProof
  reviewPanel --> sessionRead
  reviewWorkflow --> agentDispatch
  reviewWorkflow --> evidence
  reviewWorkflow --> fixProof
  reviewWorkflow --> github
  reviewWorkflow --> reviewPanel
  reviewWorkflow --> workflow
  rpcClient --> rpcProtocol
  serviceSupervisor --> daemon
  sessionAnalytics --> agentProtocol
  sessionAnalytics --> reviewPanel
  sessionAnalytics --> rpcProtocol
  sessionAnalytics --> sessionGraph
  sessionAnalytics --> sessionRead
  sessionAnalytics --> storeSqlite
  sessionGraph --> agentProtocol
  sessionGraph --> clusterPkg
  sessionGraph --> locator
  sessionGraph --> sessionRead
  sessionGraph --> storeSqlite
  sessionLayout --> agentSurface
  sessionLayout --> sessionRead
  sessionLayout --> storeSqlite
  sessionRead --> agentProtocol
  sessionRead --> anthropicAccount
  sessionRead --> locator
  sessionRead --> rpcProtocol
  speechG2p --> rpcProtocol
  speechStt --> rpcProtocol
  speechTts --> appPaths
  speechTts --> rpcProtocol
  speechVet --> speechG2p
  speechVet --> speechStt
  speechVet --> speechTts
  styleAnalyzer --> codeParser
  styleAnalyzer --> styleProfile
  styleChecker --> styleAnalyzer
  styleChecker --> styleProfile
  testTiming --> storeSqlite
  throughput --> evidence
  toolGuard --> authority
  toolGuard --> fixProof
  workflow --> agent
  workflow --> agentProtocol
  workflow --> authority
  workflow --> hitl
  workflow --> rpcProtocol
  workflow --> storeSqlite
  activeWork --> agentDispatch
  activeWork --> agentProtocol
  activeWork --> anthropicAccount
  activeWork --> appPaths
  activeWork --> clusterPkg
  activeWork --> codeRead
  activeWork --> daemon
  activeWork --> decider
  activeWork --> locator
  activeWork --> memory
  activeWork --> pm
  activeWork --> registry
  activeWork --> retrieval
  activeWork --> rpcProtocol
  activeWork --> serviceSupervisor
  activeWork --> sessionAnalytics
  activeWork --> sessionGraph
  activeWork --> sessionRead
  activeWork --> storeSqlite
  corpusQuery --> agent
  corpusQuery --> agentProtocol
  corpusQuery --> appPaths
  corpusQuery --> evidence
  corpusQuery --> hitl
  corpusQuery --> storeSqlite
  corpusQuery --> workflow
  evals --> agent
  evals --> agentProtocol
  evals --> appPaths
  evals --> authority
  evals --> evidence
  evals --> fixProof
  evals --> health
  evals --> hitl
  evals --> pm
  evals --> reviewPanel
  evals --> reviewWorkflow
  evals --> sessionAnalytics
  evals --> sessionRead
  evals --> storeSqlite
  evals --> workflow
  explainer --> agent
  explainer --> agentDispatch
  explainer --> agentProtocol
  explainer --> appPaths
  explainer --> autoresearch
  explainer --> codeGraph
  explainer --> codeRead
  explainer --> evidence
  explainer --> frameCapture
  explainer --> github
  explainer --> graphLayout
  explainer --> hitl
  explainer --> ownerQueue
  explainer --> pm
  explainer --> renderQa
  explainer --> rpcProtocol
  explainer --> sessionRead
  explainer --> speechG2p
  explainer --> speechStt
  explainer --> speechTts
  explainer --> speechVet
  explainer --> storeSqlite
  explainer --> workflow
  factory --> agent
  factory --> agentDispatch
  factory --> anthropicAccount
  factory --> appPaths
  factory --> authority
  factory --> autoresearch
  factory --> clusterPkg
  factory --> codeGraph
  factory --> coordinator
  factory --> daemon
  factory --> dispatchLedger
  factory --> evidence
  factory --> fixProof
  factory --> github
  factory --> health
  factory --> hitl
  factory --> machinePressure
  factory --> ownerQueue
  factory --> pm
  factory --> pngDelta
  factory --> registry
  factory --> reviewPanel
  factory --> reviewWorkflow
  factory --> rpcClient
  factory --> rpcProtocol
  factory --> sessionAnalytics
  factory --> sessionRead
  factory --> storeSqlite
  factory --> workflow
  factory --> worktree
  fleetPanel --> anthropicAccount
  fleetPanel --> rpcProtocol
  perception --> appPaths
  perception --> mediaReplay
  perception --> speechG2p
  perception --> speechKeyword
  perception --> speechStt
  perception --> speechTts
  perception --> speechVad
  perception --> speechVet
  perception --> turnDetect
  retrievalEval --> appPaths
  retrievalEval --> embed
  retrievalEval --> evidence
  retrievalEval --> retrieval
  retrievalEval --> rpcProtocol
  retrievalEval --> sessionRead
  retrievalEval --> storeSqlite
  sessionMiner --> anthropicAccount
  sessionMiner --> appPaths
  sessionMiner --> daemon
  sessionMiner --> embed
  sessionMiner --> github
  sessionMiner --> hitl
  sessionMiner --> locator
  sessionMiner --> memory
  sessionMiner --> ownerQueue
  sessionMiner --> pm
  sessionMiner --> registry
  sessionMiner --> retrieval
  sessionMiner --> rpcProtocol
  sessionMiner --> sessionAnalytics
  sessionMiner --> sessionGraph
  sessionMiner --> sessionRead
  sessionMiner --> storeSqlite
  sessionMiner --> throughput
  sessionMiner --> workflow
  titan --> agentDispatch
  titan --> agentSurface
  titan --> anthropicAccount
  titan --> appPaths
  titan --> daemon
  titan --> health
  titan --> rpcProtocol
  titan --> serviceSupervisor
  titan --> sessionLayout
  titan --> sessionRead
  ytScout --> agent
  ytScout --> appPaths
  ytScout --> machinePressure
  ytScout --> ownerQueue
  ytScout --> storeSqlite
  codewatch --> codeRead
  codewatch --> reactApp
  codewatch --> rpcClient
  codewatch --> rpcProtocol
  console --> agent
  console --> agentDispatch
  console --> appPaths
  console --> autoresearch
  console --> chatProtocol
  console --> coordinator
  console --> daemon
  console --> decider
  console --> fixProof
  console --> github
  console --> ownerQueue
  console --> pm
  console --> pngDelta
  console --> reactApp
  console --> registry
  console --> rpcClient
  console --> sessionAnalytics
  console --> sessionGraph
  console --> sessionRead
  console --> storeSqlite
  console --> worktree
```
<!-- generated:arch-graph end -->

Same-tier edges such as `daemon --> registry`, `agent --> agent-lifecycle` and
`session-graph --> session-read` are legal when they remain acyclic.

<!-- generated:arch-leaves start -->
`agent-protocol`, `app-paths`, `authority`, `chat-protocol`, `cluster`, `code-parser`, `embed`, `evidence`, `fix-proof`, `locator`, `machine-pressure`, `owner-proof`, `png-delta`, `rpc-protocol`, `seat-spec`, `store-sqlite`, `test-kit`, `frame-capture`, `github`, `speech-keyword`, `speech-vad`, `text-ingest`, `turn-detect`, `worktree`, and `style-profile` have no titan dependencies at all, which is why any of them can be adopted on its own.
<!-- generated:arch-leaves end -->

The [package families](/guides/package-families) guide groups the same packages by job.

Two units sit outside the graph. `codewatch` also depends on `@titan-design/react-ui`, the
design system published from a separate repository. `deploy/hub` is a workspace member that
depends on `matrix-bus`, but it holds compose files and owner-side scripts, so the
`package-layers` rule does not list it.

## What each tier means

**Tier 0, primitives and wire contracts.** No product policy. `store-sqlite` knows about tables, not about sessions.
`locator` knows about byte offsets, not about transcripts. `cluster` knows about masked
token sequences, not about Bash. `embed` knows about vectors. None of them can name a
concept specific to any product. `agent-protocol` shares identity and usage vocabulary
without importing a harness SDK or runtime. `chat-protocol` and `rpc-protocol` are wire
contracts in the same spirit, `code-parser` owns tree-sitter parsing, and `evidence` checks
citations without knowing what was cited. `authority` is a decision table and a pure
evaluator; it knows actor classes and action classes, not pull requests. `egress-scan` scans
patch text it is handed, and `fix-proof` classifies two test reports it is handed; neither
runs git or a test runner in its library entry. See the
[multi-harness ADR](/guides/multi-harness-contracts).

**Tier 1, engines.** Reusable machinery with a real job but no subject matter.
`retrieval` fuses ranked lists; it does not know that the things ranked are transcripts.
`registry` projects command definitions onto surfaces; it does not know what the commands
do. `daemon` hosts a registry. `agent` runs bounded Claude or Codex executions. `agent-lifecycle` persists authoritative
execution state and fenced ownership independently of transcript indexes. `hitl` pauses
work on a human, and takes the classes that may resolve a gate from `authority`. `messaging` and `matrix-bus`
move text to and from a person without knowing what the text is about. `rpc-client` calls a
daemon from a browser, live or from a snapshot file. `github` reads and writes GitHub through
the caller's `gh` login, with every write safe to repeat. `agent-dispatch` starts and resumes
agent-chat agents through the `agent-chat` CLI.

**Tier 2, domain.** These know a subject. `session-read` and `session-graph` normalize and index Claude and Codex transcripts. `code-graph` knows TypeScript and Python module structure.
`memory` knows what a rule with decaying confidence is. `workflow` knows what a durable
step is. `session-analytics` knows what a session cost and who ran it. `code-read` knows
how to answer questions about one code-graph snapshot. The three `style-*` packages know
what a code-style convention is. `queue-mirror` knows what a human-actionable queue item
is.

**UI.** `react-app` binds `rpc-client` to React. It carries no components or styling;
those live in the separate `@titan-design/react-ui` design system.

**Products.** Thin. A product owns its surface wiring — commander, MCP transports, its own
command definitions — and gets everything else from the tiers.

<!-- generated:arch-products start -->
The `product` tier holds fourteen units: `active-work`, `corpus-query`, `evals`, `explainer`, `factory`, `fleet-panel`, `perception`, `retrieval-eval`, `session-miner`, `titan`, `yt-scout`, and the `codewatch`, `console`, and `docs` apps.
<!-- generated:arch-products end -->

The usage guides are under [Guides](/guides/#running-the-products).

## What a product actually looks like

The session miner composes <!-- generated:miner-count start -->nineteen<!-- generated:miner-count end --> packages and is roughly a thousand lines of its own code.
Its structure generalises: one context type, one registry, one binding of the daemon, and a
set of commands.

```mermaid
graph TD
  cli["CLI (commander)"] --> reg
  mcp["MCP (stdio)"] --> reg
  http["HTTP /rpc"] --> reg
  reg["Command registry"] --> cmds
  cmds["Commands"] --> ctx
  ctx["MinerContext"] --> db[("one SQLite file")]
  cmds --> pkgs["the tiers"]
  pkgs --> db
```

One zod definition per command feeds all three surfaces. `Commands` is `refresh`, `search`,
`session`, `drain`, and `playbook`; `the tiers` is `session-graph`, `retrieval`, `cluster`,
and `memory`; `MinerContext` carries the config plus the lazily opened graph and playbook.
The [session miner case study](/guides/session-miner) follows a single query through that
diagram.

## Two time models, on purpose

`store-sqlite` ships both an interval bi-temporal edge table and a snapshot-scoped entity
table, and the choice between them is the most consequential one when you build on it.

| | Interval (bi-temporal) | Snapshot |
| --- | --- | --- |
| Right when | facts change one at a time | a whole population is re-indexed at once |
| Write | `assert`, then `expire` or `supersede` | write every row under a new `snapshot_id` |
| Key | the fact itself, plus validity columns | `(snapshot_id, id)` |
| Reading "now" | rows with `t_expired IS NULL` | rows in the latest snapshot |
| Corrections | supersede; the old row stays as history | the next snapshot simply differs |
| Used by | `session-graph`, `hitl`, `memory` | `code-graph` |

A session graph learns one fact at a time from an appended transcript line, so it wants
interval rows. A code graph re-indexes a whole tree against a commit, so it wants snapshots
— interval rows would write an unchanged row per node per index run. One physical table
cannot serve both, so `store-sqlite` offers both and each domain picks.

## Why extraction, not a rewrite

The audit that started this repo found that almost every tier already existed somewhere:
the command registry in active-work, the embeddings adapter in brain, the code graph in
codewatch, the Drain clusterer in the session miner. The work is moving each one out with
its behaviour intact, adding the one or two things it needed to be general (a fail-open
path, a hash fallback, a context type parameter), and then having the original consume the
package.

Each package page records that lineage under "where it came from", including what was
deliberately left behind. The mechanism that makes an adoption cheap is
[the binding pattern](/guides/binding-pattern).

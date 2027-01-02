# @titan-design/owner-queue

One list of everything waiting on the owner: the `OwnerItem` schema, the `QueueSource` port,
and merge-by-keys, rank and the review-round builder as pure functions.

Tier 2 of the titan-platform DAG. May import only packages in the same tier or
below; the `package-layers` rule in `.codewatch/check.json` enforces this in CI.

- `ownerItemSchema` and `sourceRefSchema` (zod, a peer dependency) parse one item and the
  store of record it came from. `sources[0]` is the source an answer is forwarded to.
- `ownerItemDepositSchema` is what an agent may file: a strict subset of `OwnerItem` that
  refuses `id`, `status`, `answer`, `route`, `authority`, `lint` and a hidden recommendation,
  and requires `asker` and `depositId`. `fromDeposit(deposit, now)` parses one and returns the
  open item it files, with source `deposit:<asker>/<depositId>` and a lens taken from
  `DEPOSIT_LENS[kind]`. A repeated `depositId` from one asker yields the same item id.
- `op` (`ownerOpSchema`, optional on an item and a deposit) is the typed target of an owner
  action, a strict union by `kind`: `resolve-gate`, `release-hold` (`HOLD_CLASSES`),
  `merge-at-head`, `close-pr`, `factory-config-set`, `deploy-pause-clear`, `retire-agent`, and the
  owner's planning ops `plan-bet-select` (an initiative, an ISO week and the bet ids), `plan-outcome-edit`
  (an outcome id, the new `statement` or `measure`, and the `from` text the owner read back) and
  `plan-freeze-set` (set a freeze, with its tag or selector, reason, pm `end_condition` and owner-intent
  reference, or end one by id). It names a target and grants nothing: whoever acts re-reads the live state. `fromDeposit`
  appends the keys `opKeys(op)` implies, `pr:<repo>#<n>@<head>` for a PR op, so the deposit
  merges with that PR's item at the same head. No op yields a `gate:` key.
- `audience` (`AUDIENCES`: `owner` or `operator`) is optional on an item and a deposit; absent
  means owner. It only selects a reader and grants no authority. `forAudience(items, audience)`
  keeps the matching items in input order and `audienceOf(item)` reads the default.
- Card fields, all optional on an item and a deposit: `class` (the decision-routing D-row,
  `D<n>`), `irreversible` (one line on what cannot be undone), `shown` (1-8 evidence refs, each
  an https URL, an absolute path or `$ <command>`), `default` (an option id), `onSilence`
  (`ON_SILENCE_ACTIONS`: `{ action: "wait" }`, or `apply-default`/`expire` with `afterHours`
  1-720) and a one-line `consequence` per option. `cardLint(item)` returns the `CARD_RULES` an
  item breaks, in that order: a `decide` or `approve` item needs `card:options` (two or more),
  `card:class`, `card:on-silence` and, when one-way, `card:one-way-irreversible`. Any kind is
  checked on the fields it sets: `card:consequence` (every option has one),
  `card:default-not-option`, `card:apply-default-needs-default` and `card:one-way-waits` (a
  one-way item never acts on silence). `ownerCardSchema` is `ownerItemSchema` plus those rules,
  one issue per broken rule named by its id; `ownerItemSchema` itself still accepts an item
  with no card fields.
- `byRec` (`byRecDeclarationSchema`, optional on an item and a deposit) is the asker's statement of
  what the question touches: `{ topic, spend, guarded }`, all required, with `topic` one of
  `BY_REC_TOPICS`. An item without it waits for the owner.
- `@titan-design/owner-queue/spool` is the only part of the package that touches the
  filesystem; the root export stays I/O-free. `writeDeposit(dir, deposit)` files a deposit
  once as `<asker>-<depositId>.json` (0600, temp file then a no-clobber link, 64 KB cap),
  `readSpool(dir)` returns the valid items plus `{ file, reason }` rejects (`{ audience }`
  keeps one audience's items, absent counted as owner, and every reject), and
  `writeAnswer`/`readAnswer` keep `<id>.answer.json` beside them. File names percent-encode
  every byte outside `[a-z0-9_]`, so no asker or depositId can name a path outside `dir`, and
  `Bob` and `bob` stay apart on a case-insensitive filesystem. A lone surrogate is refused.
  Readers still accept a deposit filed under its name from before A-Z was escaped.
- `@titan-design/owner-queue/withdraw`: `withdrawDeposit(dir, id, { reason, as, actor })` marks
  a seat's own deposit withdrawn with `<id>.withdrawn` beside it, never an answer file. `id` is
  the full `deposit:<32 hex>` or a hex prefix of at least 8 that starts one deposit;
  `restoreDeposit` undoes it, and `withdrawMatching` withdraws every open deposit of one asker
  with given keys. Each withdraw and restore appends to `withdrawals.jsonl`, recording the asker
  (`by`) and the `actor` who ran it. A refusal throws
  `WithdrawRefusedError` (`unknown` or `refused`).
- Sittings: a `do` deposit may carry `steps` (1 to 20, each `{ title, command, op?, verify? }`),
  one item however many steps it holds. `@titan-design/owner-queue/sitting`:
  `recordStep(dir, id, n, { outcome, as, actor })` writes `<id>.step-<n>` once (asker only; the
  first outcome stands) and logs to `sittings.jsonl`; when every step is done or skipped it
  writes the answer `sitting complete: <n> done, <n> skipped` (by class `asker`, channel
  `inbox-step`). `withStepOutcomes(dir, item)` reads the outcomes onto the item's steps. A
  refusal throws `StepRefusedError` (`unknown` or `refused`).
- `collapseRepeats(items)` folds open items one asker filed with the same `alarm:<source>` key
  (`alarmKey`) into the newest, with `repeats` set to the count.
- Code anchors: an item and each option may carry `anchors` (`head/<path>#L10-L20`,
  `base/…`, `diff/…#L84-R90`) resolved against the item's `pins { repo, head, base? }`
  (40-hex commits). The deposit schema refuses anchors with no pins or bad grammar.
  `writeDeposit(dir, deposit, { source })`, where `source(rev)` is a `LineSource` at that
  commit, refuses with `DepositAnchorError` and writes nothing when an anchor is past EOF or
  not a file there; on success `result.anchors` quotes each anchor's first and last line.
- Verified cites: `recommended.cite` is legacy free text or `{ session, event, quote }`, with
  `event` as `<byteOffset>:<byteLength>` of one transcript line. `writeDeposit(dir, deposit,
  { events })` throws `DepositCiteError` and writes nothing when the quote does not match the
  event text, the event cannot be read, the quote is empty, or no `events` source was passed.
  Matching is evidence's `quoteInText`, so a re-wrapped quote still matches. session-read's
  `readSessionEventText` is the source for Claude transcripts.
- `QueueSource` is the adapter port: `open()`, `tail(cursor, signal)` and `resolve(ref, answer)`.
- `mergeByKeys(items)` joins items that share an exact key: `pr:<owner>/<repo>#<n>@<sha>`
  with the full 40-hex head sha (compared case-insensitively), `task:<id>`, `gate:<id>` or
  `run:<id>`. A PR key with no sha or a short sha never merges. Two items naming one PR stay
  apart, even through another shared key, unless both carry the same full head sha.
  `isMergeKey` says whether a key can merge at all.
- Relation keys relate items without merging them, so `isMergeKey` is false for each:
  `askKey(id)` (`ask:<id>`, one question across rounds; `roundAskKey(unit, questionId)` gives
  the default `ask:<unit>/<questionId>`), and `componentKey`, `tokenKey` and `topicKey`, whose
  names are lower-cased with spaces turned to `-`. A blank name throws. `relationKind(key)`
  returns `ask`, `component`, `token`, `topic` or null. `prKey(repo, pr, headSha)` builds the
  canonical PR merge key.
- `byRecFactsSchema` admits the facts a by-recommendation policy reads about one question.
  Every fact is required, "none" is `null`, `[]` or `false`, and a missing, unknown or
  malformed fact fails the parse. `byRecPolicySchema` (`titan/auto-by-rec-policy@1`) is the
  owner's policy file (`off` or `shadow`, `afterHours` 24 or more; exclusion values are spelled
  as the facts are, and a `source`, `class` or `path` no fact can hold fails the parse), `byRecRowSchema`
  (`titan/auto-by-rec@1`) the log row and `BY_REC_RESOLVER` its attribution.
- `byRecDecision(facts, now, policy)` says whether silence may settle one question by its
  recommendation. Every fact must be in its allow set; anything else refuses. Nothing calls it or
  answers yet. Slang for money can still pass its text check.
- `observeSilence(record, pass)` is the clock for the owner's silence: pure, it takes the last
  record and one complete pass and returns the next. Every wait restarts when the record is
  unreadable or its last pass is in the future or over two intervals old, and one question's
  wait restarts when a pass did not show it or it was restored.
- `rank(items)` orders one-way items and blocking items routed `owner-now` first, then by how
  many keys an answer unblocks, then oldest first; ties group by initiative, then by id.
- `promptLine(text, { lineBreak })` is the one cleaner for author- or agent-written text bound
  for an owner prompt, terminal or decisions file: it drops ANSI escape sequences, C0 and C1
  controls and every format character (bidi overrides, embeddings, marks and isolates,
  zero-width and tag characters), turns a tab into a space and each line break (CR, LF, CRLF,
  NEL, U+2028, U+2029) into `lineBreak`, a space by default. Split on `PROMPT_LINE_BREAK` first
  to keep the text's own lines.
- `recheck(open, answered)` re-checks open items against answers already given and returns
  `{ open, dropped, flags }`, sorted so input order never changes it. An item is dropped as
  `gone-elsewhere`, with a `cite` of the newest settling answer, when an answer sharing its
  `ask:` key is newer than its `openedAt` and is not pinned to another head of a PR the item
  names; a PR key with no `@<sha>` on either side pins nothing. An older or other-head answer on the same `ask:` key flags `conflict` when it is not
  the item's recommendation (free text and change requests included) and `reasked` otherwise.
  Sharing only a `component:`, `token:` or `topic:` key flags `related-answer` and never drops.
  An answer by class `asker` or `automation` closes only its own item: it never drops or flags
  another, and in `consolidate` it neither blocks a ship nor replaces an owner answer.
- `staleLabel(item, evidence)` returns `{ status: "gone-elsewhere", rule, reason }` or null for
  an open item, from a snapshot of source facts the caller read: `prs[<owner>/<repo>#<n>]`
  (state and head), `tasks[id].status`, `askers[name].retired` and `onNoAnswer[itemId]`. Rules,
  first match wins: `pr-merged` (`pr-merged:<pr>`), `head-moved` for a full-sha pin whose live
  head differs (`new-head:<sha>`), `task-done` (`task-done:<id>`) and `asker-retired`
  (`asker-retired:<asker>`), which fires only when the asker declared an `onNoAnswer` other
  than `parked`. A missing fact never labels an item.
- `supersede(items, heads?)` withdraws items pinned to an old PR head, because an approval
  resets on a new push. A PR's live head is `heads[<owner>/<repo>#<n>]` (case-insensitive, a
  full sha only), or else the head of its newest pinned item; on equal `openedAt` the later
  item wins. An `open`, `answered` or `decided` item pinned to another head is returned in
  `withdrawn` as `{ item, was, pr, reason: "new-head:<sha>" }`, with the item's status set to
  `withdrawn`. Other items stay in `kept`, in input order, and `heads` gives each live head.
  An unpinned or short-sha PR key pins nothing and is never withdrawn.
  **Change requests:** a withdrawn item keeps its answer, so a `changeRequested` against an
  old head stays readable as context, but it is no longer open and must not block a ship.
  Only a change request answered at the live head (a re-assertion) is in `kept` and blocks.
  Likewise an approval at an old head never counts as approval at the live head.
- `stackContext(items, stacks)` takes `stacks` mapping a stacked PR to its base PR, both
  `<owner>/<repo>#<n>` (case-insensitive). It returns `{ item, context }` for every item:
  `context` is the base chain of the item's stacked PRs, nearest first, shown as context and
  not under review. An item orders after every item on its bases; other items keep input
  order, and a cycle in `stacks` falls back to input order.
- `consolidate(open, { answered, heads, stacks, deps })` returns the Flow the approvals page
  reads: `{ groups, order, held, withdrawn, dropped, flags, context, edges }`. It supersedes
  old heads, re-checks against answers, dedupes with `mergeByKeys` within one class (item
  kind, round questions apart from other sources, so a review answer never resolves a gate),
  and adds stacked `context`. Groups are fixed per PR (`pr:<owner>/<repo>#<n>`); an item naming
  no PR or several joins a `topic` group by shared task, component, token or topic keys, and
  topic groups come first. `edges` (`INFLUENCE_RULES`: `base`, `pr-decision`, `shared-unit`,
  `unblocks`, `topic`, `overlap`) order groups by transitive dependents, then rank, and order
  each group topologically; `held` lists earlier items each one waits on. Each PR group's
  `shipBlockedBy` lists open change requests at the live head on any tab: `change-requested`,
  `free-text` or `other-choice` (not the recommended pick). Unanswered questions never block.
  The Flow is the same for any input order. `influenceEdges(items, { context, deps })` gives
  the edges alone.
- `buildOwnerRounds(items, options)` turns open Decide items into `titan-review/round@2`
  manifests that pass `RoundSchema` from `@titan-design/review-schema`. It returns
  `{ rounds: [{ manifest, bindings }], skipped }`. Each ask is one question in its own section,
  in input order (rank first). Items a `Principle` covers become one `Principle:` question
  listing each; one-way items never batch. Asks whose items are all in `options.graduated`
  and carry no hidden pick (on an item or its principle) fill rounds with `"shown"`; the rest
  fill rounds with `recommendations: "after-answer"`. Items and principles are parsed first;
  an item that does not parse is skipped as `invalid`, and text questions carry no
  recommendation. Invalid options (a non-loopback `storybookUrl`, bad `widths`, a
  `maxQuestions` or `firstRound` below 1) throw, and each manifest is parsed with `RoundSchema`
  before it is returned. A `binding` maps each question id to its item ids and each
  shown option label back to the item's option id.
- Plan rounds: `buildPlanRound({ unit, round, task, repo, asks, storybookUrl?, supersedes? })`
  returns the round.json a coordinator files with `titan-console decisions file -`: a
  questions-only round@2 manifest plus the console's `planApprovals` (and `supersedes` when
  given). Each ask `{ gate, scope, title, context }` (gate `ci-policy`, `skill` or `visual`)
  becomes one pick-one in its own section, with options `Approve this <gate> change for <task>
  as pinned below` and `Revise: send the plan back for <task>`, and one binding whose
  `approve` is the first. The owner's approve pick records the task, repo, gate and scope
  verbatim as a TP-4284 plan approval. No question carries a recommendation, because the
  planner does not recommend its own approval. An empty `asks` or a non-loopback `storybookUrl` throws.
- `fromRoundQuestions(manifest, roundId, { openedAt, bindings? })` reads each question of a
  round@2 manifest as an open OwnerItem: id `round:<roundId>/<questionId>`, source
  `round:<roundId>#<questionId>`, the question's `ask:` key, and for a merge-bound pick-one the
  pinned `pr:` key, kind `approve` and lens `blocking-merge`. Other questions are `review`
  (`decide` when bound) with lens `planning`. With the bindings `buildOwnerRounds` returned, a
  single-item question takes its item's id and option ids; a principle stays a round item.
  `answeredFromFeedback(feedback, manifest, { roundId, openedAt, bindings? })` returns the
  same items for the questions a feedback@1 file answered, `answered` at `submittedAt` by
  `ROUND_ANSWERER`. A revision request becomes `changeRequested: true`, pick-many picks
  become `optionIds`, and variant comments are kept. Both parse with `ManifestSchema` and `FeedbackSchema` and throw on an
  invalid file or a feedback for another unit or round.

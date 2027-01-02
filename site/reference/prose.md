# prose

**Tier 2.** Depends on [`evidence`](/reference/evidence) for statistics.

```sh
npm install @titan-design/prose
```

## The problem it solves

Machine-written prose leans on a few habits: lists of three, a colon before a reveal, a "not X" tail, sentences of one
length. `prose` counts them in code, so a text can be compared with human writing without asking a model. The one
primitive it adds is a measure: a function from a parsed text to a number, with the human range beside it.

## When to reach for it

Reach for it when you have text and want to know which habits it leans on, or where in the text they sit.

- To ask whether a line can be said aloud, use [`speech-vet`](/reference/speech-vet).
- To compare scores or build intervals, use [`evidence`](/reference/evidence).

## Example

```ts
import { REGISTER_BANDS, REGISTER_MEASURES, deviceSpans, spokenText } from "@titan-design/prose";

const text = spokenText(["The desk checks a scan; the ledger keeps it.", "Then it waits."]);

const rate = REGISTER_MEASURES.semicolons(text); // semicolons per 1,000 words
const over = rate !== undefined && rate > REGISTER_BANDS.semicolons.max; // true
const where = deviceSpans("semicolons", text.text); // [{ index: 22, text: ";" }]
```

## Score a whole text

```ts
import { readFileSync } from "node:fs";
import { WRITING_CHECK_FILE, parseWritingCheck, scoreWriting } from "@titan-design/prose";

const table = parseWritingCheck(readFileSync(WRITING_CHECK_FILE, "utf8"));
const report = scoreWriting([{ id: "b1", spoken: "The desk checks a scan." }], table);

report.verdict.pass; // true: under 150 words the calibrated and gate rows only report
```

The verdict has two sources. The calibrated rows take their status from the table, which records how well each measure
separates machine text from human text at that length. The gate rows take their thresholds from `writing-gate.json`:
sentence length and shape, and counts of phrase patterns such as a naming refrain or a teaser.

`calibrateWriting` rebuilds the table from a labelled corpus that the caller reads. Its output holds numbers only.

## What it deliberately does not do

- It judges narration only. The shipped table and gate were measured on spoken explainer scripts.
- It calls no model.
- It does not rewrite anything.

## Gotchas

- The bands describe spoken explainer scripts. A report or a chat message falls outside them for good reasons.
- Under `MIN_REGISTER_WORDS` (150 words) one match moves a rate a long way. Report the value, but do not judge it.
- A measure returns `undefined` when the text cannot carry it, which is not the same as `0`.
- `not-x-tails` counts per text. The other device metrics are per 1,000 words.
- `spokenText` reads `[word](target)` as speech markup, so a Markdown link loses its target.

## Where it came from

Extracted from the explainer product, which now imports it. The regexes and rates are a port of a research harness, and
the tests pin them to that harness's output.

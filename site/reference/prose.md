# prose

**Tier 2.** No titan dependencies yet.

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

## Check a rewrite for lost facts

```ts
import { compareFacts, strictSentence } from "@titan-design/prose";

const { missing, added } = compareFacts("The pump ran for 14 hours.", "The pump ran for hours.");
missing.map((fact) => fact.raw); // ["14"]

strictSentence("Orwell wrote the preface.", "He wrote the preface."); // ["name lost: Orwell"]
```

`compareFacts` lists the numbers, ids, names, paths, code spans, flags and negations it could not find in the rewrite.
Each is a candidate for a person or a model to rule on, since a fact can be reworded. `strictSentence` is for a
one-sentence edit: it refuses one that loses or adds a listed fact, states a number more or less often, or changes the
count of negations. It also refuses some edits that do none of these. The gotchas below say what both functions miss.

## What it deliberately does not do

- It gives no verdict. It reports values and ranges, and the caller decides what to do with them.
- It calls no model.
- It does not rewrite anything.

## Gotchas

- The bands describe spoken explainer scripts. A report or a chat message falls outside them for good reasons.
- Under `MIN_REGISTER_WORDS` (150 words) one match moves a rate a long way. Report the value, but do not judge it.
- A measure returns `undefined` when the text cannot carry it, which is not the same as `0`.
- `not-x-tails` counts per text. The other device metrics are per 1,000 words.
- An empty result from `compareFacts` or `strictSentence` does not prove a rewrite is faithful. Code cannot see a swapped
  actor, a reversed comparison, two numbers that traded places, or a unit written as a separate word ("5 days", "5 hours").
- `strictSentence` accepts few changes of form, so it refuses some faithful edits. Moving an ordinary word from the start
  of a sentence can read as losing a name.
- `compareFacts` ignores the case of a name, so "Rose" and "rose" are one to it.
- `added` does not list another mention of a number the original already states by itself.
- `spokenText` reads `[word](target)` as speech markup, so a Markdown link loses its target.

## Where it came from

Extracted from the explainer product, which now imports it. The regexes and rates are a port of a research harness, and
the tests pin them to that harness's output.

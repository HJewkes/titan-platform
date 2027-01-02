# @titan-design/prose

Coded measures of English prose: a parsed text, counts of style devices, and the range human writers fall in. It calls
no model and reads one data file of its own.

Tier 2 of the titan-platform DAG. May import only packages in the same tier or
below; the `package-layers` rule in `.codewatch/check.json` enforces this in CI.

## Use

```ts
import { REGISTER_BANDS, REGISTER_MEASURES, spokenText } from "@titan-design/prose";

const text = spokenText(["The desk checks a scan; the ledger keeps it.", "Then it waits."]);
const rate = REGISTER_MEASURES.semicolons(text); // per 1,000 words
const over = rate !== undefined && rate > REGISTER_BANDS.semicolons.max;
```

- `spokenText(lines)` joins the lines, reduces `[word](/phonemes/)` markup to `word`, and splits words and sentences.
- `REGISTER_MEASURES` holds one function a metric. A metric returns `undefined` when the text cannot carry it, such as
  a sentence measure on text with almost no punctuation. `WRITING_MEASURES` adds `adjacent-delta`, local burstiness.
- `REGISTER_BANDS` and `WRITING_BANDS` are the human-creator ranges, P25 to P90. Under `MIN_REGISTER_WORDS` (150) the
  rates are too coarse to judge; the package leaves that decision to the caller.
- `numberSpans`, `triadSpans`, `phraseSpans` and `deviceSpans` return each match with its index.

To check a rewrite against its original:

```ts
import { compareFacts, strictSentence } from "@titan-design/prose";

compareFacts("The pump ran for 14 hours.", "The pump ran for hours.").missing; // one fact: the number 14
strictSentence("Orwell wrote the preface.", "He wrote the preface."); // ["name lost: Orwell"]
```

- `extractFacts(text)` lists numbers, ids, names, paths, code spans, flags and negated sentences.
- `compareFacts(original, rewrite, context)` lists what the code could not find and what the rewrite added. A `missing`
  fact is a candidate: it may have been reworded, so have a person or a model rule on it. An empty list is not proof that
  nothing changed, because code cannot see a swapped actor or a reversed comparison. `added` does not list another mention
  of a number the original already states by itself.
- `strictSentence(before, after)` is for an edit to one sentence. It also refuses a number stated more or less often than
  before, and it refuses more than it must. It cannot see two facts that traded places.
- Short labels such as `v2` or `P1` are not read as facts, so neither function sees `v2` become `v3`.

The stock phrases are data, in `genres/narration/voice-phrases.json`. The bands and phrases were measured on spoken
explainer scripts; another kind of writing needs its own.

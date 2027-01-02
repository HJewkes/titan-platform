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

The stock phrases are data, in `genres/narration/voice-phrases.json`. The bands and phrases were measured on spoken
explainer scripts; another kind of writing needs its own.

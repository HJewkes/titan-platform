# @titan-design/prose

Coded checks of English prose: a parsed text, counts of style devices, the range human writers fall in, a writing gate
and the calibration behind it. It calls no model, and its thresholds are data files of its own.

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

## Score a text

```ts
import { readFileSync } from "node:fs";
import { WRITING_CHECK_FILE, formatWritingReport, parseWritingCheck, scoreWriting } from "@titan-design/prose";

const table = parseWritingCheck(readFileSync(WRITING_CHECK_FILE, "utf8"));
const report = scoreWriting([{ id: "b1", spoken: "The desk checks a scan." }], table);
console.log(formatWritingReport(report, { script: "script.txt", tableSha: "abc" }));
```

- `scoreWriting(beats, table)` gives each metric's value, band, status and offending spans, then the gate rows, then one
  verdict. Under 150 words the calibrated and gate rows only report.
- `writingGateRows` measures sentence length and shape against the gate. `textHallmarkRows` counts phrase patterns such
  as a naming refrain or a teaser, and `hallmarkHits` lists the sentences they match.
- `calibrateWriting` turns a labelled corpus into the table: for each row, how well it separates machine text from human
  text, its false-positive rate, and the status those earn. The caller reads the corpus. `applySeededEdit` plants one
  known fault in a text, to test that a row moves.
- `overrideWritingGatePolicy` and `overrideStatusTable` replace the shipped files for the whole process. They are for
  tests, and go away once the thresholds are passed in as data.

## Data

`genres/narration/` holds the stock phrases, the gate's thresholds and severities (`WRITING_GATE_FILE`) and the
calibration table (`WRITING_CHECK_FILE`). All of it was measured on spoken explainer scripts; another kind of writing
needs its own.

# @titan-design/perception

The perception test corpus and, later, its replay bench. Private product; the CLI is
`titan-perception`.

## Corpus

Rule files in `corpus/spec/` say what the corpus holds; `corpus/manifest.json` lists every clip by
sha256 with its labels. Git holds those two and the code. Clip bytes live outside git, under
`<root>/blobs/sha256/<ab>/<sha256>.<ext>`, where the root is `$PERCEPTION_CORPUS_DIR` or else the
per-user cache (`appDirs("perception").cache` + `/corpus`).

| Rule file | Holds |
| --- | --- |
| `scripts.json` | 20 plain and 20 technical utterances, and 20 turn scripts of 2 to 4 phrases |
| `terms.json` | each technical term: written form, spoken reading (a `[word](/misaki phonemes/)` override is allowed), recogniser aliases |
| `voices.json` | voices, the engine that speaks each, and which sets each voices |
| `pauses.json` | mid-turn gaps, lead-in and trailing silence |
| `noise.json` | SNR grid, mixing seed, generated noise beds and quiet clips |
| `video.json` | box-motion scenes and their move windows |

Generated sets (`core` is all of them):

| Set | Clips |
| --- | --- |
| `gen-tech` | every utterance in every `gen-tech` voice |
| `gen-turns` | every turn script in every `gen-turns` voice, gaps labelled from sample counts |
| `gen-noise` | the noise beds, then every technical utterance in the mix voice under each bed at each SNR |
| `gen-quiet` | long clips with no speech, labelled `addressed: false` |
| `gen-video` | ffmpeg `lavfi` scenes labelled with `motion_start` and `settle` events |

## Commands

```sh
titan-perception corpus build --set core      # generate, store, update the manifest
titan-perception corpus verify                # PASS or FAIL per set
titan-perception corpus push --remote <host:path>
titan-perception corpus fetch --remote <host:path>
```

- **build** reports one line per clip. `reproduced`: same bytes. `drifted`: same recipe and
  parameters, different bytes (Kokoro is not promised bit-exact across onnxruntime versions); the
  manifest keeps its row unless `--update` is passed. `changed`: the spec changed the clip.
  `skipped`: this host cannot make it (the `say` voice off macOS); the manifest row is kept.
- **Kokoro** runs with `unknownWords: "fail"`, so a word the G2P cannot read stops the build with
  the word named. Give the term a reading in `terms.json`.
- **push** and **fetch** run rsync over ssh with a list of blob paths. The remote comes from
  `--remote` or `$PERCEPTION_CORPUS_REMOTE`. `fetch` refuses when free space would drop under
  10 GiB.

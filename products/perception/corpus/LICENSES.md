# Corpus licence ledger

Git holds manifest rows and this text, never audio. Every imported clip is stored only in a corpus
root outside the repository, and nothing here redistributes it. `spec/public.json` records where
and on what day each licence was read; each manifest row carries its own `licence` field.

## Attributions (CC BY sources)

- **LibriSpeech ASR corpus** (sets `ls-read`, `ls-others`, `ls-dev-full`): OpenSLR resource SLR12,
  https://www.openslr.org/12/, licensed CC BY 4.0
  (https://creativecommons.org/licenses/by/4.0/). Changed: utterances selected, flac converted to
  16 kHz mono WAV.
- **Smart Turn v3.1 test data** (set `st-eot`): `pipecat-ai/smart-turn-data-v3.1-test` on Hugging
  Face at revision `22b4ec796d222da74beac14245603fba7653ac3f`, licensed CC BY 4.0
  (https://creativecommons.org/licenses/by/4.0/). Changed: English human recordings selected,
  converted to 16 kHz mono WAV.
- **AMI Meeting Corpus** (sets `ami-meet`, `ami-turns`): https://groups.inf.ed.ac.uk/ami/corpus/,
  licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), as its licence page
  (https://groups.inf.ed.ac.uk/ami/corpus/license.shtml) read on 2026-12-11. Changed: headset mixes
  of two meetings converted to 16 kHz mono WAV and cut into windows; turn labels derived from the
  manual word annotations (`ami_public_manual_1.6.2`). Local testing.
- **ESC-10** (set `noise-esc10`): the ESC-10 subset of ESC-50, https://github.com/karolpiczak/ESC-50,
  licensed CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Changed: six clips per class
  joined into a 30 s bed and converted to 16 kHz mono WAV. Each bed's manifest row lists the
  freesound.org source of every clip in it, as the dataset's LICENSE file gives them.

## Not imported

- **DEMAND** (set `noise-demand`): blocked. Its own licence document (`DEMAND.pdf` in Zenodo record
  1227121) says CC BY-SA 3.0 Unported, while the record's metadata says CC BY 4.0. The importer
  refuses until the owner settles which applies; if imported, attribution reads "DEMAND: Diverse
  Environments Multichannel Acoustic Noise Database, Zenodo record 1227121, CC BY-SA 3.0".
- **ESC-50 beyond ESC-10**: CC BY-NC 3.0. Not imported; the three ESC-10 classes are enough.

## Local testing only

- **Pulled clips** (sets such as `video-pulled`, rows with `source.local: true`): cut from pages
  under the YouTube standard terms, which grant no use outside the service. They are local test
  inputs on the owner's own hosts only: never committed, published or shared. `corpus push` may copy
  them between those hosts.
- Any non-commercial set the owner later allows (ESC-50 beyond ESC-10, EPIC-KITCHENS, Assembly101) is
  local testing only in the same way.

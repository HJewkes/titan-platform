import { mixAtSnr } from "@titan-design/media-replay";
import { audioDraft, audioTools, GENERATED_LICENCE, sha256Hex, type ClipDraft, type SetItem } from "./draft.js";
import type { SpeechGenerator } from "./generate.js";
import { renderNoise, seededRandom } from "./noise.js";
import type { CorpusSpec, NoiseSource } from "./spec.js";
import { CORPUS_RATE } from "./speech.js";

// Quiet clips draw from their own seed range so adding a bed never changes them.
const QUIET_SEED_OFFSET = 1000;

export interface Bed {
  id: string;
  draft: ClipDraft;
  audio: Float32Array;
}

// The source's own fields; the id names the clip and the length is recorded on its own.
function noiseParams(source: NoiseSource): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => key !== "id" && key !== "seconds"));
}

/** The spec's noise beds, rendered from their seeds; gen-noise stores them and other sets mix under them. */
export function renderBeds(spec: CorpusSpec): Bed[] {
  const { seed, bedSeconds, beds } = spec.noise;
  return beds.map((bed, index) => {
    const audio = renderNoise(bed, Math.round(bedSeconds * CORPUS_RATE), CORPUS_RATE, seed + index);
    const params = { ...noiseParams(bed), seconds: bedSeconds, seed: seed + index };
    const id = `gen-noise/bed-${bed.id}`;
    const labels = { addressed: false, noise: { class: bed.id, clipId: id } };
    const fields = { id, set: "gen-noise", recipe: "noise", params, inputs: [], tools: audioTools(), licence: GENERATED_LICENCE, labels };
    return { id: bed.id, draft: audioDraft(fields, audio), audio };
  });
}

/** The noise beds, then every chosen speech clip mixed under each bed at each SNR, offsets drawn from the spec's seed. */
export async function* noiseSet(spec: CorpusSpec, speech: SpeechGenerator): AsyncGenerator<SetItem> {
  const beds = renderBeds(spec);
  for (const bed of beds) yield { draft: bed.draft };
  const voice = spec.voices.voices.find((v) => v.id === spec.noise.mix.voice)!;
  const reason = speech.stepFor(voice).skipReason();
  const random = seededRandom(spec.noise.seed);
  for (const utterance of spec.scripts.utterances.filter((u) => u.kind === spec.noise.mix.kind)) {
    for (const bed of beds) {
      for (const snrDb of spec.noise.snrDb) {
        const id = `gen-noise/${utterance.id}/${voice.id}/${bed.id}/snr${snrDb}`;
        const offsetSamples = Math.floor(random() * bed.audio.length);
        if (reason) {
          yield { skipped: { id, reason } };
          continue;
        }
        yield { draft: mixDraft(id, await speech.speechClip(utterance, voice), bed, { set: "gen-noise", snrDb, offsetSamples }) };
      }
    }
  }
}

/** One speech clip under one bed; the mix keeps the speech clip's labels. */
export function mixDraft(id: string, speech: { draft: ClipDraft; audio: Float32Array }, bed: Bed, at: { set: string; snrDb: number; offsetSamples: number }): ClipDraft {
  const { snrDb, offsetSamples } = at;
  const { audio } = mixAtSnr(speech.audio, bed.audio, snrDb, offsetSamples);
  const params = { speechClip: speech.draft.id, bed: bed.draft.id, snrDb, offsetSamples };
  const inputs = [sha256Hex(speech.draft.data), sha256Hex(bed.draft.data)];
  const labels = { ...speech.draft.labels, snrDb, noise: { class: bed.id, clipId: bed.draft.id } };
  const fields = { id, set: at.set, recipe: "mix", params, inputs, tools: speech.draft.tools, licence: speech.draft.licence, labels };
  return audioDraft(fields, audio);
}

/** Long clips with no one speaking: silence, low noise and machine hum, for false wakes per hour. */
export function* quietSet(spec: CorpusSpec): Generator<SetItem> {
  for (const [index, quiet] of spec.noise.quiet.entries()) {
    const seed = spec.noise.seed + QUIET_SEED_OFFSET + index;
    const audio = renderNoise(quiet, Math.round(quiet.seconds * CORPUS_RATE), CORPUS_RATE, seed);
    const params = { ...noiseParams(quiet), seconds: quiet.seconds, seed };
    const labels = { addressed: false, turns: [] };
    const fields = { id: `gen-quiet/${quiet.id}`, set: "gen-quiet", recipe: "noise", params, inputs: [], tools: audioTools(), licence: GENERATED_LICENCE, labels };
    yield { draft: audioDraft(fields, audio) };
  }
}

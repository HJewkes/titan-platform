import type { Labels } from "@titan-design/media-replay";
import { composeTurns, speakTrimmed, spokenText } from "./compose.js";
import { audioDraft, audioTools, canonicalJson, sha256Hex, type ClipDraft, type SetItem } from "./draft.js";
import type { SpeechGenerator } from "./generate.js";
import { OWNER_KINDS, type CorpusSpec, type OwnerKind, type RigLine, type Voice } from "./spec.js";
import { CORPUS_RATE } from "./speech.js";

/** The loopback rig's sets: built by name only, never part of `core`, because replay reads 16 kHz and these need not be. */
export const RIG_SETS = ["rig-replies", "owner-sim"] as const;
export type RigSet = (typeof RIG_SETS)[number];

export const isRigSet = (set: string): set is RigSet => (RIG_SETS as readonly string[]).includes(set);

/** The set's own rate from voices.json, else the corpus rate. */
export const setRate = (spec: CorpusSpec, set: string): number => spec.voices.sampleRates[set] ?? CORPUS_RATE;

interface RigScript {
  id: string;
  line: RigLine;
  kind?: OwnerKind;
}

function rigScripts(spec: CorpusSpec, set: RigSet): RigScript[] {
  const { rig } = spec.scripts;
  if (set === "rig-replies") return rig.replies.map((line) => ({ id: line.id, line }));
  return OWNER_KINDS.flatMap((kind) => rig.owner[kind].map((line) => ({ id: `${kind}/${line.id}`, line, kind })));
}

interface RigContext {
  spec: CorpusSpec;
  speech: SpeechGenerator;
  set: RigSet;
  rate: number;
}

/**
 * One line spoken whole, with the spec's lead-in and tail. An owner line also carries an event named by its kind whose
 * `t_us` and `attrs.t1_us` are the speech onset and end, from sample counts.
 */
async function rigClip(id: string, script: RigScript, voice: Voice, ctx: RigContext): Promise<ClipDraft> {
  const step = ctx.speech.stepFor(voice);
  const terms = (script.line.terms ?? []).map((name) => ctx.spec.terms.terms.find((t) => t.term === name)!);
  const spoken = spokenText(script.line.text, terms);
  const speech = await speakTrimmed(step, spoken, voice, ctx.rate);
  const { audio, turns } = composeTurns([speech], ctx.spec.pauses, 0, ctx.rate);
  const turn = turns[0]!;
  const events = script.kind ? [{ t_us: turn.t0_us, kind: script.kind, attrs: { t1_us: turn.t1_us } }] : [];
  const labels: Labels = { transcript: script.line.text, terms: script.line.terms ?? [], turns, speaker: voice.id, ...(script.kind ? { events } : {}) };
  const { leadingMs, trailingMs } = ctx.spec.pauses;
  const params = { engine: step.engine, voice: voice.id, speed: voice.speed, spoken: [spoken], leadingMs, trailingMs, sampleRate: ctx.rate };
  const inputs = [sha256Hex(canonicalJson({ line: script.line, terms, kind: script.kind ?? null }))];
  const tools = { ...audioTools(), ...(await step.tools()) };
  return audioDraft({ id, set: ctx.set, recipe: "speech", params, inputs, tools, licence: voice.licence, labels }, audio, ctx.rate);
}

/** Every line of the set in each of the set's voices, at the set's rate. */
export async function* rigSet(set: RigSet, spec: CorpusSpec, speech: SpeechGenerator): AsyncGenerator<SetItem> {
  const ctx = { spec, speech, set, rate: setRate(spec, set) };
  for (const voice of speech.voices(set)) {
    const reason = speech.stepFor(voice).skipReason();
    for (const script of rigScripts(spec, set)) {
      const id = `${set}/${script.id}/${voice.id}`;
      yield reason ? { skipped: { id, reason } } : { draft: await rigClip(id, script, voice, ctx) };
    }
  }
}

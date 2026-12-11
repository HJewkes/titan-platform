import type { Labels } from "@titan-design/media-replay";
import { composeTurns, speakTrimmed, spokenText } from "./compose.js";
import { audioDraft, audioTools, canonicalJson, sha256Hex, type ClipDraft, type SetItem } from "./draft.js";
import type { CorpusSpec, Term, TurnScript, Utterance, Voice } from "./spec.js";
import type { SpeechStep } from "./speech.js";

/** A voiced clip and the float samples it was encoded from, kept so the noise grid can mix them. */
interface VoicedClip {
  draft: ClipDraft;
  audio: Float32Array;
}

/** Voices every script once per voice; gen-tech clips are shared with the noise grid through `speechClip`. */
export class SpeechGenerator {
  private readonly memo = new Map<string, Promise<VoicedClip>>();
  private readonly terms: Map<string, Term>;

  constructor(
    private readonly spec: CorpusSpec,
    private readonly steps: ReadonlyMap<string, SpeechStep>,
  ) {
    this.terms = new Map(spec.terms.terms.map((t) => [t.term, t]));
  }

  stepFor(voice: Voice): SpeechStep {
    const step = this.steps.get(voice.engine);
    if (!step) throw new Error(`voice ${voice.id} needs speech step "${voice.engine}", which this build does not have`);
    return step;
  }

  voices(set: string): Voice[] {
    const ids = this.spec.voices.sets[set] ?? [];
    return ids.map((id) => this.spec.voices.voices.find((v) => v.id === id)!);
  }

  async *techSet(): AsyncGenerator<SetItem> {
    for (const voice of this.voices("gen-tech")) {
      const reason = this.stepFor(voice).skipReason();
      for (const utterance of this.spec.scripts.utterances) {
        const id = `gen-tech/${utterance.id}/${voice.id}`;
        yield reason ? { skipped: { id, reason } } : { draft: (await this.speechClip(utterance, voice)).draft };
      }
    }
  }

  async *turnSet(): AsyncGenerator<SetItem> {
    for (const voice of this.voices("gen-turns")) {
      const reason = this.stepFor(voice).skipReason();
      for (const [index, script] of this.spec.scripts.turns.entries()) {
        const id = `gen-turns/${script.id}/${voice.id}`;
        yield reason ? { skipped: { id, reason } } : { draft: await this.turnClip(script, index, voice) };
      }
    }
  }

  speechClip(utterance: Utterance, voice: Voice): Promise<VoicedClip> {
    const key = `${utterance.id}/${voice.id}`;
    let clip = this.memo.get(key);
    if (!clip) {
      clip = this.voice(`gen-tech/${key}`, "gen-tech", { id: utterance.id, phrases: [utterance.text], terms: utterance.terms }, voice, 0);
      this.memo.set(key, clip);
    }
    return clip;
  }

  private async turnClip(script: TurnScript, rotation: number, voice: Voice): Promise<ClipDraft> {
    return (await this.voice(`gen-turns/${script.id}/${voice.id}`, "gen-turns", script, voice, rotation)).draft;
  }

  private async voice(id: string, set: string, script: TurnScript, voice: Voice, rotation: number): Promise<VoicedClip> {
    const step = this.stepFor(voice);
    const terms = (script.terms ?? []).map((name) => this.terms.get(name)!);
    const spoken = script.phrases.map((phrase) => spokenText(phrase, terms));
    const phrases: Float32Array[] = [];
    for (const text of spoken) phrases.push(await speakTrimmed(step, text, voice));
    const { audio, turns } = composeTurns(phrases, this.spec.pauses, rotation);
    const gapsMs = turns.slice(1).map((turn, i) => Math.round((turn.t0_us - turns[i]!.t1_us) / 1000));
    const { leadingMs, trailingMs } = this.spec.pauses;
    const params = { engine: step.engine, voice: voice.id, speed: voice.speed, spoken, leadingMs, gapsMs, trailingMs };
    const labels: Labels = { transcript: script.phrases.join(" "), terms: script.terms ?? [], turns, speaker: voice.id };
    const inputs = [sha256Hex(canonicalJson({ script, terms }))];
    const tools = { ...audioTools(), ...(await step.tools()) };
    return { draft: audioDraft({ id, set, recipe: "speech", params, inputs, tools, licence: voice.licence, labels }, audio), audio };
  }
}

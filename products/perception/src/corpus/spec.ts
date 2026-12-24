import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const TermSchema = z.object({
  term: z.string().min(1),
  written: z.string().min(1),
  spoken: z.string().min(1),
  aliases: z.array(z.string().min(1)).min(1),
});

const UtteranceSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+$/),
  kind: z.enum(["plain", "technical"]),
  text: z.string().min(1),
  terms: z.array(z.string()).optional(),
});

const TurnScriptSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+$/),
  phrases: z.array(z.string().min(1)).min(2).max(4),
  terms: z.array(z.string()).optional(),
});

const KeywordLineSchema = z.object({ id: z.string().regex(/^[a-z0-9]+$/), text: z.string().min(1) });

const RigLineSchema = z.object({ id: z.string().regex(/^[a-z0-9]+$/), text: z.string().min(1), terms: z.array(z.string()).optional() });

/** The simulated owner's clip kinds; each names a folder under owner-sim and a pool in rig/takes.json. */
export const OWNER_KINDS = ["interruption", "stop", "backchannel"] as const;
export type OwnerKind = (typeof OWNER_KINDS)[number];

/** Assistant replies the rig plays through the probe, and the lines the simulated owner says over them. */
const RigSchema = z.object({
  replies: z.array(RigLineSchema).min(1),
  owner: z.object({ interruption: z.array(RigLineSchema).min(1), stop: z.array(RigLineSchema).min(1), backchannel: z.array(RigLineSchema).min(1) }),
});

/** Wake phrases spoken ahead of carrier sentences, and near-miss sentences that must not wake anything. */
const KeywordSchema = z.object({
  phrases: z.array(z.string().regex(/^[a-z]+( [a-z]+)*$/)).min(1),
  /** Silence between the phrase and its carrier sentence. */
  gapMs: z.number().int().nonnegative(),
  /** Each clip is also mixed under every noise bed at this SNR. */
  snrDb: z.number(),
  carriers: z.array(KeywordLineSchema).min(1),
  nearMisses: z.array(KeywordLineSchema),
});

const LicenceSchema = z.object({
  spdx: z.string().min(1),
  url: z.url().optional(),
  readOn: IsoDate,
  attribution: z.string().optional(),
});

const VoiceSchema = z.object({
  id: z.string().min(1),
  engine: z.string().min(1),
  speed: z.number().positive(),
  licence: LicenceSchema,
});

const NoiseSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("silence") }),
  z.object({ kind: z.literal("pink"), levelDbfs: z.number().max(0) }),
  z.object({
    kind: z.literal("tone-burst"),
    levelDbfs: z.number().max(0),
    toneHz: z.number().positive(),
    burstMs: z.number().positive(),
    periodMs: z.number().positive(),
  }),
]);

const BedSchema = z.intersection(z.object({ id: z.string().regex(/^[a-z0-9-]+$/) }), NoiseSourceSchema);
const QuietSchema = z.intersection(z.object({ id: z.string().regex(/^[a-z0-9-]+$/), seconds: z.number().positive() }), NoiseSourceSchema);

const Point = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]);
const VideoClipSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+$/),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().int().positive(),
  seconds: z.number().positive(),
  box: z.number().int().positive(),
  start: Point,
  moves: z.array(z.object({ t0Ms: z.number().int().nonnegative(), t1Ms: z.number().int().positive(), to: Point })),
});

export const CorpusSpecSchema = z.object({
  scripts: z.object({ utterances: z.array(UtteranceSchema), turns: z.array(TurnScriptSchema), keyword: KeywordSchema, rig: RigSchema }),
  terms: z.object({ terms: z.array(TermSchema) }),
  voices: z.object({
    voices: z.array(VoiceSchema),
    sets: z.record(z.string(), z.array(z.string())),
    /** A set's own sample rate; a set not listed is 16 kHz. */
    sampleRates: z.record(z.string(), z.number().int().min(16_000)).default({}),
  }),
  pauses: z.object({ gapsMs: z.array(z.number().int().positive()).min(1), leadingMs: z.number().int().nonnegative(), trailingMs: z.number().int().nonnegative() }),
  noise: z.object({
    seed: z.number().int(),
    snrDb: z.array(z.number()),
    bedSeconds: z.number().positive(),
    beds: z.array(BedSchema),
    mix: z.object({ voice: z.string(), kind: z.enum(["plain", "technical"]) }),
    quiet: z.array(QuietSchema),
  }),
  video: z.object({ clips: z.array(VideoClipSchema) }),
});

export type CorpusSpec = z.infer<typeof CorpusSpecSchema>;
export type Term = z.infer<typeof TermSchema>;
export type Voice = z.infer<typeof VoiceSchema>;
export type Utterance = z.infer<typeof UtteranceSchema>;
export type TurnScript = z.infer<typeof TurnScriptSchema>;
export type KeywordSpec = z.infer<typeof KeywordSchema>;
export type KeywordLine = z.infer<typeof KeywordLineSchema>;
export type RigLine = z.infer<typeof RigLineSchema>;
export type NoiseSource = z.infer<typeof NoiseSourceSchema>;
export type VideoClipSpec = z.infer<typeof VideoClipSchema>;

const SPEC_FILES = ["scripts", "terms", "voices", "pauses", "noise", "video"] as const;

/** Reads every rule file under `dir` and checks the references between them. */
export function loadSpec(dir: string): CorpusSpec {
  const raw = Object.fromEntries(SPEC_FILES.map((name) => [name, JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as unknown]));
  return checkSpec(CorpusSpecSchema.parse(raw));
}

/** A term a script names must exist and appear in its text; a voice a set names must exist. */
export function checkSpec(spec: CorpusSpec): CorpusSpec {
  const terms = new Map(spec.terms.terms.map((t) => [t.term, t]));
  const { rig } = spec.scripts;
  const rigLines = [...rig.replies, ...OWNER_KINDS.flatMap((kind) => rig.owner[kind])];
  const scripts = [...spec.scripts.utterances, ...rigLines, ...spec.scripts.turns.map((t) => ({ id: t.id, text: t.phrases.join(" "), terms: t.terms }))];
  for (const script of scripts) {
    for (const name of script.terms ?? []) {
      const term = terms.get(name);
      if (!term) throw new Error(`script ${script.id} names unknown term ${name}`);
      if (!script.text.includes(term.written)) throw new Error(`script ${script.id} names ${name} but its text lacks "${term.written}"`);
    }
  }
  const voices = new Set(spec.voices.voices.map((v) => v.id));
  for (const [set, ids] of Object.entries(spec.voices.sets)) {
    const missing = ids.filter((id) => !voices.has(id));
    if (missing.length > 0) throw new Error(`voices.sets.${set} names unknown voices ${missing.join(", ")}`);
  }
  const unvoiced = Object.keys(spec.voices.sampleRates).filter((set) => !(set in spec.voices.sets));
  if (unvoiced.length > 0) throw new Error(`voices.sampleRates names sets with no voices: ${unvoiced.join(", ")}`);
  if (!voices.has(spec.noise.mix.voice)) throw new Error(`noise.mix.voice ${spec.noise.mix.voice} is not a voice`);
  checkKeywordLines(spec.scripts.keyword);
  checkRigReplies(spec.scripts.rig);
  return spec;
}

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z'-]+/).filter(Boolean);

/** A reply that says a stop or backchannel word would make its own echo read as the owner's. */
function checkRigReplies(rig: z.infer<typeof RigSchema>): void {
  const ownerWords = new Set([...rig.owner.stop, ...rig.owner.backchannel].map((line) => wordsOf(line.text)[0]!));
  for (const reply of rig.replies) {
    const held = wordsOf(reply.text).find((word) => ownerWords.has(word));
    if (held) throw new Error(`rig reply ${reply.id} says the owner word "${held}"`);
  }
}

/** A carrier or near miss that already holds a wake phrase as whole words would carry an unlabelled keyword. */
function checkKeywordLines(keyword: KeywordSpec): void {
  for (const line of [...keyword.carriers, ...keyword.nearMisses]) {
    const words = ` ${line.text.toLowerCase().replace(/[^a-z']+/g, " ")} `;
    const held = keyword.phrases.find((phrase) => words.includes(` ${phrase} `));
    if (held) throw new Error(`keyword line ${line.id} already says "${held}"`);
  }
}

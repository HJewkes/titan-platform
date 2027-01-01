import { z } from "zod";

/** Integer microseconds from clip start, so a clip maps onto a session clock by one offset. */
const Micros = z.number().int().nonnegative();
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex characters");
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}/, "expected an ISO date");

const endsAfterStart = (span: { t0_us: number; t1_us: number }): boolean => span.t1_us >= span.t0_us;
const BACKWARDS_SPAN = { error: "t1_us is before t0_us", path: ["t1_us"] };

const WordLabelSchema = z.object({ word: z.string(), t0_us: Micros, t1_us: Micros }).refine(endsAfterStart, BACKWARDS_SPAN);

const TurnLabelSchema = z
  .object({
    t0_us: Micros,
    t1_us: Micros,
    end: z.enum(["complete", "pause"]),
  })
  .refine(endsAfterStart, BACKWARDS_SPAN);

const ClipEventSchema = z.object({
  t_us: Micros,
  kind: z.string().min(1),
  attrs: z.record(z.string(), z.unknown()).optional(),
});

export const LabelsSchema = z.object({
  transcript: z.string().optional(),
  words: z.array(WordLabelSchema).optional(),
  turns: z.array(TurnLabelSchema).optional(),
  endpoint: z.boolean().optional(),
  terms: z.array(z.string()).optional(),
  snrDb: z.number().optional(),
  noise: z.object({ class: z.string(), clipId: z.string() }).optional(),
  speaker: z.string().optional(),
  addressed: z.boolean().optional(),
  events: z.array(ClipEventSchema).optional(),
});

const AudioFormatSchema = z.object({
  sampleRate: z.number().int().positive(),
  channels: z.number().int().positive(),
  durationUs: Micros,
});

const VideoFormatSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  durationUs: Micros,
});

// Listed first in the union: a z.object drops unknown keys, so either single-stream schema would strip the other's fields.
const AvFormatSchema = z.object({ ...AudioFormatSchema.shape, ...VideoFormatSchema.shape });

const GeneratedSourceSchema = z.object({
  type: z.literal("generated"),
  recipe: z.string().min(1),
  params: z.record(z.string(), z.unknown()),
  inputs: z.array(Sha256Hex),
  tools: z.record(z.string(), z.string()),
});

const PublicSourceSchema = z.object({
  type: z.literal("public"),
  url: z.url(),
  upstreamId: z.string().min(1),
  revision: z.string().optional(),
  retrieved: IsoDate,
});

// A pulled clip is a local test input under its upstream's terms; `local: true` keeps it out of anything published.
const PulledSourceSchema = z.object({
  type: z.literal("pulled"),
  url: z.url(),
  range: z.object({ t0_us: Micros, t1_us: Micros }),
  retrieved: IsoDate,
  local: z.literal(true),
});

const SourceSchema = z.discriminatedUnion("type", [
  GeneratedSourceSchema,
  PublicSourceSchema,
  PulledSourceSchema,
]);

const LicenceSchema = z.object({
  spdx: z.string().min(1),
  url: z.url().optional(),
  readOn: IsoDate,
  attribution: z.string().optional(),
});

const ClipFieldsSchema = z.object({
  id: z.string().min(1),
  set: z.string().min(1),
  kind: z.enum(["audio", "video", "av"]),
  sha256: Sha256Hex,
  bytes: z.number().int().nonnegative(),
  ext: z.string().regex(/^[a-z0-9]+$/, "ext is lowercase alphanumerics with no dot"),
  format: z.union([AvFormatSchema, AudioFormatSchema, VideoFormatSchema]),
  source: SourceSchema,
  licence: LicenceSchema,
  labels: LabelsSchema,
});

export const ClipSchema = ClipFieldsSchema.refine((clip) => clip.kind !== "video" || "width" in clip.format, {
  error: 'kind "video" needs a video format',
  path: ["format"],
});

export const ManifestSchema = z.object({
  version: z.literal(1),
  clips: z.array(ClipSchema),
});

export const ReplayEventSchema = z.object({
  kind: z.enum(["frame", "partial", "final", "endpoint", "wake", "vad", "note"]),
  clip_t_us: Micros,
  host_ns: z.string().regex(/^\d+$/, "host_ns is a bigint written as decimal digits"),
  attrs: z.record(z.string(), z.unknown()).optional(),
});

export type Labels = z.infer<typeof LabelsSchema>;
export type Clip = z.infer<typeof ClipSchema>;
export type Manifest = z.infer<typeof ManifestSchema>;
export type ReplayEvent = z.infer<typeof ReplayEventSchema>;

/** Parses a manifest and rejects duplicate clip ids, which would make a blob lookup ambiguous. */
export function parseManifest(input: unknown): Manifest {
  const manifest = ManifestSchema.parse(input);
  const seen = new Set<string>();
  for (const clip of manifest.clips) {
    if (seen.has(clip.id)) throw new Error(`duplicate clip id in manifest: ${clip.id}`);
    seen.add(clip.id);
  }
  return manifest;
}

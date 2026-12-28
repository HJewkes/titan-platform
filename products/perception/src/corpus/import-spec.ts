import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The licence as read: `readAt` is the page or file it was read from, `readOn` the day. */
const ReadLicenceSchema = z.object({
  spdx: z.string().min(1),
  url: z.url(),
  readAt: z.url(),
  readOn: IsoDate,
  attribution: z.string().min(1),
});

const SourceBase = z.object({
  licence: ReadLicenceSchema,
  /** Set when the licence as read differs from the plan; the importer refuses until it is cleared. */
  blocked: z.string().optional(),
});

const LibriSpeechSchema = SourceBase.extend({
  page: z.url(),
  archives: z.record(z.string(), z.object({ url: z.url(), bytes: z.number().int().positive() })),
  sets: z.record(
    z.string(),
    z.object({ archive: z.string(), addressed: z.boolean().optional(), utterances: z.array(z.string().regex(/^\d+-\d+-\d+$/)).min(1) }),
  ),
  /** Sets that take every utterance in an archive; `utterances` is the count the listing must match. */
  whole: z
    .record(z.string(), z.object({ archive: z.string(), addressed: z.boolean().optional(), utterances: z.number().int().positive() }))
    .optional(),
});

const AmiSchema = SourceBase.extend({
  page: z.url(),
  /** The manual annotations release; word timings come from its `words/<meeting>.<channel>.words.xml` files. */
  annotations: z.object({ url: z.url(), bytes: z.number().int().positive(), release: z.string() }),
  /** Headset mix URL with `{meeting}` in place of the meeting id. */
  mixUrl: z.string().includes("{meeting}"),
  meetings: z.array(z.string().regex(/^[A-Z]{2}\d{4}[a-d]$/)).min(1),
  meetSet: z.string(),
  turnsSet: z.string(),
  windowSeconds: z.number().positive(),
  /** Silence that separates two spans of speech; shorter gaps join the spans. */
  minGapMs: z.number().int().positive(),
  /** Silence kept before a window's first word. */
  leadMs: z.number().int().nonnegative(),
  /** Most silence kept after a window's last word. */
  maxTailMs: z.number().int().positive(),
});

const SmartTurnSchema = SourceBase.extend({
  set: z.string(),
  dataset: z.string(),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  language: z.string(),
  perEndpoint: z.number().int().positive(),
});

const BedSourceBase = SourceBase.extend({ set: z.string(), seconds: z.number().positive() });

const DemandSchema = BedSourceBase.extend({
  record: z.url(),
  files: z.string(),
  beds: z.array(z.object({ env: z.string().regex(/^[A-Z]+$/), channel: z.string().regex(/^ch\d\d$/), class: z.string() })).min(1),
});

const Esc10Schema = BedSourceBase.extend({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  classes: z.record(z.string(), z.array(z.string().regex(/^\d-\d+-[A-Z]-\d+\.wav$/)).min(1)),
});

const PulledSchema = z.object({ licence: ReadLicenceSchema.omit({ attribution: true }) });

const PublicSpecSchema = z.object({
  /** Imports refuse to start when the corpus disk has less than this free. */
  diskFloorGB: z.number().positive(),
  sources: z.object({ librispeech: LibriSpeechSchema, smartTurn: SmartTurnSchema, demand: DemandSchema, esc10: Esc10Schema, ami: AmiSchema, pulled: PulledSchema }),
});

export type PublicSpec = z.infer<typeof PublicSpecSchema>;
export type LibriSpeechSpec = PublicSpec["sources"]["librispeech"];
export type SmartTurnSpec = PublicSpec["sources"]["smartTurn"];
export type DemandSpec = PublicSpec["sources"]["demand"];
export type Esc10Spec = PublicSpec["sources"]["esc10"];
export type AmiSpec = PublicSpec["sources"]["ami"];
type ReadLicence = z.infer<typeof ReadLicenceSchema>;

export function loadPublicSpec(specDir: string): PublicSpec {
  return PublicSpecSchema.parse(JSON.parse(readFileSync(join(specDir, "public.json"), "utf8")));
}

/** A blocked source never imports; the reason says what the owner must settle. */
export function assertNotBlocked(name: string, source: { blocked?: string | undefined }): void {
  if (source.blocked) throw new Error(`${name} import is blocked: ${source.blocked}`);
}

/** The clip's licence field: what was read, without where it was read. */
export const clipLicence = ({ spdx, url, readOn, attribution }: ReadLicence): { spdx: string; url: string; readOn: string; attribution: string } => ({
  spdx,
  url,
  readOn,
  attribution,
});

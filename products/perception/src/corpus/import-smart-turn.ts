import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Clip } from "@titan-design/media-replay";
import { z } from "zod";
import { audioRow, download, fetchJson, wavArgs, type ImportDeps } from "./import-common.js";
import { assertNotBlocked, clipLicence, type SmartTurnSpec } from "./import-spec.js";

const FILTER_URL = "https://datasets-server.huggingface.co/filter";
const PAGE_ROWS = 100;

const RowSchema = z.object({
  row_idx: z.number().int().nonnegative(),
  row: z.object({
    id: z.string().regex(/^[\w-]+$/),
    language: z.string(),
    endpoint_bool: z.boolean(),
    synthetic: z.boolean(),
    audio: z.array(z.object({ src: z.url() })).min(1),
  }),
});

export const FilterPageSchema = z.object({ rows: z.array(RowSchema), num_rows_total: z.number().int().nonnegative() });

export type FilterPage = z.infer<typeof FilterPageSchema>;

export interface SmartTurnPick {
  id: string;
  rowIdx: number;
  endpoint: boolean;
  src: string;
}

/** The filter query for one page: the language filter runs on the server, the rest here. */
export function filterUrl(spec: SmartTurnSpec, offset: number): string {
  const params = new URLSearchParams({
    dataset: spec.dataset,
    config: "default",
    split: "train",
    where: `"language"='${spec.language}'`,
    offset: String(offset),
    length: String(PAGE_ROWS),
  });
  return `${FILTER_URL}?${params.toString()}`;
}

/**
 * Human recordings in the spec's language, up to `perEndpoint` of each endpoint value, in row order. The asset URL
 * must name the pinned revision: the server only serves the dataset head, so a moved head stops the import.
 */
export function pickRows(page: FilterPage, spec: SmartTurnSpec, taken: readonly SmartTurnPick[]): SmartTurnPick[] {
  const counts = new Map([true, false].map((value) => [value, taken.filter((p) => p.endpoint === value).length]));
  const picks: SmartTurnPick[] = [];
  for (const { row_idx, row } of page.rows) {
    if (row.synthetic || row.language !== spec.language) continue;
    const count = counts.get(row.endpoint_bool) ?? 0;
    if (count >= spec.perEndpoint) continue;
    const src = row.audio[0]!.src;
    if (!src.includes(`/${spec.revision}/`)) throw new Error(`row ${row.id}: asset is not at pinned revision ${spec.revision}; see the parquet fallback in the README`);
    counts.set(row.endpoint_bool, count + 1);
    picks.push({ id: row.id, rowIdx: row_idx, endpoint: row.endpoint_bool, src });
  }
  return picks;
}

/** Pages through the filter endpoint until both endpoint values have their quota or the rows run out. */
export async function selectRows(spec: SmartTurnSpec, deps: Pick<ImportDeps, "fetch">): Promise<SmartTurnPick[]> {
  const picks: SmartTurnPick[] = [];
  for (let offset = 0; picks.length < 2 * spec.perEndpoint; offset += PAGE_ROWS) {
    const page = FilterPageSchema.parse(await fetchJson(deps, filterUrl(spec, offset)));
    picks.push(...pickRows(page, spec, picks));
    if (offset + PAGE_ROWS >= page.num_rows_total) break;
  }
  return picks.sort((a, b) => a.rowIdx - b.rowIdx);
}

async function importRow(spec: SmartTurnSpec, deps: ImportDeps, pick: SmartTurnPick, raw: string): Promise<Clip> {
  const flac = join(raw, `${pick.id}.flac`);
  const wav = join(raw, `${pick.id}.wav`);
  await download(deps, pick.src, flac);
  await deps.run("ffmpeg", wavArgs([flac], wav));
  await rm(flac);
  const source = { type: "public" as const, url: `https://huggingface.co/datasets/${spec.dataset}`, upstreamId: pick.id, revision: spec.revision, retrieved: deps.today };
  // No transcript upstream (spoken_text is null), so these clips score end of turn only, never WER.
  const labels = { endpoint: pick.endpoint };
  return audioRow(deps.root, wav, { id: `${spec.set}/${pick.id}`, set: spec.set, source, licence: clipLicence(spec.licence), labels });
}

/** Picks rows through the datasets-server filter endpoint, downloads each asset and converts it to 16 kHz WAV. */
export async function importSmartTurn(spec: SmartTurnSpec, deps: ImportDeps): Promise<Clip[]> {
  assertNotBlocked("smart-turn", spec);
  const picks = await selectRows(spec, deps);
  const raw = join(deps.root, "raw", "smart-turn");
  await mkdir(raw, { recursive: true });
  const rows: Clip[] = [];
  for (const pick of picks) rows.push(await importRow(spec, deps, pick, raw));
  await rm(raw, { recursive: true, force: true });
  deps.log?.(`${spec.set}: ${rows.length} clips (${rows.filter((r) => r.labels.endpoint).length} endpoint true)`);
  return rows;
}

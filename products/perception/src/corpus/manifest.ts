import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseManifest, type Clip, type Manifest } from "@titan-design/media-replay";
import { canonicalJson } from "./draft.js";

/**
 * What a rebuild found for one clip. `drifted`: same recipe and parameters, different bytes (an engine that is not
 * bit-exact across versions). `changed`: the spec changed what the clip should be.
 */
type ClipStatus = "new" | "reproduced" | "drifted" | "changed" | "skipped" | "removed";

export interface ClipOutcome {
  id: string;
  status: ClipStatus;
  detail?: string;
}

export function readManifest(path: string): Manifest {
  if (!existsSync(path)) return { version: 1, clips: [] };
  return parseManifest(JSON.parse(readFileSync(path, "utf8")));
}

export function writeManifest(path: string, manifest: Manifest): void {
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

const sameSpec = (a: Clip, b: Clip): boolean =>
  a.source.type === "generated" && b.source.type === "generated" && a.source.recipe === b.source.recipe && canonicalJson(a.source.params) === canonicalJson(b.source.params);

function outcomeOf(old: Clip | undefined, built: Clip): ClipStatus {
  if (!old) return "new";
  if (old.sha256 === built.sha256) return "reproduced";
  return sameSpec(old, built) ? "drifted" : "changed";
}

interface MergeInput {
  previous: readonly Clip[];
  built: readonly Clip[];
  skipped: readonly { id: string; reason: string }[];
  /** The sets this build covered; rows of other sets pass through untouched. */
  sets: ReadonlySet<string>;
  /** Adopt drifted bytes instead of keeping the committed row. */
  update: boolean;
}

/** The next manifest, sorted by id so concurrent set additions merge cleanly, and one outcome per clip. */
export function mergeBuild(input: MergeInput): { clips: Clip[]; outcomes: ClipOutcome[] } {
  const previous = new Map(input.previous.map((clip) => [clip.id, clip]));
  const rows = new Map(input.previous.filter((clip) => !input.sets.has(clip.set)).map((clip) => [clip.id, clip]));
  const outcomes: ClipOutcome[] = [];
  for (const clip of input.built) {
    const old = previous.get(clip.id);
    const status = outcomeOf(old, clip);
    const keepOld = status === "drifted" && !input.update;
    rows.set(clip.id, keepOld ? old! : clip);
    outcomes.push({ id: clip.id, status, ...(status === "drifted" ? { detail: keepOld ? "kept the manifest row" : "adopted the new bytes" } : {}) });
  }
  for (const { id, reason } of input.skipped) {
    const old = previous.get(id);
    if (old) rows.set(id, old);
    outcomes.push({ id, status: "skipped", detail: reason });
  }
  for (const clip of input.previous) {
    if (input.sets.has(clip.set) && !rows.has(clip.id)) outcomes.push({ id: clip.id, status: "removed" });
  }
  const clips = [...rows.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { clips, outcomes };
}

import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { clipPath, ClipSchema, type Clip, type Manifest } from "@titan-design/media-replay";
import type { CommandRunner } from "./command.js";
import { sha256Hex, type ClipDraft, type SetItem } from "./draft.js";
import { SpeechGenerator } from "./generate.js";
import { keywordSet } from "./keyword.js";
import { mergeBuild, type ClipOutcome } from "./manifest.js";
import { noiseSet, quietSet } from "./mix.js";
import { isRigSet, RIG_SETS, rigSet } from "./rig-sets.js";
import type { CorpusSpec } from "./spec.js";
import type { SpeechStep } from "./speech.js";
import { videoSet } from "./video.js";

const CORE_SETS = ["gen-tech", "gen-turns", "gen-noise", "gen-quiet", "gen-video", "gen-keyword"] as const;

/**
 * `core` expands to every 16 kHz generated set; any other name must be one of them, a rig set, or one of `known`, the
 * sets a manifest already holds (imported sets can be verified and synced, never built).
 */
export function resolveSets(names: readonly string[], known: Iterable<string> = []): string[] {
  const accepted = new Set<string>([...CORE_SETS, ...RIG_SETS, ...known]);
  const sets = names.flatMap((name) => (name === "core" ? [...CORE_SETS] : [name]));
  const unknown = sets.filter((set) => !accepted.has(set));
  if (unknown.length > 0) throw new Error(`unknown set ${unknown.join(", ")}; known: core, ${[...accepted].join(", ")}`);
  return [...new Set(sets)];
}

interface BuildDeps {
  spec: CorpusSpec;
  /** Corpus root; blobs go under `<root>/blobs/sha256/`. */
  root: string;
  /** Speech steps by engine name, as voices.json names them. */
  speech: ReadonlyMap<string, SpeechStep>;
  /** Runs ffmpeg for the video set. */
  run: CommandRunner;
  previous: readonly Clip[];
  update?: boolean;
  onClip?: (item: SetItem) => void;
}

function setItems(set: string, deps: BuildDeps, speech: SpeechGenerator): AsyncIterable<SetItem> | Iterable<SetItem> {
  if (set === "gen-tech") return speech.techSet();
  if (set === "gen-turns") return speech.turnSet();
  if (set === "gen-noise") return noiseSet(deps.spec, speech);
  if (set === "gen-quiet") return quietSet(deps.spec);
  if (set === "gen-keyword") return keywordSet(deps.spec, speech);
  if (isRigSet(set)) return rigSet(set, deps.spec, speech);
  return videoSet(deps.spec, deps.run);
}

/** Writes the blob under its hash (via a temp name, so a crash never leaves a short blob) and returns its row. */
async function storeDraft(root: string, draft: ClipDraft): Promise<Clip> {
  const sha256 = sha256Hex(draft.data);
  const path = clipPath(root, sha256, draft.ext);
  if (!existsSync(path)) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.partial`, draft.data);
    await rename(`${path}.partial`, path);
  }
  const { id, set, kind, ext, format, recipe, params, inputs, tools, licence, labels } = draft;
  const source = { type: "generated" as const, recipe, params, inputs, tools };
  return ClipSchema.parse({ id, set, kind, sha256, bytes: draft.data.byteLength, ext, format, source, licence, labels });
}

/** The `corpus build` recipe: generate each set, store every blob, and merge the rows into the manifest. */
export async function buildCorpus(sets: readonly string[], deps: BuildDeps): Promise<{ manifest: Manifest; outcomes: ClipOutcome[] }> {
  const speech = new SpeechGenerator(deps.spec, deps.speech);
  const built: Clip[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const set of sets) {
    for await (const item of setItems(set, deps, speech)) {
      if ("skipped" in item) skipped.push(item.skipped);
      else built.push(await storeDraft(deps.root, item.draft));
      deps.onClip?.(item);
    }
  }
  const merged = mergeBuild({ previous: deps.previous, built, skipped, sets: new Set(sets), update: deps.update ?? false });
  return { manifest: { version: 1, clips: merged.clips }, outcomes: merged.outcomes };
}

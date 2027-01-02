import { existsSync } from "node:fs";
import { z } from "zod";
import { canonicalJson } from "../eval-store.js";
import { ResolvedSchema } from "../resolve-stage.js";
import { ScriptSchema } from "../script-schema.js";
import type { ArtifactStore } from "../workflow/artifacts.js";
import { storyboardIds } from "./beat-ids.js";
import type { RenderPlate } from "./plate-track.js";

const Sha = z.string().regex(/^[0-9a-f]{64}$/);
const BeatShas = z.record(z.string().min(1), Sha);

/**
 * A run's plate as stored: the same shape as `RenderPlate` with each video's sha for its path, so new bytes are a new
 * render key. `scriptBeats` is a per-beat plate a rerun inherited, by script beat id, since `beat-NN` ids are positions.
 */
const PlateArtifactSchema = z.union([z.strictObject({ video: Sha }), z.strictObject({ beats: BeatShas }), z.strictObject({ scriptBeats: BeatShas })]);
type PlateArtifact = z.infer<typeof PlateArtifactSchema>;

/** The script and resolved shas that say which script beat each storyboard beat is. */
interface BeatSource {
  script?: string;
  resolved?: string;
}

const FROM = { runId: "input", stage: "input" };

const mapFiles = (beats: Readonly<Record<string, string>>, to: (file: string) => string): Record<string, string> =>
  Object.fromEntries(Object.entries(beats).map(([id, file]) => [id, to(file)]));

/** Stores each plate video and the document that names them by sha; returns the document's sha, the run's `plate` artifact. */
export function storePlate(plate: RenderPlate, store: Pick<ArtifactStore, "putFile" | "putText">): string {
  const put = (file: string): string => {
    if (!existsSync(file)) throw new Error(`plate video ${file} does not exist`);
    return store.putFile(file, "plate/video", FROM);
  };
  const stored: PlateArtifact = "video" in plate ? { video: put(plate.video) } : { beats: mapFiles(plate.beats, put) };
  return store.putText(canonicalJson(stored), "plate", FROM);
}

const readStored = (sha: string, store: Pick<ArtifactStore, "readText">): PlateArtifact => PlateArtifactSchema.parse(JSON.parse(store.readText(sha)));

/** Script beat id to storyboard id, as render numbers the beats of `source`. */
function beatIds({ script, resolved }: BeatSource, store: Pick<ArtifactStore, "readText">): Map<string, string> {
  if (script === undefined || resolved === undefined) throw new Error("a per-beat plate needs the script and resolved artifacts to find its beats");
  return storyboardIds(ScriptSchema.parse(JSON.parse(store.readText(script))), ResolvedSchema.parse(JSON.parse(store.readText(resolved))));
}

/** `beats` under the ids `ids` gives them; an id it lacks would put a plate on no beat or the wrong one, so it throws. */
function renamed(beats: Readonly<Record<string, string>>, ids: ReadonlyMap<string, string>, mismatch: string): Record<string, string> {
  const unknown = Object.keys(beats).filter((id) => !ids.has(id));
  if (unknown.length > 0) throw new Error(`${mismatch}: ${unknown.join(", ")}; pass --plate-beats or --plate to replace the plate`);
  return Object.fromEntries(Object.entries(beats).map(([id, file]) => [ids.get(id)!, file]));
}

/** The plate `sha` with its storyboard ids, which are positions in `source`'s beats, replaced by script beat ids. */
export function bindPlate(sha: string, source: BeatSource, store: Pick<ArtifactStore, "readText" | "putText">): string {
  const stored = readStored(sha, store);
  if (!("beats" in stored)) return sha;
  const scriptIds = new Map([...beatIds(source, store)].map(([script, storyboard]) => [storyboard, script]));
  const bound: PlateArtifact = { scriptBeats: renamed(stored.beats, scriptIds, "the base run's plate names beats it does not have") };
  return store.putText(canonicalJson(bound), "plate", FROM);
}

/** The plate a stored document names, as paths into the store, by the storyboard ids of `source`'s beats. */
export function readPlate(sha: string, source: BeatSource, store: Pick<ArtifactStore, "path" | "readText">): RenderPlate {
  const stored = readStored(sha, store);
  if ("video" in stored) return { video: store.path(stored.video) };
  const beats = "beats" in stored ? stored.beats : renamed(stored.scriptBeats, beatIds(source, store), "the inherited plate names script beats this run does not have");
  return { beats: mapFiles(beats, (video) => store.path(video)) };
}

import type { Clip } from "@titan-design/media-replay";
import { resolveSets } from "../corpus/build.js";

/**
 * The clips of the named sets, in manifest order: `core` is every generated set, and any other
 * name is taken as a set name, so imported sets replay without a code change. A set with no rows is an error.
 */
export function selectClips(clips: readonly Clip[], names: readonly string[], limit?: number): Clip[] {
  const sets = new Set(names.flatMap((name) => (name === "core" ? resolveSets(["core"]) : [name])));
  const present = new Set(clips.map((clip) => clip.set));
  const empty = [...sets].filter((set) => !present.has(set));
  if (empty.length > 0) throw new Error(`the manifest has no rows for set ${empty.join(", ")}`);
  const selected = clips.filter((clip) => sets.has(clip.set));
  return limit === undefined ? selected : selected.slice(0, limit);
}

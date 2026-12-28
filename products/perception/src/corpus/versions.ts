import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { PACKAGE_DIR } from "../paths.js";

// kokoro-js and transformers.js are speech-tts's dependencies, not this product's, so its directory is searched too.
function searchRoots(): string[] {
  const speechTts = join(PACKAGE_DIR, "node_modules", "@titan-design", "speech-tts");
  return existsSync(speechTts) ? [PACKAGE_DIR, realpathSync(speechTts)] : [PACKAGE_DIR];
}

function findManifest(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return undefined;
  }
}

function versionOf(name: string): string {
  if (name === "@titan-design/perception") return readVersion(join(PACKAGE_DIR, "package.json"));
  for (const root of searchRoots()) {
    const manifest = findManifest(name, root);
    if (manifest) return readVersion(manifest);
  }
  return "missing";
}

function readVersion(path: string): string {
  const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
  const version = manifest && typeof manifest === "object" && "version" in manifest ? manifest.version : undefined;
  return typeof version === "string" ? version : "unknown";
}

/** Installed versions of `names`, recorded on a clip so a rebuild that drifts can be traced to an upgrade. */
export function packageVersions(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, versionOf(name)]));
}

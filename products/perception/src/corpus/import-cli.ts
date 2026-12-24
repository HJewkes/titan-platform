import { CommanderError, type Command } from "commander";
import type { Clip } from "@titan-design/media-replay";
import { CORPUS_DIR_ENV, corpusRoot, defaultManifestPath, defaultSpecDir } from "../paths.js";
import { EXIT_VERIFY, type CorpusCliDeps } from "./cli.js";
import { importAmi } from "./import-ami.js";
import { checkFreeDisk, mergeImport, type Fetch, type ImportDeps } from "./import-common.js";
import { importDemand } from "./import-demand.js";
import { importEsc10 } from "./import-esc10.js";
import { importLibriSpeech } from "./import-librispeech.js";
import { importLibriSpeechWhole } from "./import-ls-whole.js";
import { importPulled, type PullRequest } from "./import-pulled.js";
import { importSmartTurn } from "./import-smart-turn.js";
import { loadPublicSpec, type PublicSpec } from "./import-spec.js";
import { readManifest, writeManifest } from "./manifest.js";
import { verifyCorpus } from "./verify.js";

interface ImportCliDeps extends CorpusCliDeps {
  fetch?: Fetch;
  today?: () => string;
  freeBytes?: (path: string) => Promise<number>;
}

interface ImportOptions {
  spec?: string;
  manifest?: string;
  root?: string;
}

/** `append`: add or replace rows by id and keep the set's other rows; otherwise the import is the whole set. */
type Importer = (spec: PublicSpec, deps: ImportDeps) => Promise<{ clips: Clip[]; sets: string[]; append?: boolean }>;

const PUBLIC_IMPORTERS: Record<string, Importer> = {
  librispeech: async (spec, deps) => ({ clips: await importLibriSpeech(spec.sources.librispeech, deps), sets: Object.keys(spec.sources.librispeech.sets) }),
  "smart-turn": async (spec, deps) => ({ clips: await importSmartTurn(spec.sources.smartTurn, deps), sets: [spec.sources.smartTurn.set] }),
  demand: async (spec, deps) => ({ clips: await importDemand(spec.sources.demand, deps), sets: [spec.sources.demand.set] }),
  esc10: async (spec, deps) => ({ clips: await importEsc10(spec.sources.esc10, deps), sets: [spec.sources.esc10.set] }),
  "librispeech-whole": (spec, deps) => importLibriSpeechWhole(spec.sources.librispeech, deps),
  ami: async (spec, deps) => ({ clips: await importAmi(spec.sources.ami, deps), sets: [spec.sources.ami.meetSet, spec.sources.ami.turnsSet] }),
};

const withPathOptions = (command: Command): Command =>
  command
    .option("--spec <dir>", "rule files holding public.json (default: the product's corpus/spec)")
    .option("--manifest <file>", "manifest to update (default: the product's corpus/manifest.json)")
    .option("--root <dir>", `corpus root (default: $${CORPUS_DIR_ENV}, else the per-user cache)`);

/** Runs one import, writes its rows into the manifest, then verifies the sets it wrote. */
async function runImport(opts: ImportOptions, deps: ImportCliDeps, importer: Importer): Promise<void> {
  const spec = loadPublicSpec(opts.spec ?? defaultSpecDir());
  const root = opts.root ?? corpusRoot({ env: deps.env });
  await checkFreeDisk(root, spec.diskFloorGB * 1e9, deps.freeBytes);
  const today = (deps.today ?? (() => new Date().toISOString().slice(0, 10)))();
  const importDeps: ImportDeps = { root, run: deps.run, fetch: deps.fetch ?? fetch, today, log: deps.write };
  const { clips, sets, append } = await importer(spec, importDeps);
  const manifest = opts.manifest ?? defaultManifestPath();
  const merged = mergeImport(readManifest(manifest).clips, clips, append ? [] : sets);
  writeManifest(manifest, { version: 1, clips: merged.clips });
  const verified = await verifyCorpus(merged.clips.filter((clip) => sets.includes(clip.set)), root, sets);
  for (const line of verified.lines) deps.write(line);
  if (!verified.ok) throw new CommanderError(EXIT_VERIFY, "corpus.import", "imported clips failed verify");
}

function addPulled(group: Command, deps: ImportCliDeps): void {
  withPathOptions(group.command("pulled"))
    .description("Pull one clip with yt-dlp for local testing only, trim it and store it with local: true")
    .requiredOption("--url <url>", "page to pull from")
    .requiredOption("--start <time>", "cut start: seconds or [hh:]mm:ss")
    .requiredOption("--end <time>", "cut end: seconds or [hh:]mm:ss")
    .requiredOption("--name <name>", "clip name inside the set")
    .option("--set <set>", "set to add it to", "video-pulled")
    .option("--kind <kind>", "audio (16 kHz WAV) or av (MP4)", "av")
    .action(async (opts: ImportOptions & Omit<PullRequest, "kind"> & { kind: string }) => {
      if (opts.kind !== "audio" && opts.kind !== "av") throw new Error(`--kind ${opts.kind}: use audio or av`);
      const req: PullRequest = { url: opts.url, name: opts.name, set: opts.set, start: opts.start, end: opts.end, kind: opts.kind };
      await runImport(opts, deps, async (spec, importDeps) => ({ clips: [await importPulled(spec.sources.pulled, importDeps, req)], sets: [req.set], append: true }));
    });
}

/** `corpus import <source>`: public datasets named in public.json, and single pulled clips. */
export function addImportCommands(corpus: Command, deps: ImportCliDeps): void {
  const group = corpus.command("import").description("Import public datasets and pulled clips into the corpus root and the manifest");
  for (const [name, importer] of Object.entries(PUBLIC_IMPORTERS)) {
    withPathOptions(group.command(name))
      .description(`Import the ${name} picks from public.json`)
      .action(async (opts: ImportOptions) => runImport(opts, deps, importer));
  }
  addPulled(group, deps);
}

import { existsSync } from "node:fs";
import { CommanderError, type Command } from "commander";
import { CORPUS_DIR_ENV, corpusRoot, defaultManifestPath, defaultSpecDir } from "../paths.js";
import { buildCorpus, resolveSets } from "./build.js";
import type { CommandRunner } from "./command.js";
import { readManifest, writeManifest, type ClipOutcome } from "./manifest.js";
import { loadSpec } from "./spec.js";
import type { SpeechStep } from "./speech.js";
import { CORPUS_REMOTE_ENV, fetchCorpus, pushCorpus } from "./sync.js";
import { verifyCorpus } from "./verify.js";

export type Write = (line: string) => void;

export interface CorpusCliDeps {
  write: Write;
  run: CommandRunner;
  /** Built lazily, so `verify` never loads a TTS engine. */
  speechSteps: () => Promise<ReadonlyMap<string, SpeechStep>>;
  env: Readonly<Record<string, string | undefined>>;
}

/** Exit code when a verify finds a bad or missing blob. */
export const EXIT_VERIFY = 1;

interface PathOptions {
  manifest?: string;
  root?: string;
  set: string[];
}

const withSetOption = (command: Command): Command =>
  command.option("--set <name...>", "sets to cover: core, or gen-tech, gen-turns, gen-noise, gen-quiet, gen-video, gen-keyword, and the rig sets rig-replies and owner-sim, which core leaves out (verify, push and fetch also take any set in the manifest)", ["core"]);

/** `fromManifest` lets verify and sync name the imported sets the manifest holds; build knows only the generated ones. */
function paths(opts: PathOptions, env: CorpusCliDeps["env"], fromManifest = false): { manifest: string; root: string; sets: Set<string> } {
  const manifest = opts.manifest ?? defaultManifestPath();
  const known = fromManifest && existsSync(manifest) ? readManifest(manifest).clips.map((clip) => clip.set) : [];
  return { manifest, root: opts.root ?? corpusRoot({ env }), sets: new Set(resolveSets(opts.set, known)) };
}

function summary(outcomes: readonly ClipOutcome[]): string {
  const counts = new Map<string, number>();
  for (const { status } of outcomes) counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts].map(([status, n]) => `${n} ${status}`).join(", ") || "no clips";
}

function addBuild(corpus: Command, deps: CorpusCliDeps): void {
  withSetOption(corpus.command("build"))
    .description("Generate the clips from the spec files, store their blobs and update the manifest")
    .option("--spec <dir>", "rule files (default: the product's corpus/spec)")
    .option("--manifest <file>", "manifest to compare against and write (default: the product's corpus/manifest.json)")
    .option("--root <dir>", `corpus root (default: $${CORPUS_DIR_ENV}, else the per-user cache)`)
    .option("--update", "adopt drifted bytes instead of keeping the manifest's row")
    .action(async (opts: PathOptions & { spec?: string; update?: boolean }) => {
      const { manifest, root, sets } = paths(opts, deps.env);
      const previous = readManifest(manifest).clips;
      const spec = loadSpec(opts.spec ?? defaultSpecDir());
      const result = await buildCorpus([...sets], { spec, root, speech: await deps.speechSteps(), run: deps.run, previous, update: opts.update ?? false });
      for (const { id, status, detail } of result.outcomes) deps.write(`${status} ${id}${detail ? `: ${detail}` : ""}`);
      writeManifest(manifest, result.manifest);
      deps.write(`${summary(result.outcomes)}; manifest ${manifest}`);
    });
}

function addVerify(corpus: Command, deps: CorpusCliDeps): void {
  withSetOption(corpus.command("verify"))
    .description("Check every blob the manifest names: one PASS or FAIL line per set")
    .option("--manifest <file>", "manifest (default: the product's corpus/manifest.json)")
    .option("--root <dir>", "corpus root")
    .action(async (opts: PathOptions) => {
      const { manifest, root, sets } = paths(opts, deps.env, true);
      if (!existsSync(manifest)) throw new Error(`no manifest at ${manifest}: nothing to verify`);
      const clips = readManifest(manifest).clips.filter((clip) => sets.has(clip.set));
      const result = await verifyCorpus(clips, root, [...sets]);
      for (const line of result.lines) deps.write(line);
      if (!result.ok) throw new CommanderError(EXIT_VERIFY, "corpus.verify", `${result.failures.length} clips failed verify, or a set had no rows`);
    });
}

function addSync(corpus: Command, deps: CorpusCliDeps): void {
  for (const direction of ["push", "fetch"] as const) {
    withSetOption(corpus.command(direction))
      .description(direction === "push" ? "Copy this host's blobs to the remote corpus over ssh" : "Pull missing blobs from the remote corpus over ssh")
      .option("--manifest <file>", "manifest (default: the product's corpus/manifest.json)")
      .option("--root <dir>", "corpus root")
      .option("--remote <host:path>", `rsync remote (default: $${CORPUS_REMOTE_ENV})`)
      .action(async (opts: PathOptions & { remote?: string }) => {
        const { manifest, root, sets } = paths(opts, deps.env, true);
        const remote = opts.remote ?? deps.env[CORPUS_REMOTE_ENV];
        if (!remote) throw new Error(`no remote: pass --remote <host:path> or set ${CORPUS_REMOTE_ENV}`);
        const clips = readManifest(manifest).clips.filter((clip) => sets.has(clip.set));
        const sync = { run: deps.run, root, remote };
        if (direction === "fetch") deps.write(`fetched ${(await fetchCorpus(clips, sync)).fetched.length} blobs`);
        else reportPush(await pushCorpus(clips, sync), deps.write);
      });
  }
}

function reportPush(result: Awaited<ReturnType<typeof pushCorpus>>, write: Write): void {
  write(`pushed ${result.pushed.length} blobs`);
  if (result.absent.length > 0) write(`not on this host or corrupt: ${result.absent.length} (run corpus verify)`);
}

/** The `corpus` command group; import commands attach to the group this returns. */
export function addCorpusCommands(program: Command, deps: CorpusCliDeps): Command {
  const corpus = program.command("corpus").description("Build, verify and sync the test corpus");
  addBuild(corpus, deps);
  addVerify(corpus, deps);
  addSync(corpus, deps);
  return corpus;
}

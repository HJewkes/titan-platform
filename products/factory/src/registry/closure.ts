import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { recordedBumps, type BumpRow } from "./bumps.js";
import { isFactEntry, type StepEntry } from "./entry.js";
import { schemaHash } from "./registry.js";

/** Three properties of the registry source, so a row changes only in a PR that edits its step, never when main moves (TP-5732). */
interface LockRow {
  body: string;
  schemaHash: string;
  declaredBump: number;
}
type ClosureLock = Readonly<Record<string, LockRow>>;
/** A row from before lock v2: it names no body, and its bump already counts the bump rows. */
interface SummedRow {
  schemaHash: string;
  bump: number;
}
export type BaseLock = Readonly<Record<string, LockRow | SummedRow>>;
/** One change's edit to a step's closure: as a moved step it is computed, as an attestation row it is claimed. */
export interface StepDelta {
  step: string;
  delta: string;
}

const COMPILER_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  resolveJsonModule: true,
  allowJs: true,
};
const WORKSPACE_DIST = /^((?:packages|products|apps)\/[^/]+)\/dist\/(.+?)(?:\.d)?\.[cm]?[jt]s$/;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts"];

const sha256 = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");
const repoPath = (root: string, file: string): string => relative(root, file).split(sep).join("/");

/** A workspace package resolves to its built `dist`; the closure hashes the `src` file that build came from. */
function sourceOf(root: string, resolved: string, tracked: ReadonlySet<string>): string | undefined {
  const real = realpathSync(resolved);
  const path = repoPath(root, real);
  if (path.includes("node_modules/")) return tracked.has(path) ? real : undefined;
  // A worktree nested in another checkout falls back to that checkout's links when its own are missing.
  if (path.startsWith("..")) throw new Error(`closure: ${path} is outside the repo; run \`pnpm install\` here`);
  const dist = WORKSPACE_DIST.exec(path);
  if (!dist) return real;
  const stems = [dist[2]!, `${dist[2]}/index`];
  const source = stems.flatMap((stem) => SOURCE_EXTENSIONS.map((ext) => join(root, dist[1]!, "src", `${stem}${ext}`))).find(existsSync);
  if (!source) throw new Error(`closure: ${path} has no source under ${dist[1]}/src`);
  return source;
}

/** Throws on an import that does not resolve: dropping it would shorten the closure, and a moved step would read as unmoved. */
function importsOf(root: string, file: string, tracked: ReadonlySet<string>): string[] {
  const { importedFiles } = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
  return importedFiles.flatMap(({ fileName }) => {
    const resolved = ts.resolveModuleName(fileName, file, COMPILER_OPTIONS, ts.sys).resolvedModule;
    if (!resolved && isBuiltin(fileName)) return [];
    if (!resolved) throw new Error(`closure: ${repoPath(root, file)} imports ${fileName}, which does not resolve; run \`pnpm install\` and \`pnpm build\``);
    const source = sourceOf(root, resolved.resolvedFileName, tracked);
    return source ? [source] : [];
  });
}

/**
 * The repo files `bodyPath` reaches by import, itself included: relative imports and workspace sources. A file under
 * node_modules is third-party unless `tracked` names it, since a committed one is this repo's own code.
 */
export function closureOf(repoRoot: string, bodyPath: string, tracked: ReadonlySet<string> = new Set()): { files: string[]; hash: string } {
  const root = realpathSync(repoRoot);
  const seen = new Set<string>();
  const queue = [join(root, bodyPath)];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...importsOf(root, file, tracked));
  }
  const lines = [...seen].map((file) => `${repoPath(root, file)}\0${sha256(readFileSync(file))}`).sort();
  return { files: lines.map((line) => line.split("\0")[0]!), hash: sha256(lines.join("\n")) };
}

/** The lock the registry implies now: one row per fact entry. `entries` carry their declared bumps, without the bump rows. */
export function computeLock(entries: readonly StepEntry[]): ClosureLock {
  const rows = entries.filter(isFactEntry).map((entry) => [entry.name, { body: entry.body, schemaHash: schemaHash(entry), declaredBump: entry.version.bump }] as const);
  return Object.fromEntries([...rows].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export interface ChangeFacts {
  /** The base's committed lock; undefined when the base has none. */
  base: BaseLock | undefined;
  committed: ClosureLock;
  computed: ClosureLock;
  /** Delta rows in the tree that the base lacks; `landed` are the base's own, which never pass a step. */
  added: readonly StepDelta[];
  landed: readonly StepDelta[];
  bumps: { base: readonly BumpRow[]; head: readonly BumpRow[] };
}

interface VersionChange {
  schema: boolean;
  /** How far the step's whole bump, declared plus rows, rose over the base's. */
  bump: number;
}

function versionChange({ base, committed, bumps }: ChangeFacts, step: string): VersionChange | undefined {
  const [before, row] = [base?.[step], committed[step]];
  if (!before || !row) return undefined;
  const baseBump = "bump" in before ? before.bump : before.declaredBump + recordedBumps(bumps.base, step);
  return { schema: before.schemaHash !== row.schemaHash, bump: row.declaredBump + recordedBumps(bumps.head, step) - baseBump };
}

const sameDelta = (a: StepDelta, b: StepDelta): boolean => a.step === b.step && a.delta === b.delta;
const label = ({ step, delta }: StepDelta): string => `${step}@${delta.slice(0, 12)}`;

/** Each step the change moves with neither a new schema hash, a higher bump, nor a row this change adds for exactly its delta. */
function unversioned(facts: ChangeFacts, moved: readonly StepDelta[]): string[] {
  return moved.flatMap((move) => {
    const version = versionChange(facts, move.step);
    if (!version || version.schema || version.bump > 0 || facts.added.some((row) => sameDelta(row, move))) return [];
    if (facts.landed.some((row) => sameDelta(row, move))) return [`${label(move)}: the base already holds a row for this delta, and a landed row never passes a later change; bump the step's version`];
    return [`${label(move)}: this change moves the step's import closure; bump its version, or attest delta ${move.delta} with \`pnpm registry:closure --attest ${move.step}\``];
  });
}

/** Added rows that claim something other than this change's own delta, or an unchanged step beside a new version (TP-6480). */
function misclaimed(facts: ChangeFacts, moved: readonly StepDelta[]): string[] {
  return facts.added.flatMap((row) => {
    if (!facts.committed[row.step]) return [`${label(row)}: attests ${row.step}, which is not a fact step of closure.lock.json`];
    const version = versionChange(facts, row.step);
    if (version && (version.schema || version.bump !== 0)) return [`${label(row)}: attests ${row.step} unchanged, but this branch changes its version; drop the row`];
    const move = moved.find(({ step }) => step === row.step);
    if (!move) return [`${label(row)}: attests ${row.step}, whose closure this change does not move; drop the row`];
    return sameDelta(row, move) ? [] : [`${label(row)}: attests a delta that is not this change's; ${row.step}'s is ${move.delta}, so drop the row and attest that`];
  });
}

/** The verdict: the committed lock equals the computed one, every moved step is versioned or attested, and every added row is true of this change. */
export function checkClosures(facts: ChangeFacts, moved: readonly StepDelta[]): { failures: string[]; notices: string[] } {
  const stale = JSON.stringify(facts.committed) === JSON.stringify(facts.computed) ? [] : ["closure.lock.json is stale; run `pnpm registry:closure --write`"];
  if (!facts.base) return { failures: stale, notices: ["no base closure lock; every step passes this once"] };
  return { failures: [...stale, ...unversioned(facts, moved), ...misclaimed(facts, moved)], notices: [] };
}

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { z } from "zod";
import { changedLinks, type ChangedLink } from "./closure-links.js";
import { checkClosures, closureOf, type BaseLock, type ChangeFacts, type StepDelta } from "./closure.js";

interface FactStep {
  name: string;
  body: string;
}

interface Change {
  path: string;
  symlink: boolean;
}

/** Everything git config, attributes or the environment could vary is pinned, so one change hashes the same on every host. */
const PATCH_FLAGS = ["--text", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--diff-algorithm=histogram", "--indent-heuristic", "--inter-hunk-context=0", "-U0"];
const SYMLINK_MODE = "120000";
const WORKSPACE_PACKAGE = /^(?:(?:packages|products|apps)\/(?:.+\/)?)?package\.json$/;
/** `typings` and `typesVersions` too: the closure walk resolves as TypeScript does, and TypeScript reads both. */
const RESOLUTION_FIELDS = ["name", "exports", "main", "module", "types", "typings", "typesVersions", "imports"];
const SOURCE_FILE = /(?:\.d)?\.[cm]?[jt]sx?$/;
const NODE_MODULES = /(?:^|\/)node_modules(?:\/|$)/;
/** Where an import lands without the file becoming a member: node_modules reads as third-party, and a `dist` as its `src`. */
const UNWALKED = [NODE_MODULES, /^(?:packages|products|apps)\/[^/]+\/dist\//];
const LOCKFILE = "pnpm-lock.yaml";
const MAX_GIT_OUTPUT = 512 * 1024 * 1024;

type Git = (args: readonly string[], encoding?: BufferEncoding) => string;

const gitAt = (root: string): Git => (args, encoding = "utf8") =>
  // GIT_DIFF_OPTS overrides -U0, so an inherited one would put context lines in the patch.
  execFileSync("git", args, { cwd: root, encoding, maxBuffer: MAX_GIT_OUTPUT, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_DIFF_OPTS: "" } });

function changesOf(git: Git, base: string, tree: string): Change[] {
  const fields = git(["diff-tree", "-r", "-z", "--raw", "--no-renames", base, tree]).split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode, newMode] = fields[i]!.slice(1).split(" ");
    changes.push({ path: fields[i + 1]!, symlink: oldMode === SYMLINK_MODE || newMode === SYMLINK_MODE });
  }
  return changes;
}

/** The added and removed lines of one file, verbatim; hunk headers go, since main moves them without touching the change. */
function patchLines(git: Git, base: string, tree: string, path: string): string[] {
  // latin1 maps every byte to its own character, so two different invalid UTF-8 sequences never read the same.
  const patch = git(["diff-tree", "-r", "-p", ...PATCH_FLAGS, base, tree, "--", `:(top,literal)${path}`], "latin1");
  const lines: string[] = [];
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@ ")) inHunk = true;
    else if (inHunk && line !== "") lines.push(line);
  }
  return lines;
}

/** A file's text in `tree`, or undefined where the tree lacks it. */
function textIn(git: Git, tree: string, path: string): string | undefined {
  if (git(["ls-tree", "--name-only", tree, "--", `:(top,literal)${path}`]) === "") return undefined;
  return git(["cat-file", "blob", `${tree}:${path}`]);
}

function resolutionFields(git: Git, tree: string, path: string): string {
  const text = textIn(git, tree, path);
  if (text === undefined) return "";
  const manifest = z.record(z.string(), z.unknown()).parse(JSON.parse(text));
  return JSON.stringify(RESOLUTION_FIELDS.map((field) => manifest[field] ?? null));
}

/** Changes that can point an unchanged import at another file, so no step's member list alone can rule them out. */
function movesEveryStep(git: Git, base: string, tree: string, change: Change): boolean {
  if (change.symlink || UNWALKED.some((pattern) => pattern.test(change.path))) return true;
  return WORKSPACE_PACKAGE.test(change.path) && resolutionFields(git, base, change.path) !== resolutionFields(git, tree, change.path);
}

/** `x.ts`, `x.js` and `x/index.ts` answer one import, so adding or deleting one can redirect it. */
const importStem = (path: string): string => path.replace(SOURCE_FILE, "").replace(/\/index$/, "");

function stepInputs(changes: readonly Change[], everyStep: ReadonlySet<string>, members: readonly string[]): string[] {
  const memberPaths = new Set(members);
  const stems = new Set(members.map(importStem));
  const moves = ({ path }: Change): boolean => everyStep.has(path) || memberPaths.has(path) || (SOURCE_FILE.test(path) && stems.has(importStem(path)));
  return changes.filter(moves).map(({ path }) => path).sort();
}

function linkChanges(git: Git, base: string, tree: string, changes: readonly Change[]): ChangedLink[] {
  if (!changes.some(({ path }) => path === LOCKFILE)) return [];
  return changedLinks(textIn(git, base, LOCKFILE), textIn(git, tree, LOCKFILE));
}

/** Each step the change from `base` to `tree` moves, with the hash of what moved it. */
function movedSteps(git: Git, root: string, base: string, tree: string, steps: readonly FactStep[], baseLock: BaseLock): StepDelta[] {
  const changes = changesOf(git, base, tree);
  const everyStep = new Set(changes.filter((change) => movesEveryStep(git, base, tree, change)).map(({ path }) => path));
  const committedModules = new Set(git(["ls-tree", "-r", "-z", "--name-only", tree]).split("\0").filter((path) => NODE_MODULES.test(path)));
  const links = linkChanges(git, base, tree, changes);
  return steps.flatMap(({ name, body }) => {
    const members = closureOf(root, body, committedModules).files;
    const inputs = stepInputs(changes, everyStep, members);
    const relinked = links.filter(({ importer }) => importer === "." || members.some((path) => path.startsWith(`${importer}/`)));
    const row = baseLock[name];
    // A v1 row names no body, so a body that moved to another module is seen only against a v2 base.
    const before = row && "body" in row ? row.body : undefined;
    const bodyMove = before === undefined || before === body ? [] : [before, body];
    if (inputs.length === 0 && bodyMove.length === 0 && relinked.length === 0) return [];
    // JSON frames each path and line, so no two different changes serialise alike.
    const content = JSON.stringify([bodyMove, inputs.map((path) => [path, patchLines(git, base, tree, path)]), relinked]);
    return [{ step: name, delta: createHash("sha256").update(content).digest("hex") }];
  });
}

/** The tree HEAD merged into `base` gives: HEAD's own tree on a pull request's merge commit, a trial merge on a branch. */
function mergedTree(git: Git, base: string): string | undefined {
  try {
    return git(["merge-tree", "--write-tree", base, "HEAD"]).trim();
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 1) return undefined;
    throw error;
  }
}

interface DeltaRead {
  moved: StepDelta[];
  notices: string[];
  /** Why no delta could be computed; nothing is known to be unmoved then, so the check fails on it. */
  failures: string[];
}

/**
 * Each fact step this change moves and the delta that identifies the change: a hash over the changed lines of the
 * step's closure, which main moving the same closure leaves alone (TP-5732).
 */
export function closureDeltas(root: string, baseRef: string, steps: readonly FactStep[], baseLock: BaseLock = {}): DeltaRead {
  try {
    const git = gitAt(root);
    const base = git(["rev-parse", "--verify", `${baseRef}^{commit}`]).trim();
    const tree = mergedTree(git, base);
    if (tree === undefined) return { moved: [], notices: [], failures: [`delta not computed: HEAD conflicts with ${baseRef}; merge it first`] };
    const moved = movedSteps(git, root, base, tree, steps, baseLock);
    const onMerge = tree === git(["rev-parse", "HEAD^{tree}"]).trim();
    return { moved, notices: onMerge ? [] : [`delta closures were walked on HEAD, which lacks commits of ${baseRef}; a pull request's CI run walks the merge`], failures: [] };
  } catch (error) {
    return { moved: [], notices: [], failures: [`delta not computed: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`] };
  }
}

/** The whole check of HEAD against `baseRef`: the deltas, then the verdict on them; an unread delta fails before any verdict. */
export function checkChange(root: string, baseRef: string, steps: readonly FactStep[], facts: ChangeFacts): { failures: string[]; notices: string[] } {
  const read = closureDeltas(root, baseRef, steps, facts.base);
  if (read.failures.length > 0) return { failures: read.failures, notices: read.notices };
  const { failures, notices } = checkClosures(facts, read.moved);
  return { failures, notices: [...notices, ...read.moved.map(({ step, delta }) => `delta ${step}@${delta.slice(0, 12)}`), ...read.notices] };
}

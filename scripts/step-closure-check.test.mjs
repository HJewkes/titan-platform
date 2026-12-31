import { expect, it } from "vitest";
import { ATTESTATIONS_DIR, BUMPS_DIR, LEGACY_ATTESTATIONS_PATH, LOCK_PATH, attestationFor, readBaseAttestations, readPrNumber, resolveBase, runCheck } from "./step-closure-check.mjs";

const lock = (schemaHash = "schema-1") => JSON.stringify({ "ci-wait": { body: "src/ci-wait.ts", schemaHash, declaredBump: 0 } });
const passing = () => ({ failures: [], notices: [] });
/** A working tree of `files`: `listDir` names a directory's direct entries, `readFile` throws for a path not there. */
function tree(files) {
  const readFile = (path) => {
    if (!(path in files)) throw new Error(`ENOENT: ${path}`);
    return files[path];
  };
  const listDir = (dir) => [...new Set(Object.keys(files).filter((path) => path.startsWith(`${dir}/`)).map((path) => path.slice(dir.length + 1).split("/")[0]))];
  return { readFile, listDir };
}

const DELTA_A = "a".repeat(64);
const DELTA_B = "b".repeat(64);
const deltaRow = (step, delta) => ({ step, delta });
const deltaPath = ({ step, delta }) => `${ATTESTATIONS_DIR}/${step}-${delta.slice(0, 12)}.json`;

/** Attestation files as they are written: a delta row in its own file, closure rows grouped in one file per PR. */
function fileRows(rows) {
  const files = {};
  for (const row of rows) {
    const path = "delta" in row ? deltaPath(row) : `${ATTESTATIONS_DIR}/${row.pr}.json`;
    files[path] = JSON.stringify([...JSON.parse(files[path] ?? "[]"), row]);
  }
  return files;
}

const capture = () => {
  const seen = {};
  return { seen, check: (received) => {
    Object.assign(seen, received);
    return passing();
  } };
};

/** A git whose refs each hold their own files, keyed `ref` to repo path to content; every ref holds the lock. */
function gitWithRefs(filesByRef) {
  const at = (ref) => ({ [LOCK_PATH]: lock(), ...filesByRef[ref] });
  return (args) => {
    if (args[0] === "ls-tree") return Object.keys(at(args[2])).filter((path) => path.startsWith(args[3])).join("\n");
    if (args[0] !== "show") return "";
    const [ref, path] = args[1].split(":");
    if (at(ref)[path] === undefined) throw new Error(`path ${path} does not exist in ${ref}`);
    return at(ref)[path];
  };
}

it("the check reads the base lock from origin/main, not the working tree", () => {
  const { seen: input, check } = capture();

  runCheck({ git: gitWithRefs({ "origin/main": { [LOCK_PATH]: lock("base-schema") } }), ...tree({ [LOCK_PATH]: lock("head-schema") }), check, base: "origin/main" });

  expect(input.base["ci-wait"].schemaHash).toBe("base-schema");
  expect(input.committed["ci-wait"].schemaHash).toBe("head-schema");
});

it("a base with no lock yet hands the check no base", () => {
  const { seen: input, check } = capture();

  runCheck({ git: () => "", ...tree({ [LOCK_PATH]: lock() }), check, base: "origin/main" });

  expect(input.base).toBeUndefined();
});

it.each([LOCK_PATH, ATTESTATIONS_DIR, BUMPS_DIR])("a base whose %s cannot be read throws rather than reading as empty", (unreadable) => {
  const readable = gitWithRefs({});
  const git = (args) => {
    if (args[0] === "ls-tree" && args[3].startsWith(unreadable)) throw new Error("bad object");
    return readable(args);
  };

  expect(() => runCheck({ git, ...tree({ [LOCK_PATH]: lock() }), check: passing, base: "origin/main" })).toThrow("bad object");
});

const row = (step, closure, pr) => ({ step, closure, pr });
const CLOSURE_A = "aaaaaaaaaaaa0000000000000000";
const CLOSURE_B = "bbbbbbbbbbbb1111111111111111";

function checkRows({ baseRows = [], headRows = [], prNumber = 8, headFiles = fileRows(headRows) }) {
  const { seen, check } = capture();
  const result = runCheck({ git: gitWithRefs({ "origin/main": fileRows(baseRows) }), ...tree({ [LOCK_PATH]: lock(), ...headFiles }), check, base: "origin/main", prNumber });
  return { ...result, input: seen };
}

it("only a delta row the base lacks is handed on as added; the base's own are handed on as landed", () => {
  const [old, own] = [deltaRow("ci-wait", DELTA_A), deltaRow("ci-wait", DELTA_B)];

  const result = checkRows({ baseRows: [old], headRows: [old, own] });

  expect(result.input).toMatchObject({ added: [own], landed: [old] });
  expect(result.failures).toEqual([]);
  expect(result.notices).toEqual(["attest required: ci-wait@bbbbbbbbbbbb"]);
});

it("an added closure row fails and names the command, whichever PR it names", () => {
  for (const pr of [7, 8]) {
    const result = checkRows({ headRows: [row("ci-wait", CLOSURE_A, pr)] });

    expect(result.failures).toEqual([expect.stringContaining("pnpm registry:closure --attest ci-wait")]);
    expect(result.input.added).toEqual([]);
  }
});

it("a closure row already on the base stays without a failure", () => {
  const old = row("ci-wait", CLOSURE_A, 3);

  expect(checkRows({ baseRows: [old], headRows: [old] }).failures).toEqual([]);
});

const branchPath = `${ATTESTATIONS_DIR}/agent-chat~impl-a.json`;
const branchRow = { step: "ci-wait", closure: CLOSURE_A, branch: "agent-chat/impl-a" };

it("a branch file already on the base stays without a failure", () => {
  const file = { [branchPath]: JSON.stringify([branchRow]) };
  const git = gitWithRefs({ "origin/main": file });

  const result = runCheck({ git, ...tree({ [LOCK_PATH]: lock(), ...file }), check: passing, base: "origin/main", prNumber: 8 });

  expect(result).toEqual({ failures: [], notices: [] });
});

it.each([
  ["a closure row", branchRow],
  ["a delta row naming the branch", { ...deltaRow("ci-wait", DELTA_A), branch: "agent-chat/impl-a" }],
])("an added branch file holding %s fails, names the command and vouches for nothing", (_label, added) => {
  const result = checkRows({ headFiles: { [branchPath]: JSON.stringify([added]) } });

  expect(result.failures).toEqual([expect.stringMatching(/agent-chat~impl-a\.json adds a closure row.*--attest ci-wait/)]);
  expect(result.input.added).toEqual([]);
});

it.each([
  ["another branch", { ...branchRow, branch: "agent-chat/other" }],
  ["a PR as well", { ...branchRow, pr: 8 }],
  ["its branch in pr", { step: "ci-wait", closure: CLOSURE_A, pr: "agent-chat/impl-a" }],
])("a branch file whose row names %s fails", (_label, content) => {
  const result = checkRows({ headFiles: { [branchPath]: JSON.stringify([content]) } });

  expect(result.failures).toContainEqual(expect.stringContaining(`${branchPath}: a row names`));
});

it("a bump file named for a branch fails, since bumps are summed per PR number", () => {
  const path = `${BUMPS_DIR}/agent-chat~impl-a.json`;

  expect(checkRows({ headFiles: { [path]: "[]" } }).failures).toEqual([`${path}: not a <pr>.json bumps file`]);
});

const NAMED = `${ATTESTATIONS_DIR}/ci-wait-aaaaaaaaaaaa.json`;
it.each([
  ["another step", [deltaRow("merge", DELTA_A)]],
  ["another delta", [deltaRow("ci-wait", DELTA_B)]],
  ["a short delta", [deltaRow("ci-wait", DELTA_A.slice(0, 12))]],
  ["a delta and a closure", [{ ...deltaRow("ci-wait", DELTA_A), closure: CLOSURE_A }]],
  ["two rows", [deltaRow("ci-wait", DELTA_A), deltaRow("ci-wait", DELTA_A)]],
  ["no array", deltaRow("ci-wait", DELTA_A)],
])("a delta file holding %s fails and vouches for nothing", (_label, content) => {
  const result = checkRows({ headFiles: { [NAMED]: JSON.stringify(content) } });

  expect(result.failures).toEqual([`${NAMED}: must hold one { step, delta } row whose step and delta its name gives`]);
  expect(result.input.added).toEqual([]);
});

it("a delta row in a <pr>.json file vouches for nothing", () => {
  const result = checkRows({ headFiles: { [`${ATTESTATIONS_DIR}/8.json`]: JSON.stringify([{ ...deltaRow("ci-wait", DELTA_A), pr: 8 }]) } });

  expect(result.failures).toHaveLength(1);
  expect(result.input.added).toEqual([]);
});

it("the PR number comes from the pull_request event payload", () => {
  const event = JSON.stringify({ pull_request: { number: 42 } });

  expect(readPrNumber({ GITHUB_EVENT_PATH: "/event.json" }, () => event)).toBe(42);
  expect(readPrNumber({}, () => event)).toBeUndefined();
});

it("the base is argv, then CLOSURE_BASE, then the PR base, then origin/main", () => {
  const env = { CLOSURE_BASE: "origin/env", GITHUB_BASE_REF: "pr-base" };

  expect(resolveBase(["origin/arg"], env)).toBe("origin/arg");
  expect(resolveBase([], env)).toBe("origin/env");
  expect(resolveBase([], { GITHUB_BASE_REF: "pr-base" })).toBe("origin/pr-base");
  expect(resolveBase([], {})).toBe("origin/main");
});

it("a row in a file named for another PR fails", () => {
  const landed = { [`${ATTESTATIONS_DIR}/9.json`]: JSON.stringify([row("ci-wait", CLOSURE_A, 8)]) };

  expect(checkRows({ headFiles: landed }).failures).toContain(`${ATTESTATIONS_DIR}/9.json: a row names PR 8; it belongs in 8.json`);
});

it("a file in the attestations directory that no row file could be fails", () => {
  const result = checkRows({ headFiles: { [`${ATTESTATIONS_DIR}/notes.json`]: "[]" } });

  expect(result.failures).toEqual([`${ATTESTATIONS_DIR}/notes.json: not a <step>-<delta12>.json or <pr>.json attestations file`]);
});

it("the retired single attestations file left in the tree fails", () => {
  const result = checkRows({ headFiles: { [LEGACY_ATTESTATIONS_PATH]: "[]" } });

  expect(result.failures).toEqual([`${LEGACY_ATTESTATIONS_PATH} is retired; move its rows to ${ATTESTATIONS_DIR}/<pr>.json`]);
});

it("a base from before the per-PR files is read from its single file, so migrated rows are not added", () => {
  const old = [row("ci-wait", CLOSURE_A, 3), row("merge", CLOSURE_B, 4)];
  const git = gitWithRefs({ "origin/main": { [LEGACY_ATTESTATIONS_PATH]: JSON.stringify(old) } });

  expect(readBaseAttestations(git, "origin/main")).toEqual(old);
  const result = runCheck({ git, ...tree({ [LOCK_PATH]: lock(), ...fileRows(old) }), check: passing, base: "origin/main", prNumber: 8 });
  expect(result).toEqual({ failures: [], notices: [] });
});

const readOf = (moved, failures = []) => ({ moved, failures, notices: [] });

it("--attest names the file for the step's delta and holds the one row the check reads back", () => {
  const own = deltaRow("ci-wait", DELTA_A);

  const file = attestationFor("ci-wait", readOf([own]), []);

  expect(file.path).toBe(NAMED);
  expect(checkRows({ headFiles: { [file.path]: file.content } }).input.added).toEqual([own]);
});

it("--attest writes nothing for an unmoved step, a landed delta or a delta that was not computed", () => {
  const own = deltaRow("ci-wait", DELTA_A);

  expect(attestationFor("merge", readOf([own]), [])).toEqual({ failures: ["no committed change moves merge; moved steps: ci-wait"] });
  expect(attestationFor("ci-wait", readOf([own]), [own])).toEqual({ failures: [expect.stringContaining("bump the step's version")] });
  expect(attestationFor("ci-wait", readOf([], ["delta not computed: x"]), [])).toEqual({ failures: ["delta not computed: x"] });
});

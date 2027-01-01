import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_MUTATION_NAME, MAX_MUTATIONS } from "../packages/fix-proof/dist/index.js";
import { findProblems, sidecarsOfChanged, specProblem, testFileOf, testNamesOf, unmatchedKills } from "./mutation-kills-audit.mjs";

const report = (...fullNames) => ({ testResults: [{ name: "/repo/src/a.test.ts", assertionResults: fullNames.map((fullName) => ({ fullName, status: "passed" })) }] });
const sidecar = (...kills) => ({ v: 1, mutations: [{ name: "flip", file: "src/a.ts", find: "x", replace: "y", kills }] });
const mutant = (name) => ({ name, file: "src/a.ts", find: "x", replace: "y", kills: ["adder adds"] });
const specText = (...names) => JSON.stringify({ v: 1, mutations: names.map(mutant) });
const PATH = "src/a.test.mutations.json";

describe("specProblem", () => {
  it("accepts a sidecar fix-proof would run", () => {
    expect(specProblem(PATH, specText("flip", "drop"))).toBeNull();
  });

  it("refuses a mutation name over fix-proof's length cap, naming the file and the mutation", () => {
    const problem = specProblem(PATH, specText("flip", "n".repeat(MAX_MUTATION_NAME + 1)));

    expect(problem).toBe(`${PATH}: mutation spec: mutations[1].name is over ${MAX_MUTATION_NAME} characters`);
  });

  it("refuses a sidecar holding more mutants than fix-proof's cap", () => {
    const names = Array.from({ length: MAX_MUTATIONS + 1 }, (_, index) => `m${index}`);

    expect(specProblem(PATH, specText(...names))).toBe(`${PATH}: mutation spec: spec.mutations must hold 1 to ${MAX_MUTATIONS} mutations`);
  });

  it("refuses text that is not JSON instead of throwing", () => {
    expect(specProblem(PATH, "{")).toMatch(/^src\/a\.test\.mutations\.json: mutation spec: /);
  });
});

describe("findProblems", () => {
  const config = { tests: [], carry: [] };
  const text = specText("flip");

  it("a sidecar whose find is absent from its target fails the audit", () => {
    const problems = findProblems(PATH, text, () => "const y = 1;", config);

    expect(problems).toEqual([`${PATH}: mutation flip: find does not occur in src/a.ts at head`]);
  });

  it("names a target that does not exist", () => {
    expect(findProblems(PATH, text, () => null, config)).toEqual([`${PATH}: mutation flip: src/a.ts does not exist at head`]);
  });

  it("refuses a find that occurs more than once", () => {
    expect(findProblems(PATH, text, () => "x x", config)).toEqual([`${PATH}: mutation flip: find occurs more than once in src/a.ts at head`]);
  });

  it("accepts a find that occurs once in its target", () => {
    expect(findProblems(PATH, text, () => "const x = 1;", config)).toEqual([]);
  });
});

describe("the audit command", () => {
  it("fails a sidecar fix-proof refuses and still reports its kill problems", () => {
    const dir = mkdtempSync(join(tmpdir(), "mutation-kills-audit-test-"));
    try {
      const path = join(dir, "a.test.mutations.json");
      writeFileSync(path, specText("n".repeat(MAX_MUTATION_NAME + 1)));

      const run = spawnSync(process.execPath, [fileURLToPath(new URL("./mutation-kills-audit.mjs", import.meta.url)), path], { encoding: "utf8" });

      expect(run.status).toBe(1);
      expect(run.stdout.split("\n")).toEqual([
        `${path}: mutation spec: mutations[0].name is over ${MAX_MUTATION_NAME} characters`,
        `${path}: no single test file beside it`,
        "1 sidecars, 2 problems",
        "",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the --finds run", () => {
  it("fails a tracked-style sidecar whose find is absent from its target, without running tests", () => {
    const dir = mkdtempSync(join(tmpdir(), "mutation-kills-audit-test-"));
    try {
      const path = join(dir, "a.test.mutations.json");
      writeFileSync(path, specText("flip"));

      const run = spawnSync(process.execPath, [fileURLToPath(new URL("./mutation-kills-audit.mjs", import.meta.url)), "--finds", path], { encoding: "utf8" });

      expect(run.status).toBe(1);
      expect(run.stdout.split("\n")).toEqual([`${path}: mutation flip: src/a.ts does not exist at head`, "1 sidecars, 1 problems", ""]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the --finds run and the mutation cap", () => {
  const runFinds = (count) => {
    const dir = mkdtempSync(join(tmpdir(), "mutation-kills-audit-test-"));
    try {
      const path = join(dir, "a.test.mutations.json");
      writeFileSync(path, specText(...Array.from({ length: count }, (_, index) => `m${index}`)));
      const run = spawnSync(process.execPath, [fileURLToPath(new URL("./mutation-kills-audit.mjs", import.meta.url)), "--finds", path], { encoding: "utf8" });
      return { path, lines: run.stdout.split("\n") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("fails a sidecar over the cap, naming the file and the cap", () => {
    const { path, lines } = runFinds(MAX_MUTATIONS + 1);

    expect(lines).toContain(`${path}: mutation spec: spec.mutations must hold 1 to ${MAX_MUTATIONS} mutations`);
  });

  it("raises no cap problem for a sidecar at the cap", () => {
    const { lines } = runFinds(MAX_MUTATIONS);

    expect(lines.filter((line) => line.includes("must hold"))).toEqual([]);
  });
});

describe("the sidecar:kills run", () => {
  // The fixture sits under scripts/ because the audit runs vitest on the paired test file, and only the repo's own
  // config includes it; the directory is removed after each run.
  const runKills = (kill) => {
    const dir = mkdtempSync(join(fileURLToPath(new URL(".", import.meta.url)), "kills-fixture-"));
    try {
      writeFileSync(join(dir, "a.mjs"), "export const x = 1;\n");
      writeFileSync(join(dir, "a.test.mjs"), 'import { it } from "vitest";\nit("adds", () => {});\n');
      const mutation = { name: "flip", file: relative(process.cwd(), join(dir, "a.mjs")), find: "x = 1", replace: "x = 2", kills: [kill] };
      const path = join(dir, "a.test.mutations.json");
      writeFileSync(path, JSON.stringify({ v: 1, mutations: [mutation] }));
      const run = spawnSync("pnpm", ["run", "--silent", "sidecar:kills", path], { encoding: "utf8" });
      return { status: run.status, lines: run.stdout.split("\n"), path };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("exits non-zero for a kill that names no test", () => {
    const { status, lines, path } = runKills("no such test");

    expect(status).toBe(1);
    expect(lines).toContain(`${path}: mutation "flip" kills "no such test", which names no test`);
  });

  it("exits zero when every kill names a test", () => {
    const { status, lines } = runKills("adds");

    expect(status).toBe(0);
    expect(lines).toContain("1 sidecars, 0 problems");
  });
});

describe("the --base run", () => {
  const runBase = (base) => {
    const dir = mkdtempSync(join(tmpdir(), "mutation-kills-audit-test-"));
    try {
      const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
      git("init", "--quiet");
      git("commit", "--quiet", "--allow-empty", "-m", "seed");
      const script = fileURLToPath(new URL("./mutation-kills-audit.mjs", import.meta.url));
      return spawnSync(process.execPath, [script, "--base", base], { cwd: dir, encoding: "utf8" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("exits non-zero with git's error for a base that does not resolve", () => {
    const run = runBase("no-such-ref");

    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/git diff .*no-such-ref\.\.\.HEAD.* failed.*fatal: /s);
    expect(run.stdout).not.toContain("0 problems");
  });

  it("exits zero for a base that resolves and changes nothing", () => {
    const run = runBase("HEAD");

    expect(run.status).toBe(0);
    expect(run.stdout).toBe("0 sidecars, 0 problems\n");
  });
});

describe("a sidecar-only edit", () => {
  // Under scripts/ so vitest resolves from the repo's node_modules. Its own git repo gives the diff a base, and its own
  // config makes it vitest's root.
  const runAfterSidecarEdit = (...kills) => {
    const dir = mkdtempSync(join(fileURLToPath(new URL(".", import.meta.url)), "kills-fixture-"));
    try {
      const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
      const commit = (names) => {
        const mutation = { name: "flip", file: "a.mjs", find: "x = 1", replace: "x = 2", kills: names };
        writeFileSync(join(dir, "a.test.mutations.json"), JSON.stringify({ v: 1, mutations: [mutation] }));
        git("add", ".");
        git("commit", "--quiet", "-m", "fixture");
      };
      writeFileSync(join(dir, "vitest.config.mjs"), "export default {};\n");
      writeFileSync(join(dir, "a.mjs"), "export const x = 1;\n");
      writeFileSync(join(dir, "a.test.mjs"), 'import { it } from "vitest";\nit("adds", () => {});\n');
      git("init", "--quiet");
      commit(["adds"]);
      commit(kills);
      const script = fileURLToPath(new URL("./mutation-kills-audit.mjs", import.meta.url));
      const run = spawnSync(process.execPath, [script, "--base", "HEAD~1"], { cwd: dir, encoding: "utf8" });
      return { status: run.status, lines: run.stdout.split("\n") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("exits 1 when the edit adds a kill that names no test", () => {
    const { status, lines } = runAfterSidecarEdit("adds", "no such test");

    expect(lines).toEqual(['a.test.mutations.json: mutation "flip" kills "no such test", which names no test', "1 sidecars, 1 problems", ""]);
    expect(status).toBe(1);
  });
});

describe("the sidecars a run picks", () => {
  // Two test files per sidecar stem make the audit report the sidecar without running vitest, so the problem lines
  // show which sidecars the arguments picked. Only one of the two changes after origin/main, so it is listed once.
  const picked = (...args) => {
    const dir = mkdtempSync(join(tmpdir(), "mutation-kills-audit-test-"));
    try {
      const git = (...gitArgs) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...gitArgs], { cwd: dir });
      const commit = (...files) => {
        for (const file of files) writeFileSync(join(dir, file), file.endsWith(".json") ? specText("flip") : "");
        git("add", ".");
        git("commit", "--quiet", "-m", "fixture");
      };
      git("init", "--quiet");
      commit("old.test.ts", "old.test.mjs", "old.test.mutations.json", "new.test.ts");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      commit("new.test.mjs", "new.test.mutations.json");
      const script = fileURLToPath(new URL("./mutation-kills-audit.mjs", import.meta.url));
      const run = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8" });
      return run.stdout.split("\n").filter((line) => line.endsWith("no single test file beside it") || line.includes(" sidecars, "));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const unpaired = (stem) => `${stem}.test.mutations.json: no single test file beside it`;

  it("audits only the sidecars changed against origin/main when given no arguments", () => {
    expect(picked()).toEqual([unpaired("new"), expect.stringMatching(/^1 sidecars, /)]);
  });

  it("audits every tracked sidecar with --all", () => {
    expect(picked("--all")).toEqual([unpaired("new"), unpaired("old"), expect.stringMatching(/^2 sidecars, /)]);
  });

  it("audits only the named sidecar when given a path", () => {
    expect(picked("old.test.mutations.json")).toEqual([unpaired("old"), expect.stringMatching(/^1 sidecars, /)]);
  });

  it("still checks the finds of every tracked sidecar when --finds has no scope", () => {
    expect(picked("--finds")).toEqual([expect.stringMatching(/^2 sidecars, /)]);
  });
});

describe("sidecarsOfChanged", () => {
  const exists = (path) => path === "src/a.test.mutations.json";

  it("skips a changed test file that has no sidecar, since sidecars are optional", () => {
    expect(sidecarsOfChanged(["src/b.test.ts", "README.md"], exists)).toEqual([]);
  });

  it("names the sidecar beside each changed test file that has one", () => {
    expect(sidecarsOfChanged(["src/a.test.mjs", "src/b.test.tsx"], exists)).toEqual(["src/a.test.mutations.json"]);
  });

  it("names a changed sidecar once, whether or not its test file changed too", () => {
    expect(sidecarsOfChanged(["src/a.test.mutations.json", "src/a.test.ts"], exists)).toEqual(["src/a.test.mutations.json"]);
  });

  it("skips a changed sidecar that no longer exists", () => {
    expect(sidecarsOfChanged(["src/gone.test.mutations.json"], exists)).toEqual([]);
  });
});

describe("unmatchedKills", () => {
  it("names a kill given by its bare title when the test sits under a describe", () => {
    const names = testNamesOf(report("adder adds", "adder subtracts"));

    expect(unmatchedKills(sidecar("adds", "adder subtracts"), names)).toEqual([{ mutation: "flip", kill: "adds" }]);
  });

  it("passes every kill that names a full title", () => {
    expect(unmatchedKills(sidecar("adder adds"), testNamesOf(report("adder adds")))).toEqual([]);
  });
});

describe("testNamesOf", () => {
  it("joins ancestor titles and the title when the report has no full name", () => {
    const names = testNamesOf({ testResults: [{ assertionResults: [{ ancestorTitles: ["adder"], title: "adds" }] }] });

    expect([...(names ?? [])]).toEqual(["adder adds"]);
  });

  it("is null for a file that collected no tests, so an unloaded file never reads as all kills unmatched", () => {
    expect(testNamesOf({ testResults: [{ assertionResults: [] }] })).toBeNull();
  });
});

describe("testFileOf", () => {
  it("pairs a sidecar with the one test file beside it", () => {
    expect(testFileOf("src/a.test.mutations.json", (path) => path === "src/a.test.ts")).toBe("src/a.test.ts");
  });

  it("is null when two test files share the stem", () => {
    expect(testFileOf("src/a.test.mutations.json", (path) => path !== "src/a.test.mjs")).toBeNull();
  });
});

import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseArgs, planCommands } from "./verify-changed.mjs";

const MODULE = new URL("./verify-changed.mjs", import.meta.url).href;
const DRIVER = `import { runPlan } from ${JSON.stringify(MODULE)};
const { plan, verbose } = JSON.parse(process.argv[1]);
await runPlan(plan, { changed: [], verbose });`;

/** Runs a synthetic plan in a child, so what reaches the terminal is what the test reads. */
const run = (plan, verbose = false) =>
  spawnSync(process.execPath, ["--input-type=module", "-e", DRIVER, JSON.stringify({ plan, verbose })], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });

const nodeStep = (label, script, extra = {}) => ({ label, cmd: process.execPath, args: ["-e", script], ...extra });
const passing = nodeStep("passing", `console.log("PASS-" + "OUT"); console.error("PASS-" + "ERR")`);
const failing = nodeStep("failing", `console.log("FAIL-" + "OUT"); console.error("FAIL-" + "ERR"); process.exit(3)`);

describe("verify:changed default output", () => {
  const result = run([passing, failing]);

  it("drops a passing step's log and keeps both streams of a failing one", () => {
    expect(result.stdout + result.stderr).not.toMatch(/PASS-/);
    expect(result.stdout).toContain("FAIL-OUT\nFAIL-ERR\n");
  });

  it("prints one line per step with its name, exit and duration", () => {
    expect(result.stdout).toMatch(/^verify:changed: passing \(exit 0, \d+\.\d s\)$/m);
    expect(result.stdout).toMatch(/^verify:changed: failing \(exit 3, \d+\.\d s\)\nFAIL-OUT$/m);
    expect(result.stdout.match(/passing/g)).toHaveLength(1);
  });

  it("keeps the exit code and the closing failure summary", () => {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("verify:changed: 1 step failed: failing failed (exit status 3)");
    expect(run([passing]).status).toBe(0);
  });

  it("keeps a failing output larger than a pipe buffer whole", () => {
    const big = run([nodeStep("big", `process.stdout.write("x".repeat(3_000_000) + "END"); process.exitCode = 1`)]);

    expect(big.stdout).toContain(`${"x".repeat(3_000_000)}END\n`);
  });

  it("names a failed turbo task after the captured build output", () => {
    const build = nodeStep("build", `console.log("Failed:    @scope/lib#build"); process.exit(1)`, { captureOutput: true });

    const out = run([build]);

    expect(out.stdout).toContain("Failed:    @scope/lib#build");
    expect(out.stderr).toContain("verify:changed: failed task @scope/lib#build");
  });

  it("drops the logs of a flake step whose runs all pass", () => {
    const flake = { label: "flake repeat", flake: true, cmd: process.execPath, prefix: ["-e", `console.log("FLAKE-" + "LOG")`, "--"], targets: [{ path: "a.test.ts", classId: "c" }], repeats: 2 };

    expect(run([flake]).stdout).not.toContain("FLAKE-LOG");
    expect(run([flake], true).stdout).toContain("FLAKE-LOG");
  });

  it("says a deferred step did not run", () => {
    const out = run([{ label: "vitest related: deferred to CI", deferred: true }]);

    expect(out.stdout).toBe("verify:changed: vitest related: deferred to CI (not run)\n");
  });
});

describe("verify:changed --verbose", () => {
  it("restores every step's log", () => {
    const result = run([passing, failing], true);

    expect(result.stdout).toContain("PASS-OUT");
    expect(result.stderr).toContain("PASS-ERR");
    expect(result.stdout).toContain("FAIL-OUT");
    expect(result.status).toBe(1);
  });

  it("is read as a flag, never as the base", () => {
    expect(parseArgs(["--verbose"], {})).toEqual({ base: "origin/main", verbose: true });
    expect(parseArgs(["--verbose", "origin/x"], {})).toEqual({ base: "origin/x", verbose: true });
    expect(parseArgs(["origin/x"], { VERIFY_CHANGED_BASE: "origin/env" })).toEqual({ base: "origin/env", verbose: false });
  });
});

describe("turbo log replay", () => {
  const echoArgs = (verbose) => {
    const step = { label: "turbo", cmd: process.execPath, args: ["-e", "console.log(process.argv.slice(1).join()); process.exit(1)", "--"], quietArgs: ["--output-logs=errors-only"] };
    return run([step], verbose).stdout;
  };

  it("is switched off by default and left on by --verbose", () => {
    expect(echoArgs(false)).toContain("--output-logs=errors-only");
    expect(echoArgs(true)).not.toContain("--output-logs=errors-only");
  });

  it("is switched off for the planned typecheck step", () => {
    const plan = planCommands({ base: "b", changed: ["README.md"], workspace: [] });

    expect(plan.find((step) => step.label === "typecheck").quietArgs).toEqual(["--output-logs=errors-only"]);
  });
});

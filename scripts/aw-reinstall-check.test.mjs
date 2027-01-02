import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkAwReinstall } from "./aw-reinstall-check.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));

const INSTALLED = "a".repeat(40);
const LATEST = "b".repeat(40);
const LINK = `/stage/${INSTALLED}/products/active-work/dist/cli.js`;

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const fail = (status, stderr) => ({ status, stdout: "", stderr });

function harness({
  readlink = () => LINK,
  fetch = ok(),
  log = ok(`${LATEST}\n`),
  ancestor = fail(1, ""),
  start = ok(),
  show = ok("active\n"),
  restart = ok(),
} = {}) {
  const gitCalls = [];
  const starts = [];
  const queries = [];
  const lines = [];
  const answers = { fetch, log, "merge-base": ancestor };
  const units = { start, show, restart };
  const code = checkAwReinstall({
    repo: "/repo",
    binDir: "/bin-dir",
    stageRoot: "/stage",
    readlink,
    git: (args) => {
      gitCalls.push(args);
      return answers[args[2]];
    },
    systemctl: (args) => {
      (args[1] === "show" ? queries : starts).push(args);
      return units[args[1]];
    },
    log: (line) => lines.push(line),
  });
  return { code, gitCalls, starts, queries, output: lines.join("\n") };
}

describe("checkAwReinstall", () => {
  it("queues exactly one reinstall when the install is behind the last active-work commit", () => {
    const { code, starts, output } = harness();

    expect(code).toBe(0);
    expect(starts).toEqual([["--user", "start", "--no-block", "aw-reinstall.service"]]);
    expect(output).toContain(`stale: installed ${INSTALLED}`);
  });

  it("does nothing when the installed sha already contains that commit", () => {
    const { code, starts, output } = harness({ ancestor: ok() });

    expect(code).toBe(0);
    expect(starts).toEqual([]);
    expect(output).toContain("current");
  });

  it("reports and restarts a failed daemon when the install is current", () => {
    const { code, starts, queries, output } = harness({ ancestor: ok(), show: ok("failed\n") });

    expect(code).toBe(0);
    expect(queries).toEqual([["--user", "show", "--property=ActiveState", "--value", "active-work.service"]]);
    expect(starts).toEqual([["--user", "restart", "active-work.service"]]);
    expect(output).toContain("active-work.service is failed");
  });

  it.each([
    ["the daemon restart fails", { show: ok("failed\n"), restart: fail(1, "Job failed") }, "Job failed"],
    ["the daemon state cannot be read", { show: fail(1, "Failed to connect to bus") }, "Failed to connect to bus"],
  ])("fails when the install is current and %s", (_name, answers, expected) => {
    const { code, output } = harness({ ancestor: ok(), ...answers });

    expect(code).toBe(1);
    expect(output).toContain(expected);
  });

  it("asks whether main's last products/active-work commit is an ancestor of the installed sha, after a fetch", () => {
    const { gitCalls } = harness();

    expect(gitCalls).toEqual([
      ["-C", "/repo", "fetch", "--quiet", "origin", "main"],
      ["-C", "/repo", "log", "-1", "--format=%H", "origin/main", "--", "products/active-work"],
      ["-C", "/repo", "merge-base", "--is-ancestor", LATEST, INSTALLED],
    ]);
  });

  it("reports an unreadable link and does not reinstall", () => {
    const readlink = () => {
      throw new Error("ENOENT: no such link");
    };

    const { code, starts, output } = harness({ readlink });

    expect(code).toBe(1);
    expect(starts).toEqual([]);
    expect(output).toContain("cannot read /bin-dir/active-work: ENOENT");
  });

  it.each([
    ["outside the stage root", `/elsewhere/${INSTALLED}/products/active-work/dist/cli.js`],
    ["under a directory that is not a sha", "/stage/manual/products/active-work/dist/cli.js"],
  ])("reports a link %s and does not reinstall", (_name, target) => {
    const { code, starts, output } = harness({ readlink: () => target });

    expect(code).toBe(1);
    expect(starts).toEqual([]);
    expect(output).toContain(target);
  });

  it.each([
    ["the fetch fails", { fetch: fail(128, "no network") }, "no network"],
    ["the log fails", { log: fail(128, "bad revision") }, "bad revision"],
    ["main has no active-work commit", { log: ok("") }, "no commit"],
    ["the installed sha is unknown to git", { ancestor: fail(128, "Not a valid object name") }, "Not a valid object name"],
  ])("reports and does not reinstall when %s", (_name, answers, expected) => {
    const { code, starts, output } = harness(answers);

    expect(code).toBe(1);
    expect(starts).toEqual([]);
    expect(output).toContain(expected);
  });

  it("fails when systemctl refuses to start the service", () => {
    const { code, output } = harness({ start: fail(5, "Unit not found") });

    expect(code).toBe(1);
    expect(output).toContain("Unit not found");
  });
});

describe("aw-reinstall-check.mjs run as a program", () => {
  it("still runs the check when the checkout is reached through a symlink", () => {
    const dir = mkdtempSync(join(tmpdir(), "aw-reinstall-check-"));
    try {
      symlinkSync(SCRIPTS, join(dir, "scripts"));

      const result = spawnSync(process.execPath, [join(dir, "scripts", "aw-reinstall-check.mjs")], {
        encoding: "utf8",
        env: { ...process.env, AW_BIN_DIR: join(dir, "no-bin") },
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain("cannot read");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

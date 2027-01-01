import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const run = (script, ...rest) => {
  const overrides = typeof rest.at(-1) === "object" ? rest.pop() : {};
  return execFileSync("bash", [join(SCRIPTS, script), ...rest], {
    encoding: "utf8",
    env: { ...process.env, AW_REPO: "/repo", AW_STAGE_ROOT: "/stage", AW_BIN_DIR: "/bin-dir", AW_LOG: "/log/aw.log", ...overrides },
  });
};

describe("aw-reinstall.sh --dry-run", () => {
  it("prints every step in order and runs none of them", () => {
    const out = run("aw-reinstall.sh", "--dry-run");
    const order = ["fetch origin main", "install --frozen-lockfile", "build", "ln -sfn", "restart active-work.service", "append to /log/aw.log"];
    const at = order.map((needle) => out.indexOf(needle));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("re-points both bins at the staging build, not the checkout", () => {
    const out = run("aw-reinstall.sh", "--dry-run");
    expect(out).toContain("/bin-dir/active-work");
    expect(out).toContain("/bin-dir/aw");
    expect(out).not.toMatch(/ln -sfn \/repo/);
  });

  it("times the open before the first change and after the restart", () => {
    const lines = run("aw-reinstall.sh", "--dry-run").split("\n");
    const timed = lines.flatMap((l, i) => (l.includes("time:") ? [i] : []));
    const restart = lines.findIndex((l) => l.includes("restart"));
    expect(timed).toHaveLength(2);
    expect(timed[0]).toBeLessThan(lines.findIndex((l) => l.includes("fetch")));
    expect(timed[1]).toBeGreaterThan(restart);
  });

  it("runs install and build through the corepack-pinned pnpm, not whichever pnpm is on PATH", () => {
    const out = run("aw-reinstall.sh", "--dry-run");
    expect(out).toMatch(/^pnpm: corepack pnpm@/m);
    expect(out).toMatch(/\[dry-run\] corepack pnpm@.+ --dir \/stage\/.+ install --frozen-lockfile/);
    expect(out).toMatch(/\[dry-run\] corepack pnpm@.+ --dir \/stage\/.+ --filter .* build/);
    expect(out).not.toMatch(/\[dry-run\] pnpm /);
  });

  it("reads the pin from origin/main and strips the +sha512 suffix", () => {
    const dir = mkdtempSync(join(tmpdir(), "aw-reinstall-"));
    try {
      const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
      git("init", "-q");
      writeFileSync(join(dir, "package.json"), JSON.stringify({ packageManager: "pnpm@9.15.0+sha512.abc" }, null, 2));
      git("add", "package.json");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const out = run("aw-reinstall.sh", "--dry-run", { AW_REPO: dir });
      expect(out.split("\n")).toContain("pnpm: corepack pnpm@9.15.0");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an unknown argument", () => {
    expect(() => run("aw-reinstall.sh", "--bogus")).toThrow();
  });
});

describe("aw-reinstall.sh with a fake corepack and systemctl", () => {
  const PREVIOUS = "1".repeat(40);
  const OLDER = "2".repeat(40);
  let dir;

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const executable = (path, body) => {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };

  // The first `failedRestarts` calls to the fake systemctl exit 1.
  function reinstall({ failedRestarts = 0 } = {}) {
    dir = mkdtempSync(join(tmpdir(), "aw-reinstall-run-"));
    const at = (...parts) => join(dir, ...parts);
    for (const name of ["repo/products/active-work/dist", "shims", "bin", "stage/manual"]) mkdirSync(at(name), { recursive: true });
    for (const sha of [PREVIOUS, OLDER]) mkdirSync(at("stage", sha));
    symlinkSync(at("stage", PREVIOUS, "products/active-work/dist/cli.js"), at("bin", "active-work"));

    writeFileSync(at("repo", "package.json"), JSON.stringify({ packageManager: "pnpm@9.15.0" }, null, 2));
    for (const bin of ["cli.js", "aw.js"]) executable(at("repo/products/active-work/dist", bin), "exit 0");
    const git = (...args) => execFileSync("git", ["-C", at("repo"), ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    git("remote", "add", "origin", at("repo"));

    executable(at("shims", "corepack"), "exit 0");
    executable(at("shims", "systemctl"), `echo "$*" >> "${at("systemctl.log")}"\n[ "$(wc -l < "${at("systemctl.log")}")" -gt ${failedRestarts} ]`);

    const result = spawnSync("bash", [join(SCRIPTS, "aw-reinstall.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${at("shims")}:${process.env.PATH}`,
        XDG_RUNTIME_DIR: at("no-runtime"),
        DBUS_SESSION_BUS_ADDRESS: "",
        AW_REPO: at("repo"),
        AW_STAGE_ROOT: at("stage"),
        AW_BIN_DIR: at("bin"),
        AW_LOG: at("aw.log"),
        AW_RETRY_DELAY: "0",
      },
    });
    return {
      status: result.status,
      sha: git("rev-parse", "HEAD").trim(),
      stages: readdirSync(at("stage")).sort(),
      restarts: readFileSync(at("systemctl.log"), "utf8").trim().split("\n"),
      logged: existsSync(at("aw.log")),
    };
  }

  const RESTART = "--user restart active-work.service";

  it("keeps the linked stage and the one it replaced, and removes older sha directories only", () => {
    const { status, sha, stages, restarts } = reinstall();

    expect(status).toBe(0);
    expect(restarts).toEqual([RESTART]);
    expect(stages).toEqual([PREVIOUS, sha, "manual"].sort());
  });

  it("retries a failed daemon restart once and finishes the reinstall", () => {
    const { status, restarts, logged } = reinstall({ failedRestarts: 1 });

    expect(status).toBe(0);
    expect(restarts).toEqual([RESTART, RESTART]);
    expect(logged).toBe(true);
  });

  it("fails after a second failed restart and removes no stage", () => {
    const { status, restarts, stages } = reinstall({ failedRestarts: 2 });

    expect(status).not.toBe(0);
    expect(restarts).toEqual([RESTART, RESTART]);
    expect(stages).toContain(OLDER);
  });
});

describe("aw-reinstall.service", () => {
  it("is a oneshot that runs the script", () => {
    const unit = readFileSync(join(SCRIPTS, "..", "ops", "systemd", "aw-reinstall.service"), "utf8");
    expect(unit).toMatch(/^Type=oneshot$/m);
    expect(unit).toMatch(/^ExecStart=.*scripts\/aw-reinstall\.sh$/m);
  });
});

describe("aw-reinstall-install.sh --dry-run", () => {
  it("prints the unit copy and the daemon-reload", () => {
    const out = run("aw-reinstall-install.sh", "--dry-run");
    expect(out).toContain("aw-reinstall.service");
    expect(out).toContain("systemctl --user daemon-reload");
  });
});

describe("aw-reinstall-check units", () => {
  const unit = (name) => readFileSync(join(SCRIPTS, "..", "ops", "systemd", name), "utf8");

  it("installs all three units and enables the timer after the daemon-reload", () => {
    const out = run("aw-reinstall-install.sh", "--dry-run");
    for (const name of ["aw-reinstall.service", "aw-reinstall-check.service", "aw-reinstall-check.timer"]) {
      expect(out).toMatch(new RegExp(`install -m 0644 \\S+/ops/systemd/${name} `));
    }
    expect(out.indexOf("enable --now aw-reinstall-check.timer")).toBeGreaterThan(out.indexOf("daemon-reload"));
  });

  it("runs the check script as a oneshot on an hourly timer", () => {
    expect(unit("aw-reinstall-check.service")).toMatch(/^Type=oneshot$/m);
    expect(unit("aw-reinstall-check.service")).toMatch(/^ExecStart=.*scripts\/aw-reinstall-check\.mjs$/m);
    expect(unit("aw-reinstall-check.timer")).toMatch(/^OnCalendar=hourly$/m);
  });
});

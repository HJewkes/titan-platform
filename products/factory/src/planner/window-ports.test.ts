import { lutimesSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Verbs } from "../cli-types.js";
import type { PlannerRun } from "./inputs.js";
import { ghWindow, machineWindowSources, roundAnswers } from "./window-ports.js";
import { probeWindow } from "./window-probes.js";

const SINCE = "2026-01-02T03:00:00.000Z";
const AFTER = "2026-01-02T03:30:00.000Z";

const RUNS_BY_STATUS: Record<string, { databaseId: number; workflowName: string; createdAt: string }[]> = {
  failure: [{ databaseId: 1, workflowName: "CI", createdAt: AFTER }],
  timed_out: [{ databaseId: 2, workflowName: "Release", createdAt: AFTER }],
  startup_failure: [{ databaseId: 3, workflowName: "Docs", createdAt: AFTER }],
  success: [{ databaseId: 4, workflowName: "CI", createdAt: AFTER }],
  cancelled: [{ databaseId: 5, workflowName: "CI", createdAt: AFTER }],
};

describe("redMainRuns", () => {
  it("counts failure, timed_out and startup_failure runs and leaves success and cancelled out", async () => {
    const statuses: string[] = [];
    const gh: PlannerRun = async (_file, args) => {
      const status = args[args.indexOf("--status") + 1] ?? "";
      statuses.push(status);
      return { code: 0, stdout: JSON.stringify(RUNS_BY_STATUS[status] ?? []), stderr: "" };
    };

    const red = await ghWindow(gh).redMainRuns("org/repo", SINCE);

    expect(red.map((r) => r.id).sort()).toEqual([1, 2, 3]);
    expect(statuses).not.toContain("success");
    expect(statuses).not.toContain("cancelled");
  });
});

it("rejects when the gh query for one conclusion exits non-zero", async () => {
  const gh: PlannerRun = async (_file, args) => {
    const status = args[args.indexOf("--status") + 1] ?? "";
    if (status === "timed_out") return { code: 1, stdout: "", stderr: "boom\n" };
    return { code: 0, stdout: JSON.stringify(RUNS_BY_STATUS[status] ?? []), stderr: "" };
  };

  await expect(ghWindow(gh).redMainRuns("org/repo", SINCE)).rejects.toThrow("exit 1: boom");
});

describe("since precision", () => {
  const SECOND_PRECISION = "2026-01-02T03:00:00Z";

  it("sends a since without milliseconds in the merged search qualifier", async () => {
    const calls: (readonly string[])[] = [];
    const gh: PlannerRun = async (_file, args) => {
      calls.push(args);
      return { code: 0, stdout: "[]", stderr: "" };
    };

    await ghWindow(gh).mergedPrs("org/repo", SINCE);

    expect(calls).toEqual([
      ["pr", "list", "--repo", "org/repo", "--state", "merged", "--search", `merged:>=${SECOND_PRECISION}`, "--json", "number,mergedAt", "--limit", "100"],
    ]);
  });

  it("sends a since without milliseconds in every red-run created qualifier", async () => {
    const calls: (readonly string[])[] = [];
    const gh: PlannerRun = async (_file, args) => {
      calls.push(args);
      return { code: 0, stdout: "[]", stderr: "" };
    };

    await ghWindow(gh).redMainRuns("org/repo", SINCE);

    const created = calls.map((args) => args[args.indexOf("--created") + 1]);
    expect(created).toEqual([`>=${SECOND_PRECISION}`, `>=${SECOND_PRECISION}`, `>=${SECOND_PRECISION}`]);
  });
});

const feedbackAt =(submittedAt: string): string => JSON.stringify({ unit: "u", round: 1, manifestSha256: "abc", submittedAt, answers: [] });

describe("roundAnswers", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  function roundsDir(feedback: Record<string, string | undefined>): string {
    const root = mkdtempSync(join(tmpdir(), "rounds-"));
    dirs.push(root);
    for (const [id, body] of Object.entries(feedback)) {
      mkdirSync(join(root, id));
      writeFileSync(join(root, id, "round.json"), "{}");
      if (body !== undefined) writeFileSync(join(root, id, "feedback.json"), body);
    }
    return root;
  }

  it("names invalid JSON, a schema mismatch and a non-ISO submittedAt as separate causes", async () => {
    const root = roundsDir({ broken: "{not json", schema: JSON.stringify({ unit: "u" }), iso: feedbackAt("2026-11-08T00:00:00Z"), unanswered: undefined });

    const answers = await roundAnswers(root);

    expect(answers.map((a) => [a.id, a.submittedAt, "why" in a ? a.why : undefined])).toEqual([
      ["broken", undefined, "feedback.json is not valid JSON"],
      ["iso", "2026-11-08T00:00:00Z", undefined],
      ["schema", undefined, "feedback.json has invalid fields round, manifestSha256, submittedAt, answers"],
    ]);
  });

  it.each(["1", "Nov 8", "0", "yesterday", "", "2026-13-45T00:00:00Z", "2026-02-30T00:00:00Z", "2026-11-08T24:00:00Z"])("treats submittedAt %j as undatable", async (value) => {
    const root = roundsDir({ odd: feedbackAt(value) });

    expect(await roundAnswers(root)).toEqual([{ id: "odd", submittedAt: undefined, why: "submittedAt is not an ISO time" }]);
  });

  it("names the failing field when submittedAt is valid but another field is not", async () => {
    const bad = JSON.stringify({ unit: "u", round: "one", manifestSha256: "abc", submittedAt: "2026-11-08T00:00:00Z", answers: [] });
    const root = roundsDir({ other: bad });

    expect(await roundAnswers(root)).toEqual([{ id: "other", submittedAt: undefined, why: "feedback.json has invalid field round" }]);
  });
});

describe("owner-contact over an undatable round", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  const STALE = new Date("2026-01-01T00:00:00.000Z");

  /** A temp rounds dir holding one round, `r1`; `plant` puts its feedback.json there. */
  function roundsWith(plant: (path: string) => void): string {
    const root = mkdtempSync(join(tmpdir(), "rounds-"));
    dirs.push(root);
    mkdirSync(join(root, "r1"));
    writeFileSync(join(root, "r1", "round.json"), "{}");
    plant(join(root, "r1", "feedback.json"));
    return root;
  }

  const broken = (mtime: Date) => (path: string) => {
    writeFileSync(path, "{not json");
    utimesSync(path, mtime, mtime);
  };

  /** Rounds come from the shipped sources, over a config file naming `root`; only GitHub and the gate store are faked. */
  function ownerContact(root: string): Promise<string[]> {
    const config = join(root, "config.json");
    writeFileSync(config, JSON.stringify({ shepherd: { consoleAnswers: { roundsDir: root } } }));
    const verbs: Verbs = {
      io: { stdout: () => {}, stderr: () => {}, env: { TITAN_FACTORY_CONFIG: config } },
      deps: { workflows: [], routes: [] },
      dbPath: () => join(root, "factory.db"),
      withHost: async () => {},
      setExit: () => {},
    };
    const run: PlannerRun = async () => ({ code: 0, stdout: "[]", stderr: "" });
    return probeWindow("owner-contact", { ...machineWindowSources(verbs, run, ["org/repo"]), gates: () => [] }, SINCE);
  }

  it("leaves out a broken round whose feedback.json was last written before the window", async () => {
    expect(await ownerContact(roundsWith(broken(STALE)))).toEqual([]);
  });

  it("reports a broken round whose feedback.json was written in the window", async () => {
    expect(await ownerContact(roundsWith(broken(new Date(AFTER))))).toEqual(["round r1 answered at an unknown time: feedback.json is not valid JSON"]);
  });

  it("leaves out a symlinked feedback.json linked before the window", async () => {
    const root = roundsWith((path) => {
      symlinkSync(`${path}.real`, path);
      lutimesSync(path, STALE, STALE);
    });

    expect(await ownerContact(root)).toEqual([]);
  });

  it("counts an answer by its submittedAt, however old the file is", async () => {
    const root = roundsWith((path) => {
      writeFileSync(path, feedbackAt(AFTER));
      utimesSync(path, STALE, STALE);
    });

    expect(await ownerContact(root)).toEqual([`round r1 answered ${AFTER}`]);
  });
});

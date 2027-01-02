import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseAnswer, rankCards, renderDeposit, runDaily, type DailyCard, type DailyDeps, type ConsoleRunner } from "./daily.js";
import { flagCase, readCases, referenceTotal } from "./eval-cases.js";
import { tempTree, type TempTree } from "./fixtures.test-helpers.js";
import { writeCase, type EvalCase } from "./step-rows.js";

const card = (id: string, o: Partial<DailyCard> = {}): DailyCard => ({
  id,
  title: `Talk ${id}`,
  sourceName: "Conf Talks",
  durationMinutes: 19,
  partial: false,
  actionable: 4,
  novelty: 3,
  evidence: 4,
  total: 11,
  summary: "Synthetic summary.",
  techniques: [{ ts: "[1:05]", what: "Synthetic technique" }],
  prompt_sha: "p",
  model: "model-a",
  transcriptPath: `/data/${id}.md`,
  inputSha: "i",
  ...o,
});

const A = card("aaaaaaaaaa1");
const B = card("bbbbbbbbbb2", { total: 13, actionable: 5, evidence: 5, digestPath: "/data/bbbbbbbbbb2.digest.md", techniques: [] });
const C = card("cccccccccc3", { total: 11, actionable: 3, evidence: 4 });
const D = card("dddddddddd4", { total: 9, actionable: 2 });
const E = card("eeeeeeeeee5", { total: 12, evidence: 3, digestPath: "/data/eeeeeeeeee5.digest.md" });

describe("rankCards", () => {
  it("orders by total, then actionable, then evidence, then id", () => {
    expect(rankCards([D, C, A, E, B]).map((c) => c.id)).toEqual(["bbbbbbbbbb2", "eeeeeeeeee5", "aaaaaaaaaa1", "cccccccccc3", "dddddddddd4"]);
  });
});

describe("renderDeposit", () => {
  const stats = { failed: 1, spendUsd: 0.614 };
  const deposit = renderDeposit("2026-10-30", [A, B, C, D, E], stats);

  it("matches the golden deposit", () => {
    expect(deposit).toEqual({
      depositId: "yt-scout-2026-10-30",
      asker: "yt-scout",
      kind: "know",
      door: "two-way",
      summary: "AI video scout 10-30: 3 picks of 5 new (2 digested)",
      context: [
        "1. Talk bbbbbbbbbb2 (Conf Talks, 19 min, 13/15) – Synthetic summary.",
        "   https://youtu.be/bbbbbbbbbb2  digest: /data/bbbbbbbbbb2.digest.md",
        "2. Talk eeeeeeeeee5 (Conf Talks, 19 min, 12/15) – Synthetic summary. Synthetic technique",
        "   https://youtu.be/eeeeeeeeee5?t=65  digest: /data/eeeeeeeeee5.digest.md",
        "3. Talk aaaaaaaaaa1 (Conf Talks, 19 min, 11/15) – Synthetic summary. Synthetic technique",
        "   https://youtu.be/aaaaaaaaaa1?t=65",
        "",
        "Also scored: 2. Failed: 1. Spend: $0.61.",
        "Reply 'over <id>', 'under <id>', 'miss <id>' or 'bad-why <id>' to file an eval case.",
      ].join("\n"),
      unblocksNow: "your read of today's AI video picks; reply 'over <id>' to file an eval case",
      keys: ["yt-scout-daily", "yt-scout-daily-2026-10-30"],
    });
  });

  it("keeps unblocksNow within the console's 200 characters", () => {
    expect(String(deposit.unblocksNow).length).toBeLessThanOrEqual(200);
  });

  it("adds a digested card that ranks below the top three", () => {
    const low = card("llllllllll9", { total: 8, digestPath: "/data/low.digest.md" });
    const out = renderDeposit("2026-10-30", [A, B, C, E, low], stats);
    expect(out.summary).toBe("AI video scout 10-30: 4 picks of 5 new (3 digested)");
  });
});

describe("parseAnswer", () => {
  it("reads one verdict per line and ignores prose", () => {
    expect(parseAnswer("thanks!\nover abc123def45\nBad-Why   zzz987yyy65 because\nmiss mmm987yyy65\nunder uuu987yyy65\nnonsense abc123def45")).toEqual([
      { verdict: "over", id: "abc123def45" },
      { verdict: "bad-why", id: "zzz987yyy65" },
      { verdict: "miss", id: "mmm987yyy65" },
      { verdict: "under", id: "uuu987yyy65" },
    ]);
  });
});

describe("runDaily", () => {
  let tree: TempTree;
  let calls: string[][];
  let stdin: string | undefined;
  beforeEach(() => {
    tree = tempTree();
    calls = [];
    stdin = undefined;
  });
  afterEach(() => tree.cleanup());

  const runner: ConsoleRunner = async (args, input) => {
    calls.push(args);
    if (args[1] === "file") stdin = input;
    return { code: 0, stdout: args[1] === "file" ? "item-123\n" : "", stderr: "" };
  };

  const deps = (o: Partial<DailyDeps> = {}): DailyDeps => ({
    runner,
    cards: async () => [A, B],
    findCard: async (id) => [A, B].find((c) => c.id === id),
    stats: async () => ({ failed: 0, spendUsd: 0.2 }),
    readAnswer: async () => undefined,
    casesDir: path.join(tree.root, "cases"),
    rowsDir: path.join(tree.root, "rows"),
    stateDir: path.join(tree.root, "state"),
    runId: "daily-test",
    workflowVersion: "dev",
    now: () => new Date("2026-10-30T07:00:00Z"),
    ...o,
  });

  it("files nothing when no card is new", async () => {
    const out = await runDaily(deps({ cards: async () => [] }));
    expect(out).toEqual({ outcome: "skip" });
    expect(calls).toEqual([]);
    const rows = readFileSync(path.join(tree.root, "rows", "steps-2026-10.jsonl"), "utf8");
    expect(JSON.parse(rows)).toMatchObject({ step: "daily", outcome: "skip" });
  });

  it("withdraws yesterday's item before it files today's", async () => {
    await runDaily(deps());
    expect(calls.map((c) => c.slice(0, 2).join(" "))).toEqual(["inbox withdraw-matching", "inbox file"]);
    expect(calls[0]).toEqual(["inbox", "withdraw-matching", "--as", "yt-scout", "--actor", "yt-scout", "--key", "yt-scout-daily", "--reason", "obsolete"]);
    expect(calls[1]).toEqual(["inbox", "file", "-"]);
    expect(JSON.parse(stdin!).depositId).toBe("yt-scout-2026-10-30");
  });

  it("files nothing on a second run the same day", async () => {
    await runDaily(deps());
    calls.length = 0;
    const out = await runDaily(deps());
    expect(out).toEqual({ outcome: "skip", reason: "already-filed", itemId: "item-123" });
    expect(calls).toEqual([]);
  });

  it("stops before filing when the withdraw fails", async () => {
    const failing: ConsoleRunner = async (args) => {
      calls.push(args);
      return { code: 1, stdout: "", stderr: "boom" };
    };
    await expect(runDaily(deps({ runner: failing }))).rejects.toThrow(/withdraw-matching/);
    expect(calls).toHaveLength(1);
  });

  it("turns the owner's answer 'over abc123def45' into a score case", async () => {
    const known = card("abc123def45");
    const asked: string[] = [];
    await runDaily(
      deps({
        cards: async () => [A],
        findCard: async (id) => (id === known.id ? known : undefined),
        readAnswer: async (depositId) => {
          asked.push(depositId);
          return "over abc123def45";
        },
      }),
    );
    expect(asked).toEqual(["yt-scout-2026-10-29"]);
    expect(readdirSync(path.join(tree.root, "cases"))).toEqual(["score-abc123def45.json"]);
    const written = JSON.parse(readFileSync(path.join(tree.root, "cases", "score-abc123def45.json"), "utf8"));
    expect(written).toMatchObject({ step: "score", video_id: "abc123def45", label: "over", inputs: { transcript_path: "/data/abc123def45.md", transcript_sha256: "i", partial: false } });
    expect(written.output).toMatchObject({ total: 11 });
  });

  const seededCase = (id: string, seeded: Pick<EvalCase, "label" | "gold">): EvalCase => ({
    step: "score",
    video_id: id,
    inputs: { transcript_path: "/data/seeded.md", transcript_sha256: "seeded", title: "Seeded talk", partial: true },
    prompt_sha: "seeded-prompt",
    model: "model-b",
    output: { total: 7 },
    ...seeded,
  });

  it.each<[string, Pick<EvalCase, "label" | "gold">, EvalCase["gold"]]>([
    ["the owner's gold", { label: "over", gold: { verdict: "over", total: 6 } }, { verdict: "wrong-ts", total: 6 }],
    ["a ts_invalid label", { label: "ts_invalid" }, { verdict: "wrong-ts" }],
  ])("keeps the case's label, inputs and output when a reply lands on %s", async (_name, seeded, gold) => {
    const known = card("abc123def45");
    const casesDir = path.join(tree.root, "cases");
    const before = seededCase(known.id, seeded);
    const file = writeCase(casesDir, before);

    await runDaily(deps({ findCard: async () => known, readAnswer: async () => `wrong-ts ${known.id}` }));

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...before, gold });
  });

  it("keeps the gold total as the reference when a reply carries none", async () => {
    const known = card("abc123def45");
    const casesDir = path.join(tree.root, "cases");
    writeCase(casesDir, seededCase(known.id, { label: "over", gold: { verdict: "over", total: 6 } }));

    await runDaily(deps({ findCard: async () => known, readAnswer: async () => `under ${known.id}` }));

    const [after] = readCases(casesDir);
    expect(after!.gold?.verdict).toBe("under");
    expect(referenceTotal(after!)).toBe(6);
  });

  it("drops the earlier gold total when a flag carries none", () => {
    const casesDir = path.join(tree.root, "cases");
    writeCase(casesDir, seededCase("abc123def45", { label: "over", gold: { verdict: "over", total: 6 } }));

    flagCase(casesDir, { id: "abc123def45", transcriptPath: "/unread.md", cardPath: "/unread.json", verdict: "bad-why" });

    expect(readCases(casesDir)[0]!.gold).toEqual({ verdict: "bad-why" });
  });

  it("writes no case for an id the scout has no card for", async () => {
    await runDaily(deps({ readAnswer: async () => "over zzzzzzzzzz9" }));
    expect(() => readdirSync(path.join(tree.root, "cases"))).toThrow();
  });
});

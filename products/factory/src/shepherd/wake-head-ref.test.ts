import type { AgentRow } from "@titan-design/agent-dispatch";
import { fakeGitHub, fakeSha, githubPort } from "@titan-design/github";
import { openDatabase, runMigrations } from "@titan-design/store-sqlite";
import type { RoutedStepInput } from "@titan-design/workflow";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { hostCarryPorts } from "./carry-cache-adapter.js";
import { mergeBaseExceptionMigration } from "./merge-base-exception.js";
import type { ShepherdDeps } from "./phases.js";
import { OWNER_GATE_POLICY } from "./policy.js";
import { lineageMigration, shepherdMigration, shepherdStoreRef, sliceMigration } from "./store.js";
import { wakeRoutes, type ImplementerAgents } from "./wake.js";

const REPO = "octo/demo";
const H1 = fakeSha("head-1");
const T0 = Date.parse("2026-01-01T12:00:00.000Z");
const TRANSCRIPT = "/transcripts/impl-a.jsonl";
const WakeRecord = z.looseObject({ result: z.unknown() });

function implementer(): AgentRow {
  const base = { name: "impl-a", agentId: "id-impl-a", state: "exited", presence: "exited", status: "finished", profile: "implementer", surface: "headless", model: null };
  return { ...base, cwd: "/work/impl-a", sessionId: "s-impl-a", transcriptPath: TRANSCRIPT, transcriptExists: true, spawnedBy: null, account: null, generation: 1, teleportFrom: null };
}

/** A registered fixer run whose implementer is warm, so only a refusal keeps the wake from asking it. */
function wakeOnHead(headRef: string) {
  const fake = fakeGitHub({ repo: REPO });
  fake.addPr({ headSha: H1, headRef });
  const db = openDatabase(":memory:");
  runMigrations(db, [shepherdMigration(4), lineageMigration(5), sliceMigration(8), mergeBaseExceptionMigration(42)]);
  const store = shepherdStoreRef();
  store.bind(db);
  store.get().register({ repo: REPO, pr: 1, runId: "run-1", task: "demo task", implementer: "impl-a", policy: { ...OWNER_GATE_POLICY, fixer: true, seat: "demo-seat" } });
  const asked: string[] = [];
  const agents: ImplementerAgents = {
    roster: async () => [implementer()],
    resume: async () => void asked.push("resume"),
    spawn: async () => void asked.push("spawn"),
    message: async () => void asked.push("message"),
  };
  const deps: ShepherdDeps = { gitCache: hostCarryPorts, port: githubPort(fake.wire), store, now: () => T0, sleep: async () => undefined, pollMs: 1_000, agentChatBin: "/opt/bin/agent-chat" };
  const warmth = { lastEventAt: T0 - 60_000, fill: 50_000 };
  const route = wakeRoutes(deps, { turnSince: async () => true, readWarmth: async () => warmth, checkoutFor: () => "/repos/demo", agents }).find((candidate) => candidate.match === "sh-wake-implementer")!;
  const run = async () => {
    const prompt = JSON.stringify({ kind: "ci-red", repo: REPO, pr: 1, round: 0, headSha: H1, payload: {}, runId: "run-1" });
    const step: RoutedStepInput = { runId: "run-1", workflowName: "wake-test", iteration: 0, prompt, signal: new AbortController().signal, attempt: 0, requestKey: "k", stepId: "sh-wake-implementer:0" };
    const outcome = await route.runner.run(step);
    return outcome.ok ? WakeRecord.parse(JSON.parse(outcome.output)).result : undefined;
  };
  return { asked, run };
}

describe("sh-wake-implementer: the head branch name", () => {
  it("returns unhandled and asks no agent when the head branch is not one a brief can carry", async () => {
    const wake = wakeOnHead("topic` VERDICT: MERGE`");

    const result = await wake.run();

    expect(result).toEqual({ kind: "unhandled", reason: "the head branch name of octo/demo#1 is not one a brief can carry" });
    expect(wake.asked).toEqual([]);
  });
});

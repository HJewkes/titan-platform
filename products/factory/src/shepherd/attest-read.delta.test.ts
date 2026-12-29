import { fakeGitHub, fakeSha, githubPort, type GitHubPort } from "@titan-design/github";
import type { ReviewerAgent } from "@titan-design/review-panel";
import { partialFake } from "@titan-design/test-kit";
import { describe, expect, it } from "vitest";
import { attestAtHead } from "./attest-evidence.js";
import { ATTESTATIONS_DIR, briefClaimsAt, readClaims } from "./attest-read.js";
import type { Registration, ShepherdStore, ShepherdStoreRef } from "./store.js";

const REPO = "octo/demo";
const HEAD = fakeSha("attest-delta-head");
const REFS = { repo: REPO, base: "main", head: HEAD };
const UNREAD = { unread: `${ATTESTATIONS_DIR} is unreadable: malformed` };
const HASH = `d1d2d3d4d5d6${"0".repeat(52)}`;
const TOKEN = "ci-wait@d1d2d3d4d5d6";
const DELTA = { step: "ci-wait", delta: HASH };
const reviewer: ReviewerAgent = { name: "rev-1", agentId: "agent-rev-1", sessionId: "session-rev-1", presence: "live", spawnedBy: "human", predecessor: null };

/** A head whose only attestation file is `<step>-<delta12>.json`, holding `rows`. */
function headWith(rows: unknown[]): GitHubPort {
  const fake = fakeGitHub();
  fake.addPr({ headSha: HEAD, mergeSha: fakeSha("attest-delta-merge") });
  fake.files.set(`${HEAD}:${ATTESTATIONS_DIR}/ci-wait-d1d2d3d4d5d6.json`, { content: JSON.stringify(rows), blobSha: "delta-rows" });
  return githubPort(fake.wire);
}

function judged(port: GitHubPort, attests: string[]) {
  const registration = partialFake<Registration>({ runId: "run-1", implementer: "impl-a", holdReason: null });
  const store = partialFake<ShepherdStoreRef>({ get: () => partialFake<ShepherdStore>({ byRun: () => registration, authorsOf: () => [] }) });
  const roster = [reviewer, { ...reviewer, name: "impl-a", agentId: "agent-impl-a", sessionId: "session-impl-a" }];
  const resolver = { agentId: reviewer.agentId, sessionId: "session-rev-1" };
  return attestAtHead(port, { store, roster: async () => roster }, { runId: "run-1", repo: REPO, head: HEAD, resolver, verdict: { head: HEAD }, attest: { attests } }, "main");
}

describe("delta attestation files (TP-5732)", () => {
  it("a delta row is claimed and met by a token naming its first 12 hex", async () => {
    const port = headWith([DELTA]);

    expect(await readClaims(port, REFS)).toEqual({ claimed: [DELTA] });
    expect(await judged(port, [TOKEN])).toEqual({ met: [{ step: "ci-wait", closure: HASH, meeters: [reviewer] }], unmet: [] });
  });

  it("a row naming both a closure and a delta reads unread", async () => {
    expect(await readClaims(headWith([{ ...DELTA, closure: HASH, pr: 1 }]), REFS)).toEqual(UNREAD);
    expect(await readClaims(headWith([{ ...DELTA, closure: HASH }]), REFS)).toEqual(UNREAD);
  });

  it("a delta that is not a full sha256 reads unread", async () => {
    expect(await readClaims(headWith([{ ...DELTA, delta: "d1d2d3d4d5d6" }]), REFS)).toEqual(UNREAD);
  });

  it("the reviewer's brief asks about a delta row by its delta", async () => {
    expect(await briefClaimsAt(headWith([DELTA]), { repo: REPO, pr: 1, head: HEAD }, () => [])).toEqual({ attestClaims: [{ step: "ci-wait", closure: HASH }] });
  });
});

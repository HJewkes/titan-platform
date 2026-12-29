import { fakeGitHub, fakeSha, githubPort } from "@titan-design/github";
import { expect, it } from "vitest";
import { ATTESTATIONS_DIR, readClaims } from "./attest-read.js";

const HEAD = fakeSha("attest-branch-head");
const BY_BRANCH = { step: "ci-wait", closure: fakeSha("closure-ci-wait"), branch: "agent-chat/impl-a" };
const LANDED = { step: "merge", closure: fakeSha("closure-merge"), pr: 2 };

/** Main holds PR 2's landed file; the head adds `rows` in its own branch's file. */
function claimsOf(rows: readonly unknown[]) {
  const fake = fakeGitHub();
  for (const ref of ["main", HEAD]) fake.files.set(`${ref}:${ATTESTATIONS_DIR}/2.json`, { content: JSON.stringify([LANDED]), blobSha: "landed" });
  fake.files.set(`${HEAD}:${ATTESTATIONS_DIR}/agent-chat~impl-a.json`, { content: JSON.stringify(rows), blobSha: "by-branch" });
  return readClaims(githubPort(fake.wire), { repo: "octo/demo", base: "main", head: HEAD });
}

it("a row in the head branch's own file, committed before the PR had a number, is claimed", async () => {
  expect(await claimsOf([BY_BRANCH])).toEqual({ claimed: [BY_BRANCH] });
});

it("a row naming both a PR and a branch reads unread", async () => {
  expect(await claimsOf([{ ...BY_BRANCH, pr: 1 }])).toEqual({ unread: `${ATTESTATIONS_DIR} is unreadable: malformed` });
});

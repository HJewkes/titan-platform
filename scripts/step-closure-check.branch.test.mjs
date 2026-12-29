import { expect, it } from "vitest";
import { BRANCH, BRANCH_FILE, checkInCi, GROWN, PARENT, PR, repoWith, rowBy } from "./fixtures/closure-branch-repo.mjs";
import { ATTESTATIONS_DIR, BUMPS_DIR } from "./step-closure-check.mjs";

// A row may name the PR's head branch, which exists before the PR has a number (TP-6970).
it("an attestation committed before the PR is opened satisfies registry:closure", () => {
  const result = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH })] }));

  expect(result.failures).toEqual([]);
  expect(result.notices).toEqual(["attest required: ci-wait@bbbbbbbbbbbb"]);
});

it("a closure growth with no attestation in the PR still fails registry:closure", () => {
  const result = checkInCi(repoWith({}));

  expect(result.failures).toEqual([`ci-wait: its import closure changed; bump its version or attest closure ${GROWN}`]);
});

it("an existing PR-number attestation still satisfies the check", () => {
  const result = checkInCi(repoWith({ [`${ATTESTATIONS_DIR}/${PR}.json`]: [rowBy({ pr: PR })] }));

  expect(result.failures).toEqual([]);
});

it("an added row naming a branch that is not the PR's own fails", () => {
  const result = checkInCi(repoWith({ [`${ATTESTATIONS_DIR}/feat~other.json`]: [rowBy({ branch: "feat/other" })] }));

  expect(result.failures).toEqual([`ci-wait@bbbbbbbbbbbb: an added attestation row names branch feat/other, not this PR #${PR}`]);
});

it("a branch row at a closure the step does not have fails, as a numbered one does", () => {
  const stale = rowBy({ branch: BRANCH }, "cccccccccccc2222222222222222");

  const result = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH }), stale] }));

  expect(result.failures).toEqual([expect.stringContaining("ci-wait@cccccccccccc: attests ci-wait unchanged at a closure it does not have")]);
});

it("a branch row in another owner's file, or naming a PR as well, fails", () => {
  const misplaced = checkInCi(repoWith({ [`${ATTESTATIONS_DIR}/${PR}.json`]: [rowBy({ branch: BRANCH })] }));
  const both = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH, pr: PR })] }));

  expect(misplaced.failures).toEqual([`${ATTESTATIONS_DIR}/${PR}.json: a row names branch ${BRANCH}; it belongs in agent-chat~impl-a.json`]);
  expect(both.failures).toContain(`${BRANCH_FILE}: a row names both PR ${PR} and branch ${BRANCH}; keep one`);
});

it("a bump file named for a branch fails, since bumps are summed per PR number", () => {
  const result = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH })], [`${BUMPS_DIR}/agent-chat~impl-a.json`]: [{ step: "ci-wait", branch: BRANCH }] }));

  expect(result.failures).toEqual([`${BUMPS_DIR}/agent-chat~impl-a.json: not a <pr>.json bumps file`]);
});

it("a child stacked on an open parent keeps the parent's branch rows, and fails once it edits them", () => {
  const parentFile = `${ATTESTATIONS_DIR}/agent-chat~impl-parent.json`;
  const repo = repoWith({ [parentFile]: [rowBy({ branch: PARENT })] });
  repo.git(["branch", PARENT]);

  const kept = checkInCi(repo);
  repo.commit({ [parentFile]: [rowBy({ branch: PARENT }), { ...rowBy({ branch: PARENT }), step: "merge" }] });
  const edited = checkInCi(repo);

  expect(kept.failures).toEqual([]);
  expect(kept.notices).toContain(`rows of ${PARENT} accepted: this branch is stacked on it`);
  expect(edited.failures).toContain(`merge@bbbbbbbbbbbb: an added attestation row names branch ${PARENT}, not this PR #${PR}`);
});

it("a file in the attestations directory named for neither a PR nor a branch with a slash fails", () => {
  const result = checkInCi(repoWith({ [BRANCH_FILE]: [rowBy({ branch: BRANCH })], [`${ATTESTATIONS_DIR}/notes.json`]: [] }));

  expect(result.failures).toEqual([`${ATTESTATIONS_DIR}/notes.json: not a <pr>.json or <branch>.json attestations file`]);
});

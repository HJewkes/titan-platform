import { expect, it } from "vitest";
import { BRANCH, BRANCH_FILE, checkInCi, GROWN, lockAt, PARENT, repoWith, rowBy } from "./fixtures/closure-branch-repo.mjs";
import { ATTESTATIONS_DIR, LOCK_PATH } from "./step-closure-check.mjs";

// A branch parent may have no pull request, so the child's check judges its rows (TP-6970).
const GHOST = "x/ghost";
const ghostFile = `${ATTESTATIONS_DIR}/x~ghost.json`;

/** The PR's commit also pushed as a branch with no pull request of its own, whose rows no other check run judges. */
function checkWithGhost(files) {
  const repo = repoWith(files);
  repo.git(["branch", GHOST]);
  return checkInCi(repo);
}

it("rows naming a pushed branch with no PR fail at a closure the step does not have or for an unknown step", () => {
  const stale = rowBy({ branch: GHOST }, "cccccccccccc2222222222222222");
  const unknown = { ...rowBy({ branch: GHOST }), step: "no-such-step" };

  const result = checkWithGhost({ [ghostFile]: [rowBy({ branch: GHOST }), stale, unknown] });

  expect(result.failures).toEqual([
    expect.stringContaining(`branch ${GHOST}: ci-wait@cccccccccccc: attests ci-wait unchanged at a closure it does not have`),
    expect.stringContaining(`branch ${GHOST}: no-such-step@bbbbbbbbbbbb: attests no-such-step, which is not a fact step`),
  ]);
});

it("a row naming a pushed branch with no PR fails for a step whose version the branch changes", () => {
  const bumped = { "ci-wait": { ...lockAt(GROWN)["ci-wait"], bump: 1 } };

  const result = checkWithGhost({ [LOCK_PATH]: bumped, [ghostFile]: [rowBy({ branch: GHOST })] });

  expect(result.failures).toEqual([expect.stringContaining(`branch ${GHOST}: ci-wait@bbbbbbbbbbbb: attests ci-wait unchanged, but this branch changes its version`)]);
});

it("a child that moves the step again keeps its branch parent's row, after the parent and main have moved on", () => {
  const regrown = "dddddddddddd3333333333333333";
  const repo = repoWith({ [`${ATTESTATIONS_DIR}/agent-chat~impl-parent.json`]: [rowBy({ branch: PARENT })] });
  repo.git(["checkout", "-q", "-b", PARENT]);
  repo.commit({ [LOCK_PATH]: lockAt("eeeeeeeeeeee4444444444444444") });
  repo.git(["checkout", "-q", "main"]);
  repo.commit({ [LOCK_PATH]: { "ci-wait": { ...lockAt("aaaaaaaaaaaa0000000000000000")["ci-wait"], bump: 1 } } });
  repo.git(["checkout", "-q", BRANCH]);
  repo.commit({ [LOCK_PATH]: lockAt(regrown), [BRANCH_FILE]: [rowBy({ branch: BRANCH }, regrown)] });

  const parentFailures = checkInCi(repo).failures.filter((failure) => failure.includes(PARENT));

  expect(parentFailures).toEqual([]);
});

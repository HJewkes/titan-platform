import { describe, expect, it } from "vitest";
import { versionRefusal, type IntentPorts } from "./deploy-intents.js";

const LOCK = "products/factory/src/registry/closure.lock.json";
const BUMPS = "products/factory/src/registry/bumps";
const [FROM, TARGET] = ["1".repeat(40), "2".repeat(40)];
const SCHEMA = "a".repeat(64);

type Tree = Record<string, string>;
const v1 = (bump: number): string => JSON.stringify({ merge: { closure: "c".repeat(64), schemaHash: SCHEMA, bump } });
const v2 = (declaredBump: number): string => JSON.stringify({ merge: { body: "src/merge.ts", schemaHash: SCHEMA, declaredBump } });
const bumpFiles = (...prs: number[]): Tree => Object.fromEntries(prs.map((pr) => [`${BUMPS}/${pr}.json`, JSON.stringify([{ step: "merge", pr }, { step: "ci-wait", pr }])]));

/** Git over whole trees by sha; `listFails` fails every directory listing. */
function gitOver(trees: Record<string, Tree>, listFails = false): IntentPorts["git"] {
  const answer = (stdout: string | undefined) => ({ code: stdout === undefined ? 128 : 0, stdout: stdout ?? "", stderr: "" });
  return async (args) => {
    if (args[0] === "show") {
      const [sha, path] = args[1]!.split(":") as [string, string];
      return answer(trees[sha]?.[path]);
    }
    const [sha, dir] = args.slice(-2) as [string, string];
    return answer(args[0] === "ls-tree" && !listFails ? Object.keys(trees[sha] ?? {}).filter((path) => path.startsWith(dir)).join("\n") : undefined);
  };
}

const refusalOf = (from: Tree, target: Tree, listFails = false) =>
  versionRefusal({ git: gitOver({ [FROM]: from, [TARGET]: target }, listFails), openIntents: () => ({ merge: 1 }) }, FROM, TARGET);

describe("versionRefusal across lock formats (TP-5732)", () => {
  it("the same version read from a v1 lock and a v2 lock is no version change", async () => {
    const rows = bumpFiles(101, 102);

    expect(await refusalOf({ [LOCK]: v1(3), ...rows }, { [LOCK]: v2(1), ...rows })).toBeUndefined();
  });

  it("a bump row added between two v2 locks refuses a deploy over an open intent", async () => {
    const refusal = await refusalOf({ [LOCK]: v2(1), ...bumpFiles(101) }, { [LOCK]: v2(1), ...bumpFiles(101, 102) });

    expect(refusal).toContain("merge changes version (aaaaaaaaaaaa+b2 -> aaaaaaaaaaaa+b3) while 1 intent(s) for it have no result");
  });

  it("a v2 lock whose bump rows cannot be listed refuses rather than reading as no change", async () => {
    const tree = { [LOCK]: v2(1), ...bumpFiles(101) };

    expect(await refusalOf(tree, tree, true)).toContain("the version bump rows cannot be read (git ls-tree exited 128)");
  });

  it("a v2 lock with a malformed bump file refuses rather than reading as no change", async () => {
    const tree = { [LOCK]: v2(1), [`${BUMPS}/101.json`]: "[{" };

    expect(await refusalOf(tree, tree)).toContain("the version bump rows cannot be read");
  });
});

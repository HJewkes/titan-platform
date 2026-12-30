import { fileURLToPath } from "node:url";
import { pathTouches } from "@titan-design/review-panel";
import type ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { HOLD_CLOSURE_ROOT, SHEPHERD_CLASS_RULES } from "./g10-class-rules.js";
import { factoryTree } from "./g10-hold-closure.test-helpers.js";
import { programWith, writeSites, type WriteSite } from "./hold-writer-sites.test-helpers.js";
import { adversaryTouches } from "./signoffs.js";

const FACTORY_SRC = fileURLToPath(new URL("../", import.meta.url));
// One checker over the factory source; a loaded CI runner stretches wall time up to 10x (see vitest.config.ts).
const PROGRAM_TIMEOUT_MS = 300_000;

const SOURCES = factoryTree(FACTORY_SRC).names.filter((name) => /\.[cm]?tsx?$/.test(name));

const isHeld = (name: string): boolean => adversaryTouches(pathTouches([{ path: `${HOLD_CLOSURE_ROOT}/${name}` }], SHEPHERD_CLASS_RULES)).length > 0;

const unlisted = (sites: readonly WriteSite[]): string[] => sites.filter(({ file }) => !isHeld(file)).map(({ file, line, writes }) => `${HOLD_CLOSURE_ROOT}/${file}:${line} writes ${writes}`);

/** Matches no held glob, so a writer here is the gap the scan exists to report; a `hold-*` file name would match one. */
const FIXTURE_DIR = "fixture-unlisted";
const HEADER = `import type { ShepherdStore } from "../shepherd/store.js"; import type { Verdict } from "../shepherd/phases.js"; declare const store: ShepherdStore; declare let verdict: Extract<Verdict, { kind: "MERGE" }>;\n`;

const WRITERS: Record<string, [body: string, writes: string]> = {
  release: [`export const lift = () => store.release("run");`, "release"],
  "release-if-held": [`export const lift = () => store.releaseIfHeld("run", "why");`, "releaseIfHeld"],
  "release-class": [`export const lift = () => store.releaseClass("run", "why");`, "releaseClass"],
  "release-owner-hold": [`export const lift = () => store.releaseOwnerHold("run");`, "releaseOwnerHold"],
  reclass: [`export const swap = () => store.reclassIfHeld("run", "why", () => undefined);`, "reclassIfHeld"],
  "place-if-unchanged": [`export const place = () => store.holdIfUnchanged("run", 0, "why");`, "holdIfUnchanged"],
  "place-unless-adversary": [`export const place = () => store.holdUnlessAdversary("run", "why");`, "holdUnlessAdversary"],
  waive: [`export const waive = () => store.proofWaivers().waive("run", "head");`, "waive"],
  "waive-step": [`export { waiveProof as pass } from "../shepherd/proof-waiver.js";`, "waiveProof"],
  "bracket-method": [`export const lift = () => store["release"]("run");`, "release"],
  "destructured-method": [`const { release: lift } = store; export { lift };`, "release"],
  "picked-store": [`export const lift = (port: Pick<ShepherdStore, "release">) => port.release("run");`, "release"],
  "structural-port": [`export const lift = (port: { releaseIfHeld(run: string): boolean }) => port.releaseIfHeld("run");`, "releaseIfHeld"],
  "field-literal": [`export const carry = () => ({ ...verdict, mergeUpFrom: "head" });`, "mergeUpFrom"],
  "field-shorthand": [`export const carry = (mergeUpFrom: string) => ({ ...verdict, mergeUpFrom });`, "mergeUpFrom"],
  "field-assigned": [`verdict.mergeUpFrom = "head";`, "mergeUpFrom"],
  "field-bracket": [`verdict["mergeUpFrom"] = "head";`, "mergeUpFrom"],
  "field-deleted": [`delete verdict.mergeUpFrom;`, "mergeUpFrom"],
};

const READERS: Record<string, string> = {
  "field-read": `const { mergeUpFrom } = verdict;\nexport const from = mergeUpFrom ?? verdict.mergeUpFrom;\nexport const same = verdict.mergeUpFrom === "head";`,
  "hold-read": `export const held = () => store.byRun("run")?.holdReason ?? store.eventsOf("run").length;`,
  "waiver-read": `export const waived = () => store.proofWaivers().waivedAt("run", "head");`,
  "other-release": `import type { FreezeStore } from "../shepherd/freeze.js";\nexport const thaw = (freezes: FreezeStore) => freezes.release("octo/demo", 1);`,
  "names-in-text": `// store.releaseIfHeld lifts the hold\nexport const text = "releaseIfHeld mergeUpFrom waive";`,
};

const fixtureName = (name: string): string => `${FIXTURE_DIR}/${name}.ts`;
const FIXTURES = Object.fromEntries([...Object.entries(WRITERS).map(([name, [body]]) => [name, body] as const), ...Object.entries(READERS)].map(([name, body]) => [fixtureName(name), HEADER + body]));

describe("the writers of the fields g10-release reads", () => {
  let program: ts.Program;
  let sites: WriteSite[] = [];

  beforeAll(() => {
    program = programWith(FACTORY_SRC, SOURCES, FIXTURES);
    sites = writeSites(program, FACTORY_SRC, SOURCES);
  }, PROGRAM_TIMEOUT_MS);

  it("are all in held files", () => {
    expect(unlisted(sites)).toEqual([]);
  });

  it.each([
    ["shepherd/store.ts", "release"],
    ["shepherd/carry-merge.ts", "mergeUpFrom"],
    ["shepherd/diverged-sweep.ts", "holdUnlessAdversary"],
    ["shepherd/no-reviewer-hold.ts", "holdIfUnchanged"],
    ["shepherd/g10-release.ts", "releaseIfHeld"],
    ["shepherd/cleanup.ts", "release"],
    ["shepherd/proof-waiver.ts", "waive"],
  ])("include the known writer %s, by %s", (file, writes) => {
    expect(sites).toContainEqual(expect.objectContaining({ file, writes }));
  });

  it.each(Object.entries(WRITERS))("are reported by file and line in an unlisted file: %s", (name, [, writes]) => {
    expect(unlisted(writeSites(program, FACTORY_SRC, [fixtureName(name)]))).toContain(`${HOLD_CLOSURE_ROOT}/${fixtureName(name)}:2 writes ${writes}`);
  });

  it.each(Object.keys(READERS))("leave out a file that only reads: %s", (name) => {
    expect(writeSites(program, FACTORY_SRC, [fixtureName(name)])).toEqual([]);
  });
});

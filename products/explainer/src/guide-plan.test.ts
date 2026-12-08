import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { guidePlan } from "./guide-plan.js";
import { parseSpine } from "./spine-schema.js";

describe("guidePlan", () => {
  it("gives the plan stage the journey-first planner rule and the template's journey header", () => {
    const guide = guidePlan("plan");

    expect(guide).toContain("Open on the problem, then follow one task's journey");
    expect(guide).toContain("## 3. Journey: one task from");
    expect(guide).toContain("## Rules for the plan stage");
  });

  // Mutation: ignoring the structure renders design-journey's journey template for every pick.
  it("renders the template of the structure it is given instead of design-journey's", () => {
    const guide = guidePlan("script", { structure: "scqa" });

    expect(guide).toContain("## 3. Question and answer");
    expect(guide).toContain("## 4. Supports, by importance");
    expect(guide).not.toContain("## 3. Journey: one task from");
  });

  it("keeps code-enforced owner rules and their thresholds out of the guide", () => {
    const guide = guidePlan("plan");

    expect(guide).not.toContain("at most 4");
    expect(guide).not.toContain("Show only a few new on-screen items");
    expect(guide).not.toContain("owner-FB3");
  });

  it("tells every stage to write for the ear: contractions, varied length, you, and we but never I", () => {
    const guide = guidePlan("script");

    expect(guide).toContain("## Write it to be spoken");
    expect(guide).toContain("Contract as people talk");
    expect(guide).not.toContain("Vary sentence length");
    expect(guide).toContain("Let a sentence run as long as its step of reasoning runs");
    expect(guide).toContain('Talk to the viewer as "you"');
    expect(guide).toContain('never as "I"');
    expect(guidePlan("plan")).toContain("## Write it to be spoken");
  });

  it("gives the script stage, and only it, the contrast-as-a-sentence craft line", () => {
    expect(guidePlan("script")).toContain("**register-N6**: Narration, a FENCE beat above all, states a contrast as its own sentence");
    expect(guidePlan("plan")).not.toContain("register-N6");
  });

  it("tells the script stage, and only it, to keep a beat concrete when a number moves to the screen", () => {
    const script = guidePlan("script");

    const line = /\*\*register-AV3\*\*: (.*)/.exec(script)?.[1] ?? "";

    expect(line).toContain("Each beat names a concrete thing");
    expect(line).toContain('never say "some" or "many"');
    expect(line).not.toMatch(/\d/);
    expect(guidePlan("plan")).not.toContain("register-AV3");
  });

  it("opens on a puzzle and asks for the promise as the question the video settles", () => {
    const guide = guidePlan("script");

    expect(guide).toContain("Open on the puzzle in a particular case.");
    expect(guide).toContain("The promise is the question the video settles");
  });

  it.each(["long-line-script.md", "style-rules.md"])("keeps every number out of %s, list markers aside", (name) => {
    const block = readFileSync(new URL(`../doctrine/guides/${name}`, import.meta.url), "utf8");

    expect(block.replace(/^\d+\. /gm, "")).not.toMatch(/\d/);
  });

  it("appends the long-line and style-rules blocks to the script guide", () => {
    const guide = guidePlan("script");

    expect(guide).toContain("## Long lines for the ear");
    expect(guide).toContain("## Style rules");
    expect(guide).not.toContain("Bold type");
    expect(guide).toContain("This will be read aloud by one narrator while pictures play.");
    expect(guide).toContain("Earlier pieces from this workflow were rejected for reading as machine-written.");
    expect(guide).toContain('Speak as "we", never "I"');
  });

  // Mutation: restoring talks-S11's short-sentence clause contradicts the long-line block.
  it("asks the script stage for long lines without also forbidding nested clauses", () => {
    const stage = "script";

    const guide = guidePlan(stage);

    expect(guide).toContain("## Long lines for the ear");
    expect(guide).not.toContain("no nested clauses");
  });

  it("keeps the long-line and style-rules blocks out of the plan guide", () => {
    const guide = guidePlan("plan");

    expect(guide).not.toContain("This will be read aloud by one narrator while pictures play.");
    expect(guide).not.toContain("Earlier pieces from this workflow were rejected for reading as machine-written.");
  });

  it("gives neither guide one-idea sentence advice or a 'be able to' phrase", () => {
    for (const stage of ["plan", "script"] as const) {
      const guide = guidePlan(stage);

      expect(guide).not.toContain("one idea");
      expect(guide).not.toContain("be able to");
    }
  });

  it("states spoken register as direction, with none of the Q-V11 bands", () => {
    const guide = guidePlan("script");
    const register = guide.split("## Write it to be spoken")[1]?.split("## Rules for")[0] ?? "";
    const craftLine = /\*\*register-N6\*\*: (.*)/.exec(guide)?.[1] ?? "";

    expect(register).not.toBe("");
    expect(craftLine).not.toBe("");
    expect(`${register}${craftLine}`).not.toMatch(/\d/);
  });
});

const SPINE = `# Story spine: parcel-desk-v1

## 3. Journey: one task from "a parcel arrives" to "a label prints"
| # | Step | What happens (one clause) | Why it is needed (what goes wrong without it) | Invariant it must keep | Today: how it breaks (fact id) |
|---|---|---|---|---|---|
| 1 | Scan | the scanner reads the barcode | no barcode, no parcel record | — | — |

## 4. Architecture that carries the task
| Part (map node) | Carries step(s) | Mechanism for each invariant it keeps | Constraint that forces it |
|---|---|---|---|
| Desk server | 1 | — | — |

## 5. Constraints (fixed, not chosen)
| Constraint | The mechanism it forces (a part from §4) |
|---|---|

## 6. Item ledger: every name the viewer will meet
| Item | Kind | Defined in beat | Reused in beats |
|---|---|---|---|
| Desk server | part | c2-2 | c3-1 |

## 8. Chapter order
| Ch | Question | Spine rows it covers |
|---|---|---|
| ch2 | How does a parcel get a label? | §3.1, Desk server |
`;

describe("guidePlan with a spine", () => {
  it("appends each act's spine rows and the ledger", () => {
    const guide = guidePlan("plan", { spine: parseSpine(SPINE) });

    expect(guide).toContain("### ch2: How does a parcel get a label?");
    expect(guide).toContain("- §3.1: Scan: the scanner reads the barcode");
    expect(guide).toContain("- Desk server (part; defined in c2-2; reused in c3-1)");
  });

  it("stays byte-identical to the spine-free guide when no spine is passed", () => {
    expect(guidePlan("plan", {})).toBe(guidePlan("plan"));
    expect(guidePlan("plan")).not.toContain("Spine rows per act");
  });
});

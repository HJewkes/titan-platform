import { describe, expect, it } from "vitest";
import { compareFacts, strictSentence } from "./fact-compare.js";
import type { FactKind } from "./facts.js";

const missingFrom = (original: string, rewrite: string): string[] => compareFacts(original, rewrite).missing.map((fact) => `${fact.kind}: ${fact.raw}`);

/** Kind, the lost fact, the original, a rewrite that keeps it, and the same rewrite with the loss planted. */
type Plant = [kind: FactKind, lost: string, original: string, faithful: string, planted: string];

const PLANTS: Plant[] = [
  ["number", "14", "The oven ran for 14 minutes.", "For 14 minutes the oven ran.", "For 25 minutes the oven ran."],
  ["number", "3", "The kiln had 3 cracks.", "There were three cracks in the kiln.", "There were 13 cracks in the kiln."],
  ["number", "two", "We found two leaks in the roof.", "The roof had 2 leaks.", "The roof had some leaks."],
  ["number", "Seven", "Seven boats left the harbour.", "From the harbour, 7 boats left.", "From the harbour, boats left."],
  ["number", "1,200", "The barn holds 1,200 bales.", "There is room for 1200 bales in the barn.", "There is room for 120 bales in the barn."],
  ["number", "12%", "Sales of jam rose 12% in June.", "In June, sales of jam rose 12 percent.", "In June, sales of jam rose by 12 jars."],
  ["number", "9:30", "The ferry leaves at 9:30 daily.", "Daily, the ferry leaves at 9:30.", "Daily, the ferry leaves at 9:45."],
  ["number", "2.5", "The rope is 2.5 metres long.", "The length of the rope is 2.5 metres.", "The length of the rope is 2 metres."],
  ["number", "5", "Drying takes 3-5 days in the loft.", "In the loft, drying takes 3 to 5 days.", "In the loft, drying takes 3 to 9 days."],
  ["number", "4", "The pump failed 4 times.", "Times the pump failed: 4.", "Times the pump failed: 4.5."],
  ["number", "12", "The red shed stores 12 drums. The blue barn lost 12 crates.", "The blue barn lost 12 crates. The red shed stores 12 drums.", "The blue barn lost 19 crates. The red shed stores 12 drums."],
  ["number", "40", "The new valves passed inspection (40 of 40).", "Inspection passed the new valves (40 of 40).", "Inspection passed the new valves (40 of 51)."],
  ["id", "AB-45", "The ticket AB-45 covers the gate.", "The gate is covered by AB-45.", "The gate is covered by a ticket."],
  ["id", "AB-46", "Ticket AB-46 covers the fence.", "The fence is covered by ticket 46.", "The fence is covered by QX-46."],
  ["id", "#45", "Change #45 fixed the hinge.", "The hinge was fixed in change 45.", "The hinge was fixed in change 451."],
  ["id", "orchard#77", "The pruning notes sit in orchard#77.", "The pruning notes are in #77.", "The pruning notes are in #78."],
  ["id", "3f9c2ab71d", "Commit 3f9c2ab71d added the lamp.", "The lamp came with commit 3f9c2ab.", "The lamp came with an earlier commit."],
  ["id", "1b4e28ba-2fa1-41d2-883f-0016d3cca427", "Run 1b4e28ba-2fa1-41d2-883f-0016d3cca427 stalled.", "The run that stalled is 1b4e28ba.", "The run that stalled is unknown."],
  ["name", "Marlowe", "The letter that Marlowe sent arrived.", "Marlowe's letter arrived.", "Their letter arrived."],
  ["name", "Orwell", "Orwell wrote the preface.", "The preface was written by Orwell.", "He wrote the preface."],
  ["name", "Björk", "The song that Björk chose is short.", "Björk chose a short song.", "She chose a short song."],
  ["name", "RKV", "The RKV test broke.", "The test named RKV broke.", "The test broke after a parkvale decision."],
  ["name", "gateKeeper", "The gateKeeper module logs each visit.", "Each visit is logged by the gate keeper module.", "Each visit is logged by it."],
  ["name", "seed_store", "The seed_store table is full.", "The seed store table is full.", "The table is full."],
  ["name", "barn-owl-2", "Ask barn-owl-2 about the schedule.", "For the schedule, ask barn-owl-2.", "For the schedule, ask it."],
  ["path", "src/garden/plan.ts", "The bug sits in src/garden/plan.ts today.", "Today the bug sits in `plan.ts`, the plan.ts file.", "Today the bug sits in the file."],
  ["path", "north/config.yaml", "Edit north/config.yaml first.", "First, edit north/config.yaml.", "First, edit south/config.yaml."],
  ["path", "tools/mow.ts", "The blade code is in tools/mow.ts now.", "Now tools/mow.ts holds the blade code.", "Now tools/mow.tsx holds the blade code."],
  ["path", "harvest.csv", "The totals are in harvest.csv already.", "Already harvest.csv has the totals.", "Already the sheet has the totals."],
  ["path", "https://example.com/soil", "Read https://example.com/soil.", "The page to read is https://example.com/soil today.", "The page to read is online."],
  ["path", "~/fields/map.json", "The map lives at ~/fields/map.json now.", "Now ~/fields/map.json holds the map.", "Now a file holds the map."],
  ["code", "water(plants)", "Call `water(plants)` at dawn.", "At dawn, call `water(plants)`.", "At dawn, call it."],
  ["code", "make compost", "To run `make compost` takes an hour.", "It takes an hour to run `make compost`.", "It takes an hour to run the command."],
  ["code", "SOIL_PH", "Set `SOIL_PH` before planting.", "Before planting, set `SOIL_PH`.", "Before planting, set the variable."],
  ["flag", "--dry-run", "Pass --dry-run to preview the digging.", "To preview the digging, pass --dry-run.", "To preview the digging, do a dry run."],
  ["flag", "--no-water", "Use --no-water in winter.", "In winter, use --no-water.", "In winter, use --no-water-log."],
  ["negation", "The heater did not start.", "The heater did not start.", "The heater didn't start.", "The heater did start."],
  ["negation", "The job did not stop and did not log.", "The job did not stop and did not log.", "The job didn't log and didn't stop.", "The job did stop and did not log."],
  ["negation", "The gate cannot close.", "The gate cannot close.", "Closing the gate: it can't close.", "The gate can close."],
  ["negation", "The crew left without the ladder.", "The crew left without the ladder.", "Without the ladder, the crew left.", "With the ladder, the crew left."],
  ["negation", "Nobody checked the boiler.", "Nobody checked the boiler.", "The boiler was checked by nobody.", "The boiler was checked by somebody."],
  ["negation", "The well is never dry.", "The valve is open. The well is never dry.", "The well is never dry. The valve is open.", "The valve is open."],
];

describe("compareFacts on planted losses", () => {
  it.each(PLANTS)("lists the lost %s %s", (kind, lost, original, _faithful, planted) => {
    expect(missingFrom(original, planted)).toContain(`${kind}: ${lost}`);
  });

  it.each(PLANTS)("lists nothing when the rewrite keeps the %s %s", (_kind, _lost, original, faithful) => {
    expect(missingFrom(original, faithful)).toEqual([]);
  });
});

describe("compareFacts", () => {
  it("finds nothing lost or added when a text is only reordered", () => {
    const original = "Marlowe closed AB-45 in 3 days. The pump did not fail. Logs are in farm/pump.log.";
    const reordered = "Logs are in farm/pump.log. Marlowe closed AB-45 in 3 days. The pump did not fail.";

    expect(compareFacts(original, reordered)).toEqual({ missing: [], added: [] });
  });

  it("gives a missing fact the sentence it came from", () => {
    const { missing } = compareFacts("The roof is new. The pump ran for 14 hours.", "The roof is new. The pump ran for hours.");

    expect(missing).toEqual([{ kind: "number", raw: "14", norm: "14", sentence: "The pump ran for 14 hours." }]);
  });

  it("says whether an added fact stands in the context", () => {
    const { added } = compareFacts("The pump failed.", "The pump failed in farm/pump.ts after 9 hours.", "We opened farm/pump.ts today.");

    expect(added.map(({ fact, inContext }) => [fact.raw, inContext])).toEqual([["farm/pump.ts", true], ["9", false]]);
  });

  it("lists an added number that the original holds only inside an id or code span", () => {
    const addedTo = (original: string, rewrite: string): string[] => compareFacts(original, rewrite).added.map(({ fact }) => fact.raw);

    expect(addedTo("The gate AB-45 failed often.", "The gate AB-45 failed 45 times.")).toEqual(["45"]);
    expect(addedTo("The gate AB-45 failed often.", "The gate in ticket 45 failed often.")).toEqual([]);
    expect(addedTo("It runs `retry 3` at dawn.", "It runs `retry 3` at dawn for 3 hours.")).toEqual(["3"]);
  });

  it.each(["fade-123", "cafe-4567", "AB-45", "#45", "barn-owl-2", "3f9c2ab71d", "1b4e28ba-2fa1-41d2-883f-0016d3cca427"])("finds %s unchanged in an unchanged text", (id) => {
    const text = `The note on ${id} is short.`;

    expect(compareFacts(text, text)).toEqual({ missing: [], added: [] });
    expect(strictSentence(text, text)).toEqual([]);
  });

  it("does not shorten a ticket id made of hash letters", () => {
    expect(missingFrom("The note on fade-123 is short.", "The note on fade-12 is short.")).toEqual(["id: fade-123"]);
  });

  it("lists every fact when the rewrite is empty", () => {
    expect(missingFrom("The pump did not run for 14 hours.", "")).toEqual(["number: 14", "negation: The pump did not run for 14 hours."]);
  });
});

/** Two sentences that differ only by a fact and the nearest thing that could pass for it. */
const LOOKALIKES: [what: string, one: string, other: string][] = [
  ["an id and a count", "The gate AB-45 failed often.", "The gate failed 45 times."],
  ["an id and a count of the same noun", "We closed AB-45 tickets.", "We closed 45 tickets."],
  ["a ticket reference and a count", "We closed ticket 45 today.", "We closed 45 today."],
  ["ids with different prefixes", "The gate AB-45 failed.", "The gate QX-45 failed."],
  ["hashes that part after seven characters", "It came with 3f9c2ab71d today.", "It came with 3f9c2ab99d today."],
  ["an id cut by a digit", "The note on fade-123 is short.", "The note on fade-12 is short."],
  ["two labels", "It broke in v2 again.", "It broke in v3 again."],
  ["a label and a number", "It broke in v2 again.", "It broke in 2 again."],
  ["a backticked flag and a word", "Run it with `--fast` today.", "Run it with fast today."],
  ["a bare flag and a word", "Run it with --fast today.", "Run it with fast today."],
  ["a short flag and its capital", "Run it with -d today.", "Run it with -D today."],
  ["commands that differ by case", "Run `git branch -D old` now.", "Run `git branch -d old` now."],
  ["code names in another style", "Set `FOO_BAR` here.", "Set `foo-bar` here."],
  ["a code span and plain words", "Set `foo_bar` here.", "Set foo bar here."],
  ["a number in code and a stated one", "It uses `retries 3` now.", "It uses 3 retries now."],
  ["a signed and an unsigned value", "It changed -5% overall.", "It changed 5% overall."],
  ["a spelled sign and none", "It reached minus 5 degrees.", "It reached 5 degrees."],
  ["a true minus sign and none", "It changed (\u22125) overall.", "It changed (5) overall."],
  ["a percentage and a count", "It changed 5% overall.", "It changed 5 overall."],
  ["two attached units", "It took 10ms overall.", "It took 10s overall."],
  ["a decimal point", "It was .5 wide.", "It was 5 wide."],
  ["a time and a decimal", "It ended at 9:30 then.", "It ended at 9.30 then."],
  ["a name and a pronoun", "The letter by Marlowe came.", "The letter by them came."],
  ["a name and an ordinary word", "Then Rose left.", "Then rose left."],
  ["paths in different folders", "See north/config.yaml now.", "See south/config.yaml now."],
  ["files with close extensions", "See tools/mow.ts now.", "See tools/mow.tsx now."],
  ["a negation and a flag holding one", "The run did not pass.", "The run did pass --no-log."],
];

describe("a fact and its lookalike", () => {
  it.each(LOOKALIKES)("strictSentence refuses to swap %s, either way", (_what, one, other) => {
    expect(strictSentence(one, other)).not.toEqual([]);
    expect(strictSentence(other, one)).not.toEqual([]);
  });

  // compareFacts ignores the case of a name, since it also reads rewrites that reorder a sentence.
  it.each(LOOKALIKES.filter(([what]) => what !== "a name and an ordinary word"))("compareFacts lists a swap of %s, either way", (_what, one, other) => {
    for (const { missing, added } of [compareFacts(one, other), compareFacts(other, one)]) expect([...missing, ...added]).not.toEqual([]);
  });

  it("neither function lists anything when a text is unchanged", () => {
    const texts = [...LOOKALIKES.flatMap(([, one, other]) => [one, other]), ...PLANTS.flatMap(([, , original, , planted]) => [original, planted])];
    const whole = texts.join("\n");

    expect(texts.filter((text) => strictSentence(text, text).length > 0)).toEqual([]);
    expect(compareFacts(whole, whole)).toEqual({ missing: [], added: [] });
  });
});

describe("strictSentence", () => {
  it.each([
    ["a number is spelled", "We saw 2 owls.", "We saw two owls."],
    ["thousands lose their comma", "We saw 1,200 owls.", "We saw 1200 owls."],
    ["percent is spelled", "It grew 5%.", "It grew 5 percent."],
    ["a unit gains a space", "It took 10ms.", "It took 10 ms."],
    ["an id loses its prefix", "The note on AB-45 is short.", "The note on #45 is short."],
    ["a ticket is named in words", "The note on #45 is short.", "The note on ticket 45 is short."],
    ["a hash is cut short", "It came with 3f9c2ab71d.", "It came with 3f9c2ab."],
    ["a flag gains backticks", "Pass --fast today.", "Pass `--fast` today."],
  ])("accepts an edit where %s", (_scenario, before, after) => {
    expect(strictSentence(before, after)).toEqual([]);
    expect(strictSentence(after, before)).toEqual([]);
  });

  it.each([
    ["a name that opens the sentence becomes a pronoun", "Orwell wrote the preface.", "He wrote the preface.", ["name lost: Orwell"]],
    ["a number appears", "The pump failed.", "The pump failed 3 times.", ["number added: 3"]],
    ["a spelled number becomes an ordinal", "We saw two owls.", "We saw the second owl.", ["number lost: two"]],
    ["one of two negations goes", "The job did not stop and did not log.", "The job did stop and did not log.", ["negation count changed"]],
    ["a path moves to another folder", "Edit north/config.yaml first.", "Edit south/config.yaml first.", ["path lost: north/config.yaml", "path added: south/config.yaml"]],
  ])("refuses an edit where %s", (_scenario, before, after, reasons) => {
    expect(strictSentence(before, after)).toEqual(reasons);
  });

  it.each([
    ["a repeated number", "40", "All 40 of 40 checks passed.", "All 40 checks passed."],
    ["a number that is also a label", "3", "Pump 3 failed 3 times.", "Pump 3 failed many times."],
    ["a number that is also in an id", "45", "The gate AB-45 failed 45 times.", "The gate AB-45 failed often."],
  ])("refuses an edit that drops or adds one mention of %s", (_scenario, number, more, fewer) => {
    expect(strictSentence(more, fewer)).toEqual([`number lost: ${number}`]);
    expect(strictSentence(fewer, more)).toEqual([`number added: ${number}`]);
  });

  it("refuses every planted number loss", () => {
    const accepted = PLANTS.filter(([kind, , original, , planted]) => kind === "number" && strictSentence(original, planted).length === 0);

    expect(accepted).toEqual([]);
  });

  it("accepts a rewording that keeps every fact", () => {
    expect(strictSentence("It was Marlowe who did not open the 2 gates.", "Marlowe didn't open the two gates.")).toEqual([]);
  });
});

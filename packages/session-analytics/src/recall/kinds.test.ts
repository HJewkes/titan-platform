import { describe, expect, it } from "vitest";
import { openLineageIndex, recall, refreshLineageIndex, type LineageLink, type RecallKind, type RecallRequest } from "../recall-entry.js";
import { LABELLED_MESSAGES } from "./kinds-fixture.js";
import { promiseIn, withdrawalIn } from "./kinds.js";
import { calls, link, message, pathOf, says, typed, World } from "./recall.fixture.js";

async function hitsOf(world: World, kind: RecallKind, { lineage = [link(1)], ...request }: Omit<RecallRequest, "kind"> & { lineage?: LineageLink[] } = {}) {
  const index = openLineageIndex(":memory:");
  await refreshLineageIndex(index, lineage, world.ports);
  return recall(index, { kind, ...request });
}
const quotesOf = async (...args: Parameters<typeof hitsOf>) => (await hitsOf(...args)).map((h) => h.quote);
const worldOf = (...events: World["events"]) => {
  const world = new World();
  world.events.push(...events);
  return world;
};

describe("recall by kind", () => {
  it("decided: finds owner answers, decisions by and for the agent, and endorsed messages, and no plain message", async () => {
    const world = worldOf(
      message(110, "human", "seat", "Use the walnut queue", { kind: "answer", ref: "m-109" }),
      message(120, "judge", "seat", "Keep the cap at eight", { kind: "decided", ref: "m-119" }),
      message(130, "peer", "seat", "Ship on Friday", { meta: { provenance: "human-endorsed" } }),
      message(140, "seat", "peer", "Take the smaller design", { kind: "decided", ref: "m-139" }),
      message(150, "peer", "seat", "We decided nothing yet"),
    );

    const hits = await hitsOf(world, "decided");

    expect(hits.map((h) => h.quote)).toEqual(["Take the smaller design", "Ship on Friday", "Keep the cap at eight", "Use the walnut queue"]);
    expect(new Set(hits.map((h) => h.basis))).toEqual(new Set(["structural"]));
  });

  it("decided: leaves out a decider's answer that the owner overruled", async () => {
    const world = worldOf(
      message(110, "judge", "seat", "Keep the cap at eight", { kind: "decided", ref: "m-109" }),
      message(120, "human", "seat", "No, make it ten", { kind: "answer", ref: "m-109" }),
    );

    expect(await quotesOf(world, "decided")).toEqual(["No, make it ten"]);
  });

  it("decided: leaves out the agent's own decision that the owner overruled in an answer to the asker", async () => {
    const world = worldOf(
      message(110, "seat", "peer", "Keep the cap at eight", { kind: "decided", ref: "m-109" }),
      message(111, "seat", "peer", "Take the smaller design", { kind: "decided", ref: "m-108" }),
      message(115, "ann", "peer", "Eight seems low", { ref: "m-108" }),
      message(120, "human", "peer", "No, make it ten", { kind: "answer", ref: "m-109" }),
    );

    expect(await quotesOf(world, "decided")).toEqual(["Take the smaller design"]);
  });

  it("owed: clears on any later message to the asker, in any thread, and not on one to someone else", async () => {
    const world = worldOf(
      message(110, "ann", "seat", "Which branch is it on?"),
      message(111, "bob", "seat", "Can you look at the cap?", { kind: "question" }),
      message(120, "seat", "ann", "Unthreaded answer"),
      message(130, "ann", "seat", "And the test?"),
    );

    expect(await hitsOf(world, "owed")).toMatchObject([
      { speaker: "ann", quote: "And the test?", basis: "structural" },
      { speaker: "bob", quote: "Can you look at the cap?", basis: "structural" },
    ]);
  });

  it("owed: clears when the asker takes the ask back, and keeps the ask that replaces it", async () => {
    const world = worldOf(
      message(110, "ann", "seat", "Can you review #41?"),
      message(111, "ann", "seat", "Can you review #42?"),
      message(112, "bob", "seat", "Can you review #43?"),
      message(120, "ann", "seat", "Never mind #41, it landed."),
      message(130, "bob", "seat", "Ignore my last message, please take #44 instead."),
    );

    expect(await quotesOf(world, "owed")).toEqual(["Ignore my last message, please take #44 instead.", "Can you review #42?"]);
  });

  it("owed: leaves out the broker's notices, automation that writes as the owner, and clean final reports", async () => {
    const world = worldOf(
      message(110, "agent-chat", "seat", "worker exited"),
      message(111, "human", "seat", "Nightly run finished", { meta: { source: "cron" } }),
      message(112, "worker", "seat", "Status: DONE\nAll in."),
      message(113, "worker2", "seat", "Status: BLOCKED\nNeed a token."),
      message(114, "human", "seat", "How far along is it?", { meta: { source: "console" } }),
    );

    expect(await quotesOf(world, "owed")).toEqual(["How far along is it?", "Status: BLOCKED\nNeed a token."]);
  });

  it("promised: keeps a promise until a later message to the same agent names the same pull request, task or message", async () => {
    const world = worldOf(
      message(110, "seat", "ann", "I'll merge #41 tonight."),
      message(111, "seat", "ann", "I'll write up DEMO-7."),
      message(112, "seat", "ann", "I'll answer that tomorrow.", { ref: "m-105" }),
      message(113, "seat", "ann", "I'll merge acme/demo#42 tonight."),
      message(120, "seat", "ann", "Merged acme/demo#41."),
      message(121, "seat", "bob", "DEMO-7 is written up."),
      message(122, "seat", "ann", "Here is the answer.", { ref: "m-105" }),
      message(123, "seat", "ann", "Merged acme/other#42."),
      message(124, "ann", "seat", "I'll look at DEMO-9."),
    );

    expect(await hitsOf(world, "promised")).toMatchObject([
      { quote: "I'll merge acme/demo#42 tonight.", basis: "phrase" },
      { quote: "I'll write up DEMO-7.", basis: "phrase" },
    ]);
  });

  it("promised: quotes the promise and not the start of a long message", async () => {
    const world = worldOf(message(110, "seat", "ann", `${"Background line. ".repeat(60)}I'll merge it tonight.`));

    expect((await quotesOf(world, "promised"))[0]).toContain("I'll merge it tonight.");
  });

  it("asked: marks an ask filed when a task add or a message to the owner followed in the same generation", async () => {
    const world = worldOf(message(310, "human", "seat", "And from the console"), message(320, "seat", "human", "Here you are"), message(330, "human", "seat", "Nightly", { meta: { source: "cron" } }));
    world.write(pathOf(1), [typed(101, "Please track the cap"), calls(102, "Bash", { command: "active-work task add demo 'Track the cap'" }), typed(103, "Also the queue"), calls(104, "Bash", { command: "active-work task show demo DEMO-7" })]);
    world.write(pathOf(2), [typed(201, "And the docs"), says(202, "Looking."), calls(203, "Bash", { command: "echo active-work task add" })]);

    const hits = await hitsOf(world, "asked", { lineage: [link(1), link(2), link(3)] });

    expect(hits.map((h) => [h.quote, h.speaker, h.basis, h.filed])).toEqual([
      ["And from the console", "human", "structural", true],
      ["And the docs", "human", "structural", false],
      ["Also the queue", "human", "structural", false],
      ["Please track the cap", "human", "structural", true],
    ]);
  });

  it.each(["mcp__active-work__active__task__add", "mcp__plugin_active-work_active-work__task_add"])("asked: marks an ask filed by a task add through %s", async (tool) => {
    const world = new World();
    world.write(pathOf(1), [typed(101, "Please track the cap"), calls(102, tool, { initiative: "demo", title: "Track the cap" }), typed(103, "Also the queue")]);

    expect((await hitsOf(world, "asked")).map((h) => [h.quote, h.filed])).toEqual([["Also the queue", false], ["Please track the cap", true]]);
  });

  it("reported: finds the Status reports the agent received, and not its own or a message about one", async () => {
    const world = worldOf(
      message(110, "worker", "seat", "Status: DONE_WITH_CONCERNS\nOne flaky test."),
      message(111, "seat", "lead", "Status: DONE\nMine."),
      message(112, "worker", "seat", "My status: nearly done"),
    );

    expect(await hitsOf(world, "reported")).toMatchObject([{ speaker: "worker", quote: "Status: DONE_WITH_CONCERNS\nOne flaky test.", basis: "structural" }]);
  });

  it.each(["DEMO-7", "tp-operator", "m-105", "acme/demo#41", "src/a-b.ts"])("quotes a long report from where it names %s", async (about) => {
    const world = worldOf(message(110, "worker", "seat", `Status: BLOCKED\n${"Background line. ".repeat(60)}Waiting on ${about} now.`));

    expect((await quotesOf(world, "reported", { about }))[0]).toContain(`Waiting on ${about} now.`);
  });

  it("types the messages of a past generation under another name whose transcript was gone before the first refresh", async () => {
    const world = worldOf(
      message(110, "ann", "old-seat", "Which branch is it on?"),
      message(120, "old-seat", "bob", "I'll write up DEMO-7."),
      message(130, "worker", "old-seat", "Status: DONE\nAll in."),
      message(210, "ann", "old-seat", "Sent after the handover"),
    );
    const lineage = [link(1, { agentName: "old-seat", transcriptPath: null }), link(2, { began: "successor" })];

    expect(await quotesOf(world, "owed", { lineage })).toEqual(["Which branch is it on?"]);
    expect(await quotesOf(world, "promised", { lineage })).toEqual(["I'll write up DEMO-7."]);
    expect(await quotesOf(world, "reported", { lineage })).toEqual(["Status: DONE\nAll in."]);
  });

  it("combines with a query, an entity and a generation, and reads more events than fit in one request", async () => {
    const world = worldOf(...Array.from({ length: 600 }, (_, i) => message(1000 + i, `peer${i}`, "seat", i === 3 ? "walnut and #41" : `filler ${i}`)), message(50, "peer", "seat", "early walnut"));
    const byId = world.ports.eventsById;
    world.ports.eventsById = (ids) => (ids.length > 500 ? [] : byId(ids));

    expect(await quotesOf(world, "owed", { query: "walnut", about: "#41" })).toEqual(["walnut and #41"]);
    expect(await quotesOf(world, "owed", { query: "walnut", lineage: [link(1, { start: null }), link(2)], generation: 1 })).toEqual(["early walnut"]);
    expect(await quotesOf(world, "owed", { limit: 2 })).toEqual(["filler 599", "filler 598"]);
  });
});

describe("the phrase lists", () => {
  it.each([["promise", promiseIn], ["withdrawal", withdrawalIn]] as const)("find a %s with a precision of at least 0.8 on the labelled messages", (label, find) => {
    const found = LABELLED_MESSAGES.filter(([, text]) => find(text) !== null);
    const right = found.filter(([actual]) => actual === label).length;
    const precision = right / found.length;
    const recalled = right / LABELLED_MESSAGES.filter(([actual]) => actual === label).length;
    process.stdout.write(`${label} phrases: precision ${precision.toFixed(3)}, recall ${recalled.toFixed(3)} on ${LABELLED_MESSAGES.length} messages\n`);

    expect(LABELLED_MESSAGES.length).toBeGreaterThanOrEqual(60);
    expect(precision).toBeGreaterThanOrEqual(0.8);
    expect(recalled).toBeGreaterThanOrEqual(0.8);
  });
});

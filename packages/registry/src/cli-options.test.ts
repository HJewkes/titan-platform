import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  camelizeFlagKey,
  coerceCliValue,
  collectCliArgs,
  collectOptionParser,
  commandPath,
  ensureGroup,
  flagToKey,
  optionFlagSpec,
  optionDefault,
  positionalSpec,
  readCommanderOption,
} from "./cli-options.js";
import { invokeCommand } from "./invoke.js";
import { defineCommand, type BaseContext } from "./types.js";

const cliContext = (): BaseContext => ({ warnings: [], format: "json" });

const wrap = defineCommand({
  name: "wrap",
  description: "wrap a session",
  args: z.object({
    slug: z.string(),
    note: z.string().optional(),
    ship_target: z.string().optional(),
    no_loops: z.boolean().optional(),
    limit: z.number().optional(),
    tags: z.array(z.string()).optional(),
    scores: z.array(z.number()).optional(),
    roles: z.array(z.enum(["reader", "writer"])).optional(),
    labels: z.array(z.string()).default(["untriaged"]),
    dry_run: z.boolean().optional(),
  }),
  result: z.void(),
  cli: {
    positional: ["slug", "note"],
    options: {
      ship_target: { long: "--ship-target", description: "target" },
      no_loops: { long: "--no-loops", description: "assert no loops" },
      limit: { long: "--limit", short: "-n", description: "limit" },
      tags: { long: "--tags", description: "tags" },
      scores: { long: "--score", description: "scores" },
      roles: { long: "--role", description: "roles" },
      labels: { long: "--label", description: "labels" },
      dry_run: { long: "--dry-run", description: "dry run" },
    },
  },
  async run() {},
});

describe("flag key mapping", () => {
  it("maps hyphenated flags to snake_case keys and back to commander camelCase", () => {
    expect(flagToKey("--ship-target")).toBe("ship_target");
    expect(camelizeFlagKey("ship_target")).toBe("shipTarget");
  });

  it("drops a trailing required, optional or variadic placeholder", () => {
    expect(flagToKey("--spawner <name>")).toBe("spawner");
    expect(flagToKey("--ship-target [name]")).toBe("ship_target");
    expect(flagToKey("--names <names...>")).toBe("names");
  });

  it("keys a short alias form by its long flag", () => {
    expect(flagToKey("-s, --spawner <name>")).toBe("spawner");
  });

  it("leaves a boolean flag and a --no-* negation unchanged", () => {
    expect(flagToKey("--dry-run")).toBe("dry_run");
    expect(flagToKey("--no-loops")).toBe("no_loops");
  });

  it("splits dotted command names into a sub-command path", () => {
    expect(commandPath("task.add")).toEqual(["task", "add"]);
    expect(commandPath("wrap")).toEqual(["wrap"]);
  });

  it("creates a missing group chain once and reuses it", () => {
    const root = fakeGroup("root");

    const first = ensureGroup(root, ["task", "note"]);
    const again = ensureGroup(root, ["task", "note"]);

    expect(again).toBe(first);
    expect(root.commands.map((c) => c.name())).toEqual(["task"]);
    expect(first.help).toBe("note commands");
  });
});

interface FakeGroup {
  commands: FakeGroup[];
  help: string;
  name(): string;
  command(name: string): FakeGroup;
  description(text: string): void;
}

function fakeGroup(name: string): FakeGroup {
  const group: FakeGroup = {
    commands: [],
    help: "",
    name: () => name,
    command: (child) => {
      const created = fakeGroup(child);
      group.commands.push(created);
      return created;
    },
    description: (text) => {
      group.help = text;
    },
  };
  return group;
}

describe("readCommanderOption", () => {
  it("reads a --no-* flag off commander's negated stem", () => {
    expect(readCommanderOption({ loops: false }, "--no-loops")).toBe(true);
    expect(readCommanderOption({}, "--no-loops")).toBeUndefined();
  });

  it("reads an option declared with a placeholder or a short alias", () => {
    expect(readCommanderOption({ spawner: "a" }, "--spawner <name>")).toBe("a");
    expect(readCommanderOption({ spawner: "a" }, "-s, --spawner [name]")).toBe("a");
    expect(readCommanderOption({ names: ["a"] }, "--names <names...>")).toEqual(["a"]);
  });

  it("reads a negation declared with a short alias", () => {
    expect(readCommanderOption({ loops: false }, "-x, --no-loops")).toBe(true);
  });

  it("does not hand the negation's false to the paired value flag", () => {
    expect(readCommanderOption({ notes: false }, "--notes")).toBeUndefined();
  });

  it("reads camelCase then snake_case keys", () => {
    expect(readCommanderOption({ shipTarget: "npm" }, "--ship-target")).toBe("npm");
    expect(readCommanderOption({ ship_target: "npm" }, "--ship-target")).toBe("npm");
  });
});

describe("coerceCliValue", () => {
  it("coerces by schema kind and leaves unknown kinds alone", () => {
    expect(coerceCliValue("true", "boolean")).toBe(true);
    expect(coerceCliValue("42", "number")).toBe(42);
    expect(coerceCliValue("abc", "number")).toBe("abc");
    expect(coerceCliValue("x", "string")).toBe("x");
    expect(coerceCliValue(undefined, "number")).toBeUndefined();
  });

  it("wraps a single array value into a one-element array, never a bare string", () => {
    expect(coerceCliValue("a", "array", "string")).toEqual(["a"]);
  });

  it("passes through the many values a repeatable flag already collected", () => {
    expect(coerceCliValue(["a", "b", "c"], "array", "string")).toEqual(["a", "b", "c"]);
  });

  it("coerces each array element by the element kind", () => {
    expect(coerceCliValue(["1", "2"], "array", "number")).toEqual([1, 2]);
  });

  it("leaves enum elements as raw strings for zod to validate", () => {
    expect(coerceCliValue(["reader", "bogus"], "array", "enum")).toEqual(["reader", "bogus"]);
  });
});

describe("collectOptionParser", () => {
  it("gives an accumulator for an array-typed field", () => {
    const parser = collectOptionParser(wrap, "tags");
    expect(parser).toBeTypeOf("function");
    expect(parser!("a", undefined)).toEqual(["a"]);
    expect(parser!("b", ["a"])).toEqual(["a", "b"]);
  });

  it("is undefined for a scalar or boolean field", () => {
    expect(collectOptionParser(wrap, "ship_target")).toBeUndefined();
    expect(collectOptionParser(wrap, "dry_run")).toBeUndefined();
  });
});

describe("collectCliArgs", () => {
  it("assembles positionals and options into the args record, coerced", () => {
    const raw = collectCliArgs(wrap, ["tp", undefined], { loops: false, limit: "3", tags: ["a", "b"], dryRun: true });
    expect(raw).toEqual({ slug: "tp", no_loops: true, limit: 3, tags: ["a", "b"], dry_run: true });
  });

  it("produces args that pass the command's own schema", () => {
    const raw = collectCliArgs(wrap, ["tp"], { shipTarget: "npm" });
    expect(wrap.args.safeParse(raw).success).toBe(true);
  });

  it("leaves an array field undefined when its flag never occurred, so zod's default applies", () => {
    const raw = collectCliArgs(wrap, ["tp"], {});
    expect(raw).not.toHaveProperty("labels");
    expect(wrap.args.parse(raw).labels).toEqual(["untriaged"]);
  });

  it("turns one occurrence of a repeatable flag into a one-element array", () => {
    const raw = collectCliArgs(wrap, ["tp"], { tags: ["a"] });
    expect(raw.tags).toEqual(["a"]);
  });

  it("turns many occurrences of a repeatable flag into a many-element array", () => {
    const raw = collectCliArgs(wrap, ["tp"], { tags: ["a", "b", "c"] });
    expect(raw.tags).toEqual(["a", "b", "c"]);
  });

  it("coerces an array of numbers element by element", () => {
    const raw = collectCliArgs(wrap, ["tp"], { score: ["1", "2.5"] });
    expect(raw.scores).toEqual([1, 2.5]);
  });

  it("rejects an array of enums with an invalid member at schema validation", () => {
    const raw = collectCliArgs(wrap, ["tp"], { role: ["reader", "bogus"] });
    expect(raw.roles).toEqual(["reader", "bogus"]);
    expect(wrap.args.safeParse(raw).success).toBe(false);
  });

  it("accepts an array of enums whose members all validate", () => {
    const raw = collectCliArgs(wrap, ["tp"], { role: ["reader", "writer"] });
    expect(wrap.args.safeParse(raw).success).toBe(true);
  });
});

describe("commander spec strings", () => {
  it("renders boolean options as bare flags and others with a value", () => {
    expect(optionFlagSpec(wrap, "dry_run", wrap.cli!.options!.dry_run!)).toBe("--dry-run");
    expect(optionFlagSpec(wrap, "limit", wrap.cli!.options!.limit!)).toBe("-n, --limit <value>");
  });

  it("renders an array-typed field the same as a scalar; only repetition differs", () => {
    expect(optionFlagSpec(wrap, "tags", wrap.cli!.options!.tags!)).toBe("--tags <value>");
  });

  it("brackets optional positionals", () => {
    expect(positionalSpec(wrap, "slug")).toBe("<slug>");
    expect(positionalSpec(wrap, "note")).toBe("[note]");
  });
});

describe("CLI consumer metadata", () => {
  const send = defineCommand({
    name: "send", description: "send text",
    args: z.object({
      to: z.string(), text: z.array(z.string()), brief: z.array(z.string()).optional(),
      numbers: z.array(z.number()), since: z.string().default("now"),
      interval: z.number().default(0), enabled: z.boolean().default(false),
      optionalDefault: z.string().default("inner").optional(),
    }),
    result: z.void(), cli: { positional: ["to", "text", "numbers"] }, async run() {},
  });
  it("preserves explicit value placeholders and leaves boolean options bare", () => {
    expect(optionFlagSpec(wrap, "ship_target", { long: "--ship-target", description: "", valueName: "path" })).toBe("--ship-target <path>");
    expect(optionFlagSpec(wrap, "limit", { long: "--limit", short: "-n", description: "", valueName: "n" })).toBe("-n, --limit <n>");
    expect(optionFlagSpec(wrap, "dry_run", { long: "--dry-run", description: "", valueName: "unused" })).toBe("--dry-run");
    expect(optionFlagSpec(wrap, "ship_target", { long: "--ship-target", description: "" })).toBe("--ship-target <value>");
  });
  it("keeps a placeholder the long option already declares", () => {
    expect(optionFlagSpec(wrap, "spawner", { long: "--spawner <name>", description: "" })).toBe("--spawner <name>");
    expect(optionFlagSpec(wrap, "spawner", { long: "--spawner <name>", short: "-s", description: "" })).toBe("-s, --spawner <name>");
    expect(optionFlagSpec(wrap, "ship_target", { long: "--ship-target [name]", description: "" })).toBe("--ship-target [name]");
    expect(optionFlagSpec(wrap, "dry_run", { long: "--dry-run", description: "" })).toBe("--dry-run");
    expect(optionFlagSpec(wrap, "limit", { long: "--limit", description: "" })).toBe("--limit <value>");
  });
  it("renders required and optional array positionals as variadic arguments", () => {
    expect(positionalSpec(send, "to")).toBe("<to>");
    expect(positionalSpec(send, "text")).toBe("<text...>");
    expect(positionalSpec(send, "brief")).toBe("[brief...]");
  });
  it("coerces each variadic positional element by its schema", () => {
    expect(collectCliArgs(send, ["peer", ["hello", "world"], ["1", "2"]], {})).toEqual({
      to: "peer", text: ["hello", "world"], numbers: [1, 2],
    });
  });
  it("leaves an omitted optional variadic positional absent, as Commander passes []", () => {
    expect(collectCliArgs(send, ["peer", [], []], {})).toEqual({ to: "peer" });
  });
  it("applies a defaulted variadic positional's default through invokeCommand when omitted", async () => {
    const tag = defineCommand({
      name: "tag", description: "tag a peer",
      args: z.object({ to: z.string(), labels: z.array(z.string()).default(["untriaged"]) }),
      result: z.array(z.string()), cli: { positional: ["to", "labels"] },
      async run({ labels }) { return labels; },
    });
    const { envelope } = await invokeCommand(tag, collectCliArgs(tag, ["peer", []], {}), cliContext());
    expect(envelope).toMatchObject({ ok: true, data: ["untriaged"] });
  });
  it("accepts omission of an optional non-empty variadic positional", async () => {
    const note = defineCommand({
      name: "note", description: "note a peer",
      args: z.object({ to: z.string(), words: z.array(z.string()).min(1).optional() }),
      result: z.boolean(), cli: { positional: ["to", "words"] },
      async run({ words }) { return words === undefined; },
    });
    const { envelope } = await invokeCommand(note, collectCliArgs(note, ["peer", []], {}), cliContext());
    expect(envelope).toMatchObject({ ok: true, data: true });
  });
  it("reads only explicit defaults, including false, zero and optional wrappers", () => {
    expect(optionDefault(send, "since")).toBe("now");
    expect(optionDefault(send, "interval")).toBe(0);
    expect(optionDefault(send, "enabled")).toBe(false);
    expect(optionDefault(send, "optionalDefault")).toBe("inner");
    expect(optionDefault(send, "to")).toBeUndefined();
    expect(optionDefault(send, "missing")).toBeUndefined();
    expect(optionDefault(wrap, "labels")).toEqual(["untriaged"]);
  });
});

describe("exact true literal switches", () => {
  const cmd = defineCommand({
    name: "fixture", description: "fixture",
    args: z.object({
      required: z.literal(true),
      optional: z.literal(true).optional(),
      nestedOptional: z.literal(true).optional().optional(),
      nullable: z.literal(true).nullable(),
      nullish: z.literal(true).nullish(),
      defaulted: z.literal(true).default(true),
      mode: z.literal("safe"),
      disabled: z.literal(false),
      mixed: z.literal([true, "safe"]),
      nullableValues: z.literal([true, null]),
    }),
    result: z.void(), async run() {},
  });

  it.each([
    ["required", "--required"], ["optional", "--optional"], ["nestedOptional", "--nestedOptional"],
    ["nullable", "--nullable <value>"], ["nullish", "--nullish <value>"],
    ["defaulted", "--defaulted <value>"], ["mode", "--mode <value>"],
    ["disabled", "--disabled <value>"], ["mixed", "--mixed <value>"],
    ["nullableValues", "--nullableValues <value>"],
  ])("renders %s without broadening literal classification", (key, expected) => {
    expect(optionFlagSpec(cmd, key, { long: "--" + key, description: "" })).toBe(expected);
  });

  it("keeps short true switches bare even with a value label", () => {
    expect(optionFlagSpec(cmd, "required", { long: "--required", short: "-r", valueName: "unused", description: "" })).toBe("-r, --required");
    expect(optionFlagSpec(cmd, "mode", { long: "--mode", short: "-m", valueName: "choice", description: "" })).toBe("-m, --mode <choice>");
  });
});

# @titan-design/registry

Define a command once with zod, then project it onto every surface: a CLI, an MCP tool
list, or an HTTP RPC route. One definition, no parallel schema maintenance.

Tier 1 of the titan-platform DAG. Extracted from active-work's `src/registry/` (TP-2).
Depends on `@titan-design/rpc-protocol` and `zod` (peer, v4).

## Define and register

```ts
import { z } from "zod";
import { createRegistry, defineCommand, type BaseContext } from "@titan-design/registry";

interface Ctx extends BaseContext {
  root: string; // product-specific fields extend BaseContext
}

const registry = createRegistry<Ctx>();

registry.register(
  defineCommand<{ slug: string; force?: boolean }, { ok: true }, Ctx>({
    name: "task.done",
    description: "Mark a task done",
    args: z.object({ slug: z.string(), force: z.boolean().optional() }),
    result: z.object({ ok: z.literal(true) }),
    cli: { positional: ["slug"], options: { force: { long: "--force", description: "Skip checks" } } },
    async run(args, ctx) { /* ... */ return { ok: true }; },
  }),
);
```

`createRegistry()` returns an instance, not a module singleton, so each product owns its
registry. `register` throws on a duplicate name; `list()` is sorted for stable output.

## Invoke from any surface

```ts
import { invokeCommand, EXIT } from "@titan-design/registry";

const { envelope, exitCode } = await invokeCommand(cmd, rawArgs, ctx, {
  invalidArgsCode: EXIT.USAGE, // CLIs; servers default to EXIT.DATAERR
});
```

`invokeCommand` validates with the command's zod schema, runs it, and always returns a
JSON envelope (`{ ok: true, data, warnings? }` or `{ ok: false, error, code }`). It never
throws. Thrown errors map to a code through their numeric `code` property by default;
pass `formatError` to use your own error hierarchy.
The envelope type, its constructors, and `EXIT` are defined in
`@titan-design/rpc-protocol` and re-exported here; browser code should import them from there.

`CommandMapOf<{ "task.list": typeof taskList }>` derives the `CommandMap` that
`@titan-design/rpc-client` is generic over. It is type-only: browser code imports it with
`import type`, so zod and this package stay out of the bundle. Keys must equal each
command's `name`; the type cannot check that, because `defineCommand` widens `name` to `string`.

## Call by name in process

```ts
import { EXIT, inProcessCaller } from "@titan-design/registry";

const call = inProcessCaller(registry, () => createContext(), { invalidArgsCode: EXIT.DATAERR });
const envelope = await call("task.list", { status: "open" });
```

`inProcessCaller` looks the command up by name and runs it through `invokeCommand`. An
unregistered name returns `{ ok: false, error: "Unknown command: <name>", code: EXIT.USAGE }`
instead of throwing. The context is a thunk, built fresh per call, so warnings one call pushes
never appear in the next call's envelope. The returned function fits a `DataSource["call"]` slot.

## CLI projection

Commander-free helpers so the product owns the commander wiring:

- `commandPath("task.done")` gives the sub-command path, and `ensureGroup(program, parts)` walks or
  creates the parent sub-commands on a commander program.
- `positionalSpec(cmd, "slug")` gives `<slug>` or `[slug]` depending on the schema.
- `optionFlagSpec(cmd, "force", opt)` gives `--force` for booleans, `--x <value>` otherwise.
- `collectOptionParser(cmd, "tags")` gives commander's accumulator function for an
  array-typed field, or `undefined` for anything else. Pass it as the option's third
  argument so repeated occurrences of the flag append instead of overwriting: commander
  calls this per occurrence, `collectCliArgs` never sees a plain string for that field.
- `collectCliArgs(cmd, positionals, opts)` reads commander's parsed values back into the
  args record, coerced by schema kind. It handles commander's `--no-*` negation, which
  stores `false` under the stem and never defines the `no*` key. An array field's elements
  are each coerced by the array's element kind, so `z.array(z.number())` yields numbers.

```ts
for (const [key, opt] of Object.entries(cmd.cli?.options ?? {})) {
  const parser = collectOptionParser(cmd, key);
  const spec = optionFlagSpec(cmd, key, opt);
  parser ? sub.option(spec, opt.description, parser) : sub.option(spec, opt.description);
}
```

An array field's flag renders the same `--x <value>` as a scalar; only repeated
occurrences differ from a single-value flag (`--tag a --tag b` yields `["a", "b"]`).
Variadic (`<value...>`) is deliberately not used, since it swallows trailing positionals.

## MCP projection

```ts
import { commandToTool, toolNameToCommandName } from "@titan-design/registry";

const naming = { prefix: "active__" };
const tools = registry.list().map((cmd) => commandToTool(cmd, naming));
const name = toolNameToCommandName("active__task__done", naming); // "task.done"
```

`inputSchema` comes from zod 4's native `toJSONSchema`, with `$schema` and `definitions`
stripped because some MCP clients reject them at the root.

A command declaring `mcp: false` is not offered as an MCP tool. The
[`daemon`](../daemon/README.md) MCP server leaves it out of `ListTools` and answers
`CallTool` for it as an unknown tool. A product that builds its own tool list from
`commandToTool` filters on `cmd.mcp !== false`. The CLI and `/rpc` still serve the command,
so this is not an authorization check.

## Schema introspection

`unwrapSchema`, `schemaKind`, `fieldSchema`, and `isOptionalField` use zod 4's public
`instanceof` classes and `def`, not the `_zod` internals the original dispatcher reached
into. A `.default()` field counts as optional input.

## Consumer-specific schema and validation text

The optional third argument to `commandToTool` accepts zod's `io` and `override`.
Pass `{ io: "input" }` to describe accepted input, including nested object unknown-key
handling. An `override` callback controls a consumer's schema representation.
Omitting `io` preserves the existing output-mode schema.

`InvokeOptions.formatInvalidArgs(issues)` supplies product validation wording without
an added prefix; invalid arguments never run the command. `invalidArgsCode` still
controls the envelope code. Omitting the formatter preserves the existing
`Invalid arguments: ...` message. A formatter exception passes through `formatError`.

## CLI labels, variadic positionals and defaults

`CliOption.valueName` controls a value flag's placeholder (`<path>`, `<n>`);
omitting it keeps `<value>`. Booleans and exact `z.literal(true)` fields (including
optional wrappers) stay bare. String, false and mixed literals take a value.
Nullable and default-wrapped true literals are not supported as switches yet.
Array-typed positional arguments render `<text...>` or `[brief...]` when optional
and swallow every remaining argument, so an array positional must be the last one.
Their values are coerced element by element. An omitted variadic is left out of the
args (Commander's `[]` is dropped), so zod defaults apply and the CLI matches MCP and
HTTP. Repeatable option flags still do not use variadic syntax, so they cannot
swallow trailing positionals.

`optionDefault(command, key)` reads a field's explicit zod default for the product
to pass into Commander. Missing/non-default fields return undefined; zero and
false remain valid defaults. It does not parse args or run schema transforms, but a
function default (`.default(() => ...)`) is evaluated on each call.

## Truncating tool output to a byte budget

```ts
import { truncateOutput } from "@titan-design/registry";

const { text, truncated, omittedLines } = truncateOutput(stdout, { maxBytes: 16_384 });
```

`truncateOutput` returns the input unchanged when its UTF-8 size fits `maxBytes`. Otherwise
it keeps whole lines from both ends, about 60 percent of the kept lines from the head and 40
from the tail (`headRatio` changes the split), joined by `\n--- N lines omitted ---\n`, and
keeps as many lines as fit. When not even the first and last line fit, as with one long line,
it cuts at code point boundaries around `\n--- truncated ---\n` instead, and below the
marker's own size it returns a bare prefix. `separator` replaces either marker.

The output never exceeds `maxBytes`. `omittedLines` counts lines none of whose characters
reach the output, so it is never negative and a partly kept line is not omitted.
`originalLines` counts `\n`-separated lines, so an empty string is one line.
A negative or fractional `maxBytes`, or a `headRatio` outside 0 to 1, throws a `RangeError`.

import { z } from "zod";

export const SESSION_LAYOUT_SCHEMA = "titan-session-layout/v1";

/** Becomes `<name>.json`, so it must stay one plain path segment. */
const saveNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/, "must be a plain file name of at most 64 characters");

/** Printed inside a command for the human to copy, so nothing a shell would interpret. */
const agentNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "must be an agent-chat agent name");

/** Reaches `claude --resume` as an argument, so a value that could read as a flag is refused. */
const sessionIdSchema = z.guid();

export type LayoutNode = { pane: string } | { split: "vertical" | "horizontal"; children: LayoutNode[] };

/** `vertical` is iTerm2's word for panes side by side; `horizontal` is one above the other. */
const layoutNodeSchema: z.ZodType<LayoutNode> = z.lazy(() =>
  z.union([
    z.strictObject({ pane: z.string().min(1) }),
    z.strictObject({ split: z.enum(["vertical", "horizontal"]), children: z.array(layoutNodeSchema).min(2) }),
  ]),
);

const savedSessionSchema = z.object({
  id: sessionIdSchema,
  /** Null means the default account. */
  configDir: z.string().min(1).nullable(),
  name: z.string().nullable(),
});

const paneBase = {
  /** Null when it could not be read. */
  cwd: z.string().min(1).nullable(),
  profile: z.string(),
  columns: z.int().positive(),
  rows: z.int().positive(),
};

const savedPaneSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("claude"), ...paneBase, session: savedSessionSchema }),
  z.object({ kind: z.literal("agent-chat"), ...paneBase, session: savedSessionSchema, agent: agentNameSchema }),
  z.object({ kind: z.literal("remote"), ...paneBase, title: z.string() }),
  z.object({ kind: z.literal("shell"), ...paneBase }),
]);

/** What a human attached to a session. */
export const sessionMarksSchema = z.object({
  group: z.string().nullable(),
  order: z.number().nullable(),
  starred: z.boolean(),
  colour: z.string().regex(/^#[0-9a-f]{6}$/i, "must be a #rrggbb colour").nullable(),
  note: z.string(),
  tags: z.array(z.string()),
});

const savedTabSchema = z.object({
  selected: z.boolean(),
  /** `approximate` when the split tree was rebuilt from pane sizes. */
  fidelity: z.enum(["exact", "approximate"]),
  root: layoutNodeSchema,
});

const savedWindowSchema = z.object({
  bounds: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  tabs: z.array(savedTabSchema),
});

const paneIds = (node: LayoutNode): string[] => ("pane" in node ? [node.pane] : node.children.flatMap(paneIds));

/** A save file. Every pane is placed exactly once, so a reader never meets a dangling id. */
export const sessionLayoutSchema = z
  .object({
    schema: z.literal(SESSION_LAYOUT_SCHEMA),
    name: saveNameSchema,
    savedAt: z.iso.datetime(),
    host: z.string(),
    versions: z.object({ claude: z.string().nullable(), iterm2: z.string().nullable() }),
    windows: z.array(savedWindowSchema),
    panes: z.record(z.string(), savedPaneSchema),
    marks: z.record(z.string(), sessionMarksSchema),
  })
  .superRefine((save, ctx) => {
    const placed = save.windows.flatMap((window) => window.tabs.flatMap((tab) => paneIds(tab.root)));
    const known = new Set(Object.keys(save.panes));
    const refuse = (message: string): void => ctx.addIssue({ code: "custom", message });
    if (new Set(placed).size !== placed.length) refuse("a pane is placed more than once");
    for (const id of placed) if (!known.has(id)) refuse(`the layout names an unknown pane ${id}`);
    for (const id of known) if (!placed.includes(id)) refuse(`pane ${id} is in no tab`);
    for (const id of Object.keys(save.marks)) if (!known.has(id)) refuse(`marks name an unknown pane ${id}`);
  });

export type SessionLayout = z.infer<typeof sessionLayoutSchema>;
export type SavedPane = z.infer<typeof savedPaneSchema>;
export type SavedSession = z.infer<typeof savedSessionSchema>;
export type SessionMarks = z.infer<typeof sessionMarksSchema>;

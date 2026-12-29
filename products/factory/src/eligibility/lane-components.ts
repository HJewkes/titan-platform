/*
 * Which parts of the system a lane's work lands through (operating model PROPOSAL 2.3, TP-5652), so a deploy stall or a
 * red main holds only the lanes that depend on the failing part. Data, checked in beside the code it describes: an entry
 * changes when a product's deploy path changes, and that change is reviewed in the same pull request.
 */

/**
 * `factory-deploy` is the factory build's own deploy, the one target the deploy pacer lands and serve's `/health` deploy
 * block reports. `main:<owner>/<repo>` is that repo's main CI, red while Shepherd holds the repo frozen.
 */
export type Component = "factory-deploy" | `main:${string}/${string}`;

interface LaneDependency {
  initiative: string;
  /** The lane's tag; null is the lane of the whole initiative. */
  tag: string | null;
  components: readonly Component[];
  /** Why the lane lands through exactly these components. */
  why: string;
}

/** Lanes that land through these; a lane not listed takes its initiative's entry below. */
const LANE_COMPONENTS: readonly LaneDependency[] = [
  {
    initiative: "titan-platform",
    tag: "console",
    components: ["main:hjewkes/titan-platform", "factory-deploy"],
    why: "apps/console merges to titan-platform main, and its owner actions are titan-factory routes that land only with a factory deploy",
  },
  {
    initiative: "titan-platform",
    tag: "factory",
    components: ["main:hjewkes/titan-platform", "factory-deploy"],
    why: "products/factory merges to titan-platform main and lands only when the pacer deploys the new factory build",
  },
  {
    initiative: "titan-platform",
    tag: "shepherd",
    components: ["main:hjewkes/titan-platform", "factory-deploy"],
    why: "Shepherd runs inside the factory build, so its work lands through titan-platform main and the factory deploy",
  },
  {
    initiative: "claude-channels",
    tag: "repo:agent-chat",
    components: ["main:hjewkes/agent-chat"],
    why: "the lane takes only tasks tagged for agent-chat, which merge to agent-chat main",
  },
];

/**
 * Every repo an initiative lands through, for its whole-initiative, catch-all and unlisted lanes: the `repos` rows of the seat
 * files. An initiative is listed only when all of its repos can be named in this public file, because a partial list reads a
 * missing repo's red main as healthy. One that is not listed, such as home-assistant or voltras-workspace, depends on everything.
 */
const INITIATIVE_COMPONENTS: ReadonlyMap<string, readonly Component[]> = new Map<string, readonly Component[]>([
  ["titan-platform", ["main:hjewkes/titan-platform", "factory-deploy"]],
  ["claude-channels", ["main:hjewkes/agent-chat", "main:hjewkes/active-work", "main:hjewkes/ci", "main:hjewkes/dotfiles"]],
  ["titan-design", ["main:hjewkes/titan-design"]],
  ["codewatch", ["main:hjewkes/codewatch"]],
]);

/** The components a lane depends on; undefined when neither it nor its initiative is listed, which means every component. */
export function laneComponents(lane: { initiative: string; tag?: string }, table: readonly LaneDependency[] = LANE_COMPONENTS): readonly Component[] | undefined {
  const entry = table.find((entry) => entry.initiative === lane.initiative && entry.tag === (lane.tag ?? null));
  return entry?.components ?? INITIATIVE_COMPONENTS.get(lane.initiative);
}

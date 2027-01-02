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
 * The repos an initiative lands through that may be named in this public file, for its whole-initiative, catch-all and
 * unlisted lanes: the `repos` rows of the seat files. `shepherd.repos` entries tagged with the initiative add the rest. An
 * initiative with neither depends on everything, so any stall holds it.
 */
const INITIATIVE_COMPONENTS: ReadonlyMap<string, readonly Component[]> = new Map<string, readonly Component[]>([
  ["titan-platform", ["main:hjewkes/titan-platform", "factory-deploy"]],
  ["claude-channels", ["main:hjewkes/agent-chat", "main:hjewkes/active-work", "main:hjewkes/ci", "main:hjewkes/dotfiles"]],
  ["titan-design", ["main:hjewkes/titan-design"]],
  ["codewatch", ["main:hjewkes/codewatch"]],
  ["voltras-workspace", ["main:hjewkes/voltras-mcp", "main:hjewkes/voltra-node-sdk", "main:hjewkes/workout-analytics", "main:hjewkes/titan-design"]],
]);

/** Every initiative the list above names, so its repos can be read before anything registers or tags one. */
export const MAPPED_INITIATIVES: readonly string[] = [...INITIATIVE_COMPONENTS.keys()];

/**
 * How many repos an initiative's list above leaves unnamed. Until `shepherd.repos` tags that many more, the list is partial
 * and does not count, because it would read a missing repo's red main as healthy.
 */
const UNNAMED_REPOS: ReadonlyMap<string, number> = new Map([["voltras-workspace", 2]]);

/** The factory config's `shepherd.repos`, as far as this reads it. */
type ConfiguredRepos = Readonly<Record<string, { initiative?: string | undefined }>>;

const isSlug = (repo: string): repo is `${string}/${string}` => repo.includes("/");

function initiativeComponents(initiative: string, repos: ConfiguredRepos): Component[] {
  const named = INITIATIVE_COMPONENTS.get(initiative) ?? [];
  const names = Object.entries(repos).flatMap(([repo, entry]) => (entry.initiative === initiative ? [repo.toLowerCase()] : []));
  // Config keys match in any case, so one repo can be tagged twice; only distinct repos may count towards the minimum.
  const added = new Set(names.filter(isSlug).map((repo): Component => `main:${repo}`).filter((component) => !named.includes(component)));
  return added.size < (UNNAMED_REPOS.get(initiative) ?? 0) ? [] : [...named, ...added];
}

/** The components a lane depends on; undefined when nothing lists it or its initiative, which means every component. */
export function laneComponents(
  lane: { initiative: string; tag?: string },
  table: readonly LaneDependency[] = LANE_COMPONENTS,
  repos: ConfiguredRepos = {},
): readonly Component[] | undefined {
  const entry = table.find((entry) => entry.initiative === lane.initiative && entry.tag === (lane.tag ?? null));
  if (entry) return entry.components;
  const components = initiativeComponents(lane.initiative, repos);
  return components.length > 0 ? components : undefined;
}

import type { Task } from "@titan-design/pm";
import { activeWorkRoot } from "@titan-design/app-paths";
import type { Verbs } from "../../cli-types.js";
import type { FactoryConfig } from "../../config.js";
import { activeWorkOrigin } from "../../shepherd/active-work-origin.js";
import type { LaneSignalRead } from "../back-pressure.js";
import type { DepState, SelectionPolicy } from "../intake.js";
import { citedPrs, liveStoppedPrs, type StoppedPrRead } from "../intake-signals.js";
import type { RankedPolicy } from "../rules.js";
import { liveStalledRuns, wakeFacts, type StalledRunRead, type WakeFacts } from "./rank-facts.js";
import { shadowAgentLanes, type AgentLanesRead } from "./agent-lanes.js";
import { readDepStates } from "./dep-states.js";
import type { RuleFile } from "./rule-file.js";

/** What the CLI must wire into a tick: each live reader's module can reach a launch path, so no fenced file may import it. */
export interface WiredPorts {
  /** The factory config, read per lane, so an invalid file fails that lane's read. */
  config: () => FactoryConfig;
  /** The lane's back-pressure signals, from the factory's own stores and serve's /health. */
  laneSignals: LaneSignalRead;
}

/** The tick's outside reads beyond active-work's rpc, each replaceable in a test. */
export interface TickPorts extends WiredPorts {
  /** active-work's data root: the plan store the plan-read fallback reads. */
  activeRoot: string;
  stoppedPrs: StoppedPrRead;
  /** The initiatives active-work does not withhold from agents (TP-5556); rebuilt from its files only for an older daemon (TP-5868). */
  agentLanes: AgentLanesRead;
  stalledRuns: StalledRunRead;
}

/** One wake's ports, with the rank facts every lane of the wake shares. */
export interface WakePorts extends TickPorts {
  facts: WakeFacts;
  /** Read afresh for each lane's own candidates, so none is judged on an older listing. */
  depStates: (tasks: readonly Task[]) => Promise<ReadonlyMap<string, DepState>>;
}

export function tickPorts(verbs: Verbs, given: WiredPorts & Partial<TickPorts>, rules: RuleFile): WakePorts {
  const activeRoot = given.activeRoot ?? activeWorkRoot({ env: verbs.io.env });
  const agentLanes = given.agentLanes ?? shadowAgentLanes(activeWorkOrigin(verbs.io.env), activeRoot, verbs.deps.fetch);
  const stalledRuns = given.stalledRuns ?? liveStalledRuns(verbs);
  const source = { origin: activeWorkOrigin(verbs.io.env), ...(verbs.deps.fetch && { fetch: verbs.deps.fetch }) };
  const ports: TickPorts = { config: given.config, laneSignals: given.laneSignals, activeRoot, stoppedPrs: given.stoppedPrs ?? liveStoppedPrs(verbs), agentLanes, stalledRuns };
  return { ...ports, facts: wakeFacts(rules, source, stalledRuns), depStates: (tasks) => readDepStates(source, activeRoot, tasks) };
}

type PolicyPorts = Pick<WakePorts, "stoppedPrs" | "facts" | "depStates">;

/** The rule file's policy for one lane read; an unread Shepherd leaves `stoppedPrs` unread, which refuses each task citing a PR, and an unread backlog or dep lookup throws. */
export function policyFor(rules: RuleFile, today: string, ports: PolicyPorts, initiative: string): (tasks: readonly Task[]) => Promise<RankedPolicy> {
  const { stoppedPrs, facts, depStates: readDeps } = ports;
  return async (tasks) => {
    let stopped: SelectionPolicy["stoppedPrs"];
    try {
      stopped = await stoppedPrs(citedPrs(tasks));
    } catch {
      stopped = "unread";
    }
    const [depStates, rankFacts] = await Promise.all([readDeps(tasks), facts.forInitiative(initiative)]);
    return { relax: rules.relax, intake: rules.intake, today, stoppedPrs: stopped, depStates, ...(rules.rank && { rank: rules.rank }), ...(rankFacts && { rankFacts }) };
  };
}

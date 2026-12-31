import { EXIT, defineCommand, type AnyCommand, type CliOption } from "@titan-design/registry";
import { LIST_PRICE_CAVEAT, type CostReportOptions, type ReportScope } from "@titan-design/session-analytics";
import type { Db } from "@titan-design/store-sqlite";
import { z, type ZodType } from "zod";
import type { MinerConfig } from "../config.js";
import type { MinerContext } from "../context.js";

/** A date or ISO timestamp; `run` normalizes it to UTC, since MCP cannot describe a transform. */
export const isoTime = z
  .string()
  .refine((value) => /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value)), "expected an ISO date or timestamp");

const insightFilters = z.object({
  session: z.array(z.string().min(1)).optional().describe("only these session ids"),
  agentPrefix: z.string().min(1).optional().describe("only sessions whose agent-chat name starts with this"),
  role: z.array(z.string().min(1)).optional().describe("only these report roles, as byRole names them"),
  since: isoTime.optional().describe("ISO timestamp or date, inclusive"),
  until: isoTime.optional().describe("ISO timestamp or date, exclusive"),
});

type InsightFilters = z.infer<typeof insightFilters>;

const FILTER_FLAGS: Record<keyof InsightFilters, CliOption> = {
  session: { long: "--session", description: "session id (repeatable)" },
  agentPrefix: { long: "--agent-prefix", description: "agent-chat name prefix" },
  role: { long: "--role", description: "report role (repeatable)" },
  since: { long: "--since", description: "ISO timestamp or date, inclusive" },
  until: { long: "--until", description: "ISO timestamp or date, exclusive" },
};

interface InsightAnswer<Data> {
  data: Data;
  /** The text rendering; a priced question's ends with the list-price caveat. */
  text: string;
}

/** One question: its own options, the analytics call, its output schema and its text. */
export interface InsightQuestion<Options extends object = object, Data = unknown> {
  /** The plan's question id, such as Q1. */
  id: string;
  /** The CLI subcommand under `insights`; the MCP tool is `miner__insights__<name>`. */
  name: string;
  description: string;
  options: { [K in keyof Options]-?: ZodType<Options[K]> };
  flags: { [K in keyof Options]-?: CliOption };
  schema: ZodType<Data>;
  /** Absent means the list-price caveat; null is for a question that prices nothing. */
  caveat?: string | null;
  /** Options that read the local filesystem; refused on every surface but the CLI. */
  cliOnly?: readonly (keyof Options & string)[];
  /** Reports and filters arrive normalized; `config` locates sources beyond the graph. */
  answer(db: Db, report: CostReportOptions, options: Options, config: MinerConfig): InsightAnswer<Data> | Promise<InsightAnswer<Data>>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyInsight = InsightQuestion<any, any>;

export function defineInsight<Options extends object, Data>(question: InsightQuestion<Options, Data>): InsightQuestion<Options, Data> {
  return question;
}

/** The JSON every question returns: the answer beside the filters it ran with, and the question's caveat if it has one. */
export function insightResultSchema<Data>(schema: ZodType<Data>, caveat: string | null = LIST_PRICE_CAVEAT) {
  return z.object({ question: z.string(), ...(caveat === null ? {} : { caveat: z.literal(caveat) }), filters: insightFilters, answer: schema });
}

export function insightCommand(question: AnyInsight): AnyCommand<MinerContext> {
  const args = insightFilters.extend(question.options).strict();
  const caveat = question.caveat === undefined ? LIST_PRICE_CAVEAT : question.caveat;
  return defineCommand({
    name: `insights.${question.name}`,
    description: `${question.id}: ${question.description}`,
    args,
    result: z.union([insightResultSchema(question.schema, caveat), z.string()]),
    cli: { options: { ...FILTER_FLAGS, ...(question.flags as Record<string, CliOption>) } },
    async run(parsed, ctx) {
      const { session, agentPrefix, role, since, until, ...options } = parsed;
      const filters: InsightFilters = { session, agentPrefix, role, since: utc(since), until: utc(until) };
      refuseCliOnly(question, options, ctx);
      const { data, text } = await question.answer(ctx.graph().db, reportOptions(filters), options, ctx.config);
      if (ctx.format === "human") return text;
      return { question: question.id, ...(caveat === null ? {} : { caveat }), filters, answer: data };
    },
  });
}

const HAS_ZONE = /(Z|[+-]\d{2}(:?\d{2})?)$/i;

/** Request times are stored as UTC ISO strings and compared as text, so an offset must be resolved first; no zone means UTC. */
export function utc(time: string | undefined): string | undefined {
  if (time === undefined) return undefined;
  const zoned = /[T ]\d{2}:/.test(time) && !HAS_ZONE.test(time) ? `${time}Z` : time;
  return new Date(zoned).toISOString();
}

/** The `YYYY-MM-DD` this machine's clock showed at an ISO time or epoch-millisecond instant; daily questions bucket by it. */
export function localDay(at: string | number): string {
  const date = new Date(at);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

/** Questions that read agent-chat's files, not the session graph, would silently match nothing under session filters. */
export function refuseSessionScope(question: string, scope: ReportScope | undefined, hint = "; narrow it with --seat"): void {
  const given = Object.entries(scope ?? {}).filter(([, value]) => value !== undefined).map(([key]) => key);
  if (given.length > 0) throw Object.assign(new Error(`${question} does not take ${given.join(", ")}${hint}`), { code: EXIT.DATAERR });
}

function refuseCliOnly(question: AnyInsight, options: Record<string, unknown>, ctx: MinerContext): void {
  const given = (question.cliOnly ?? []).filter((key: string) => options[key] !== undefined);
  if (given.length > 0 && ctx.surface !== "cli") throw Object.assign(new Error(`${given.join(", ")} is accepted only on the CLI`), { code: EXIT.DATAERR });
}

function reportOptions(filters: InsightFilters): CostReportOptions {
  return { since: filters.since, until: filters.until, scope: { sessionIds: filters.session, agentPrefix: filters.agentPrefix, roles: filters.role } };
}

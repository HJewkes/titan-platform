import type { ZodType } from "zod";

/** The context every command receives. Products extend it with their own fields. */
export interface BaseContext {
  warnings: string[];
  format: "human" | "json";
}

export interface CliOption {
  long: string;
  short?: string;
  description: string;
  required?: boolean;
  /** Placeholder label for a value-taking flag; booleans remain bare. */
  valueName?: string;
}

export interface CliMeta {
  positional?: string[];
  options?: Record<string, CliOption>;
  usage?: string;
}

export interface Command<Args = unknown, Result = unknown, Ctx extends BaseContext = BaseContext> {
  name: string;
  description: string;
  args: ZodType<Args>;
  result: ZodType<Result>;
  cli?: CliMeta;
  /**
   * `false` keeps the command off the MCP surface, for actions an agent must not be offered as a
   * tool. The CLI and HTTP routes still serve it, so it is not an authorization check.
   */
  mcp?: false;
  /**
   * A property, not a method: method parameters are bivariant, so a command whose `run` needs a
   * narrower context than `Ctx` would typecheck as a `Command<…, Ctx>` and run without its fields.
   */
  run: (args: Args, ctx: Ctx) => Promise<Result>;
}

/** `AnyCommand<never>` accepts a command of any context, for code that reads it but never calls `run`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyCommand<Ctx extends BaseContext = BaseContext> = Command<any, any, Ctx>;

export function defineCommand<Args, Result, Ctx extends BaseContext = BaseContext>(
  cmd: Command<Args, Result, Ctx>,
): Command<Args, Result, Ctx> {
  return cmd;
}

/**
 * The `CommandMap` a typed client is generic over, derived from commands keyed by their
 * names. Type-only: browser code imports the result with `import type`, so neither zod
 * nor this package reaches its bundle. Keys are not checked against `name`, which
 * `defineCommand` widens to `string`.
 */
export type CommandMapOf<T extends Record<string, AnyCommand<never>>> = {
  [K in keyof T & string]: T[K] extends Command<infer Args, infer Result, never> ? { args: Args; result: Result } : never;
};

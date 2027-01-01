export type { AnyCommand, BaseContext, CliMeta, CliOption, Command, CommandMapOf } from "./types.js";
export { defineCommand } from "./types.js";
export type { CommandRegistry } from "./registry.js";
export { createRegistry } from "./registry.js";
export type { ErrorDescription, JsonEnvelope } from "./envelope.js";
export { EXIT, describeError, errorEnvelope, successEnvelope } from "./envelope.js";
export type { SchemaKind } from "./zod-introspect.js";
export { arrayElementKind, fieldSchema, isOptionalField, schemaKind, unwrapSchema } from "./zod-introspect.js";
export {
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
export type { CommandGroup } from "./cli-options.js";
export type { InProcessCall, Invocation, InvokeOptions } from "./invoke.js";
export { inProcessCaller, invokeCommand } from "./invoke.js";
export type { McpToolDescriptor, ToolNaming, ToolSchemaOptions } from "./mcp.js";
export { commandNameToToolName, commandToTool, toolNameToCommandName } from "./mcp.js";
export type { TruncateOptions, TruncateResult } from "./truncation.js";
export { truncateOutput } from "./truncation.js";

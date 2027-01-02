/**
 * Which Drain partition a Claude Code tool result belongs to.
 *
 * `@titan-design/cluster` partitions by an opaque key and has no opinion about
 * what a partition means; this is active-work's mapping from a `tool_use` name
 * to one. Route before Drain sees a line, so a `tsc` failure and a `vitest`
 * failure never end up in the same cluster just because their token shapes
 * happen to overlap.
 */

import { DEFAULT_ANCHOR_CONFIGS, type AnchorConfigs } from '@titan-design/cluster';

type ToolType = 'Bash' | 'Read' | 'Edit' | 'generic';

const KNOWN_TOOL_TYPES: Record<string, ToolType> = {
  Bash: 'Bash',
  Read: 'Read',
  Edit: 'Edit',
  MultiEdit: 'Edit',
};

/** Map a Claude Code tool_use name to its Drain-tree partition. */
export function toolTypeFor(toolName: string): ToolType {
  return KNOWN_TOOL_TYPES[toolName] ?? 'generic';
}

/** A rule id counts only after a line:col or severity and eslint's two-space column gap. */
const ESLINT_FINDING_RULE = /^\s*(?:\d+:\d+|error|warning)\s.*\s{2}@?[\w-]+(?:\/[\w-]+)+\s*$/;

const DEFAULTS: Readonly<Record<string, AnchorConfigs[string] | undefined>> = DEFAULT_ANCHOR_CONFIGS;
const TEST_ANCHORS = DEFAULTS.test;
if (TEST_ANCHORS === undefined) throw new Error('@titan-design/cluster has no `test` anchor config');

// The package's rule-id rule takes any bare `word/word` line, which in Bash is usually a branch or a path.
const BASH_RULES = TEST_ANCHORS.rules.map((rule) =>
  rule.test('word/word') ? ESLINT_FINDING_RULE : rule,
);

/** `tsc`, `vitest` and eslint run through Bash, so that partition takes the test-runner anchor rules. */
export const ANCHOR_CONFIGS: AnchorConfigs = Object.freeze({
  ...DEFAULT_ANCHOR_CONFIGS,
  Bash: Object.freeze({ ...TEST_ANCHORS, rules: BASH_RULES }),
});

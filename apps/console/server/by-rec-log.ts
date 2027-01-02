/**
 * The console's by-rec files (TP-7334), both in its state dir and both only read here: the owner's policy file and the log
 * of by-rec rows, one `titan/auto-by-rec@1` JSON line each. Neither has to exist. A file that is there and cannot be used
 * gives a gap line, so the log shows the rest and says what is missing.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { byRecPolicySchema, byRecRowSchema, type ByRecPolicy, type ByRecRow } from "@titan-design/owner-queue";
import { exists, parseStateJson, readStateFile } from "./state-file.js";

const POLICY_FILE = "auto-by-rec-policy.json";
const ROWS_FILE = "auto-by-rec.jsonl";

interface PolicyRead {
  policy: ByRecPolicy;
  /** When the policy file was last written; null when there is none. */
  changedAt: string | null;
  gaps: string[];
}

const DEFAULT_POLICY = byRecPolicySchema.parse({ schema: "titan/auto-by-rec-policy@1" });

/** With no file the schema's defaults hold. A file that does not parse reads as off, since its owner meant something by it. */
export async function readByRecPolicy(stateDir: string): Promise<PolicyRead> {
  const target = path.join(stateDir, POLICY_FILE);
  const file = await readStateFile(target);
  const changedAt = file?.modifiedAt.toISOString() ?? null;
  const policy = parseStateJson(file, byRecPolicySchema);
  if (policy !== undefined) return { policy, changedAt, gaps: [] };
  if (file === undefined && !(await exists(target))) return { policy: DEFAULT_POLICY, changedAt, gaps: [] };
  return { policy: { ...DEFAULT_POLICY, mode: "off" }, changedAt, gaps: [`${POLICY_FILE} is not a readable titan/auto-by-rec-policy@1 file, so by-rec reads as off`] };
}

interface RowsRead {
  rows: ByRecRow[];
  fileExists: boolean;
  gaps: string[];
}

function parsedRow(line: string): ByRecRow | undefined {
  try {
    return byRecRowSchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}

/** Every row that parses; the rest are counted in a gap. */
export async function readByRecRows(stateDir: string): Promise<RowsRead> {
  let text: string;
  try {
    text = await readFile(path.join(stateDir, ROWS_FILE), "utf8");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "unknown error";
    if (code === "ENOENT") return { rows: [], fileExists: false, gaps: [] };
    return { rows: [], fileExists: true, gaps: [`${ROWS_FILE} could not be read (${code})`] };
  }
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const rows = lines.flatMap((line) => parsedRow(line) ?? []);
  const bad = lines.length - rows.length;
  return { rows, fileExists: true, gaps: bad === 0 ? [] : [`${ROWS_FILE}: ${bad} row(s) skipped, not titan/auto-by-rec@1`] };
}

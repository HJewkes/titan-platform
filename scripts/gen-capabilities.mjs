#!/usr/bin/env node
/**
 * Emits the capability catalog, the first stop before building anything here: every package,
 * product and app with its purpose, key exports and a hand-written "use this when" line.
 *
 * Package discovery is shared with gen-docs-reference.mjs. The "use this when" line lives in
 * each unit's CAPABILITY.md; runtime paths and known gaps live in scripts/capabilities-data.json.
 * It also writes each public package's API snapshots (api-snapshots.mjs), which need a built dist/.
 * `--check` regenerates in memory and exits 1 when a committed copy is stale. `--catalog-only`
 * skips the snapshots, for version-packages, which runs in release.yml without a build.
 * `--site` writes only the uncommitted site copy, site/guides/capabilities.md, for docs:build.
 *
 * Every output line comes from one input line, with no derived counts, so sources that merge
 * cleanly give catalogs that merge cleanly.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MissingDistError, orphanSnapshots, snapshotOutputs } from "./api-snapshots.mjs";
import { TIER_LABELS, collect } from "./gen-docs-reference.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const SITE_URL = "https://hjewkes.github.io/titan-platform";
const KEY_EXPORT_CAP = 12;
const EXPORT_FROM = /export\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
const EXPORT_STAR = /export\s+\*\s+from\s*["']([^"']+)["']/g;
const EXPORT_DECL = /^(\/\*\*(?:(?!\*\/)[\s\S])*?\*\/\s*)?export\s+(?:declare\s+)?(async\s+function|function|const|let|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
const TYPE_DECLS = new Set(["interface", "type"]);

const flag = (deprecated) => (deprecated ? { deprecated: true } : {});

function namedReExports(source, resolveModule) {
  return [...source.matchAll(EXPORT_FROM)].flatMap(([, typeOnly, list, from]) => {
    // The @deprecated comment sits on the declaration, so it is read from the module named here.
    const deprecated = new Set(resolveModule(from).filter((e) => e.deprecated).map((e) => e.name));
    return list.split(",").map((s) => s.trim()).filter(Boolean).map((raw) => {
      const isType = Boolean(typeOnly) || raw.startsWith("type ");
      const names = raw.replace(/^type\s+/, "").split(/\s+as\s+/);
      return { name: names.at(-1), type: isType, from, ...flag(deprecated.has(names[0])) };
    });
  });
}

/** Every name a module exports, with the module it re-exports from; `resolveModule` reads a re-exported one. */
export function parseExports(source, resolveModule = () => []) {
  const out = namedReExports(source, resolveModule);
  for (const [, from] of source.matchAll(EXPORT_STAR)) {
    out.push(...resolveModule(from).map((e) => ({ ...e, from })));
  }
  for (const [, doc, kind, name] of source.matchAll(EXPORT_DECL)) {
    out.push({ name, type: TYPE_DECLS.has(kind), from: "./index.js", ...flag(doc?.includes("@deprecated")) });
  }
  return out;
}

function readExports(file, cache = new Map()) {
  if (cache.has(file)) return cache.get(file);
  // Filled in before parsing so that an import cycle ends here.
  cache.set(file, []);
  if (!existsSync(file)) return [];
  const resolveModule = (spec) => readExports(join(dirname(file), spec.replace(/\.js$/, ".ts")), cache);
  cache.set(file, parseExports(readFileSync(file, "utf8"), resolveModule));
  return cache.get(file);
}

/** Current before deprecated, runtime values before types, callables before SCREAMING_CASE constants; source order breaks ties. */
function rank(entry) {
  if (entry.deprecated) return 3;
  if (entry.type) return 2;
  return /^[A-Z][A-Z0-9_]+$/.test(entry.name) ? 1 : 0;
}

function concern(from) {
  return from.replace(/^\.\//, "").replace(/\.js$/, "").replace(/\/index$/, "");
}

/** The top exports grouped by the module they come from, plus how many were left out. */
export function keyExports(entries, cap = KEY_EXPORT_CAP) {
  const unique = [...new Map(entries.map((e) => [e.name, e])).values()];
  const picked = new Set(
    unique
      .map((e, i) => ({ e, i }))
      .sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i)
      .slice(0, cap)
      .map(({ e }) => e),
  );
  const groups = new Map();
  for (const entry of unique.filter((e) => picked.has(e))) {
    const key = concern(entry.from);
    groups.set(key, [...(groups.get(key) ?? []), entry.name]);
  }
  return { groups: [...groups].map(([name, names]) => ({ concern: name, names })), more: unique.length - picked.size };
}

/**
 * The body of a CAPABILITY.md, one output line per source line, so two edits to different
 * lines merge in the catalog exactly as they merge in the source. Headings, comments, leading
 * and trailing blanks and doubled blanks are dropped.
 */
export function parseUseWhen(markdown) {
  const lines = [];
  for (const raw of markdown.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#") || (!line && !lines.at(-1))) continue;
    lines.push(line);
  }
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

// A terminator inside a code span, as in `fake({ ... })`, does not end the sentence.
const FIRST_SENTENCE = /^(?:`[^`]*`|[^`.!?]|[.!?](?!\s|$))*?[.!?](?=\s|$)/;

/** Only the opening sentence goes in the quick index, so edits to later prose leave its row alone. */
export function firstSentence(lines) {
  const first = lines[0] ?? "";
  return first.match(FIRST_SENTENCE)?.[0] ?? first;
}

function useWhenFor(base, entry, data) {
  if (!entry.group) return parseUseWhen(data.external[entry.dir] ?? "");
  const file = join(base, entry.group, entry.dir, "CAPABILITY.md");
  if (!existsSync(file)) throw new Error(`${entry.group}/${entry.dir} has no CAPABILITY.md. Say when a reader should reach for it.`);
  return parseUseWhen(readFileSync(file, "utf8"));
}

function enrich(base, entry, data) {
  const index = entry.group ? join(base, entry.group, entry.dir, "src", "index.ts") : "";
  return { ...entry, useWhen: useWhenFor(base, entry, data), exports: keyExports(readExports(index)) };
}

const siteLinks = { reference: (dir) => `/reference/${dir}`, guide: (name) => `/guides/${name}` };
const repoLinks = { reference: (dir) => `${SITE_URL}/reference/${dir}`, guide: (name) => `${SITE_URL}/guides/${name}` };

function shortName(entry) {
  return entry.name.replace("@titan-design/", "");
}

function anchor(entry) {
  return `cap-${entry.dir}`;
}

function byTier(entries) {
  const order = Object.keys(TIER_LABELS);
  return entries.map((e, i) => ({ e, i })).sort((a, b) => order.indexOf(String(a.e.tier)) - order.indexOf(String(b.e.tier)) || a.i - b.i).map(({ e }) => e);
}

// GFM splits a cell on every unescaped pipe, even inside backticks.
export function tableRow(cells) {
  return `| ${cells.map((c) => String(c).replaceAll("|", "\\|")).join(" | ")} |`;
}

function quickIndex(entries) {
  const lines = ["## Quick index", "", "| Unit | Tier | Use this when |", "| --- | --- | --- |"];
  for (const e of byTier(entries)) lines.push(tableRow([`[\`${shortName(e)}\`](#${anchor(e)})`, e.tier, firstSentence(e.useWhen)]));
  return [...lines, ""];
}

function distribution(entry) {
  if (!entry.group) return `\`${entry.name}\`, published from the titan-design repository`;
  if (entry.private) return `private, \`${entry.group}/${entry.dir}\``;
  return `\`${entry.name}@${entry.version}\``;
}

function exportLines(entry, links) {
  const { groups, more } = entry.exports;
  if (groups.length === 0) return ["No library entry point."];
  const lines = groups.map((g) => `- \`${g.concern}\`: ${g.names.map((n) => `\`${n}\``).join(", ")}`);
  // No count: a count changes with every added export, so two such pull requests always conflict here.
  if (more > 0) {
    lines.push(entry.private ? `- More in \`${entry.group}/${entry.dir}/src/index.ts\`` : `- More in the [reference page](${links.reference(entry.dir)})`);
  }
  return lines;
}

function unitSection(entry, links) {
  const title = entry.private || !entry.group ? `\`${shortName(entry)}\`` : `[\`${shortName(entry)}\`](${links.reference(entry.dir)})`;
  return [
    `<a id="${anchor(entry)}"></a>`,
    "",
    `### ${title}`,
    "",
    `Tier ${entry.tier}, ${distribution(entry)}. ${entry.description}`,
    "",
    "**Use this when:**",
    "",
    ...entry.useWhen,
    "",
    ...(entry.group ? ["Key exports:", "", ...exportLines(entry, links), ""] : []),
  ];
}

function tierSections(entries, links) {
  const lines = [];
  for (const [tier, label] of Object.entries(TIER_LABELS)) {
    const rows = entries.filter((e) => String(e.tier) === tier);
    if (rows.length === 0) continue;
    lines.push(`## ${label.title}`, "", label.blurb, "");
    for (const row of rows) lines.push(...unitSection(row, links));
  }
  return lines;
}

function runtimeSection(data) {
  const lines = [
    "## Proven runtime paths",
    "",
    "Each path below runs a model or an external tool. Check the credential before you design",
    "around a path, and run its smoke check in the environment the job will really use.",
    "",
    "| Path | Package | Credential it needs | Smoke check |",
    "| --- | --- | --- | --- |",
  ];
  for (const p of data.runtimePaths) lines.push(tableRow([p.path, `\`${p.package}\``, p.credential, p.smoke]));
  return [...lines, ""];
}

function gapsSection(data) {
  const lines = [
    "## Known gaps",
    "",
    "Capabilities people have asked for that no unit provides yet. If your plan needs one, build it",
    "under its task instead of inside a product. Edit the list in `scripts/capabilities-data.json`.",
    "",
    "| Task | Area | Gap |",
    "| --- | --- | --- |",
  ];
  for (const g of data.knownGaps) lines.push(tableRow([g.id, `\`${g.package}\``, g.title]));
  return [...lines, ""];
}

function header(links) {
  return [
    "<!-- Generated by scripts/gen-capabilities.mjs from package.json, src/index.ts, CAPABILITY.md and scripts/capabilities-data.json. Run `pnpm capabilities`; do not edit. -->",
    "# Capability catalog",
    "",
    "Read this before you build. Every unit in titan-platform is listed with what it is for, when",
    "to reach for it, and its main exports. If a unit already does what you need, use it. If one",
    "almost fits, file a task naming the missing export (see",
    `[where code goes](${links.guide("where-code-goes")})). Then check the runtime paths: the credential a`,
    "path needs decides whether it works where your job runs.",
    "",
    "Before adding code:",
    "",
    "1. Read this catalog and the reference page of every unit that looks close.",
    "2. Name the existing unit you reuse, or the gap you fill and its task.",
    "3. Verify runtime and auth assumptions with the path's smoke check before you build on them.",
    "",
  ];
}

export function render(entries, data, links) {
  return [...header(links), ...quickIndex(entries), ...runtimeSection(data), ...gapsSection(data), ...tierSections(entries, links)].join("\n");
}

/** The catalog text for the checkout at `base`. */
export function catalogText(base = root, links = repoLinks) {
  const data = JSON.parse(readFileSync(join(base, "scripts", "capabilities-data.json"), "utf8"));
  return render(collect(base).map((e) => enrich(base, e, data)), data, links);
}

function outputs() {
  return [{ path: join(root, "CAPABILITIES.md"), text: catalogText() }];
}

// The site copy is a build artifact, written by docs:build; committing it doubled every catalog conflict.
function siteOutputs() {
  return [{ path: join(root, "site", "guides", "capabilities.md"), text: catalogText(root, siteLinks) }];
}

function plannedOrphans(argv, repoRoot, files) {
  if (argv.includes("--site") || argv.includes("--catalog-only")) return [];
  return orphanSnapshots(repoRoot, files);
}

function plannedFiles(argv, repoRoot, catalog, site) {
  if (argv.includes("--site")) return site();
  return argv.includes("--catalog-only") ? catalog() : [...catalog(), ...snapshotOutputs(repoRoot)];
}

/** Writes or checks the catalog and snapshots under `repoRoot` (`--site`: the site copy alone); returns the exit code. */
export function run(argv, { repoRoot = root, catalog = outputs, site = siteOutputs, log = console.log, error = console.error } = {}) {
  let files;
  try {
    files = plannedFiles(argv, repoRoot, catalog, site);
  } catch (err) {
    if (!(err instanceof MissingDistError)) throw err;
    error(err.message);
    return 2;
  }
  const orphans = plannedOrphans(argv, repoRoot, files);
  if (argv.includes("--check")) {
    const stale = files.filter((f) => !existsSync(f.path) || readFileSync(f.path, "utf8") !== f.text).map((f) => f.path);
    for (const path of [...stale, ...orphans]) error(`stale: ${path.slice(repoRoot.length + 1)}. Run pnpm capabilities and commit the result.`);
    return stale.length + orphans.length > 0 ? 1 : 0;
  }
  for (const path of orphans) rmSync(path);
  for (const f of files) {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.text);
  }
  log(`capabilities: ${files.length} files`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = run(process.argv.slice(2));

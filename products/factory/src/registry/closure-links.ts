import { posix } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

/** One importer's dependency that starts or stops resolving to a workspace directory, or resolves to another one. */
export interface ChangedLink {
  importer: string;
  dependency: string;
  before: string;
  after: string;
}

type Resolved = ReadonlyMap<string, ReadonlyMap<string, string>>;

const DependencySchema = z.record(z.string(), z.looseObject({ version: z.string() }));
const ImporterSchema = z.looseObject({ dependencies: DependencySchema.optional(), devDependencies: DependencySchema.optional(), optionalDependencies: DependencySchema.optional() });
const LockfileSchema = z.looseObject({ importers: z.record(z.string(), ImporterSchema) });
const LOCAL = /^(?:link|file):/;

/** A local version is written relative to its importer, so it is read as the repo directory it names. */
const targetOf = (importer: string, version: string): string => (LOCAL.test(version) ? `link:${posix.join(importer, version.replace(LOCAL, ""))}` : version);

function readImporters(lockfile: string | undefined): Resolved {
  if (lockfile === undefined) return new Map();
  const { importers } = LockfileSchema.parse(parse(lockfile));
  return new Map(
    Object.entries(importers).map(([importer, groups]) => {
      const dependencies = { ...groups.devDependencies, ...groups.optionalDependencies, ...groups.dependencies };
      return [importer, new Map(Object.entries(dependencies).map(([name, { version }]) => [name, targetOf(importer, version)]))];
    }),
  );
}

/** What an import of `dependency` from `importer` finds, walking up to the root's node_modules as Node does. */
function resolve(importers: Resolved, importer: string, dependency: string): string | undefined {
  for (let dir = importer; dir !== "."; dir = posix.dirname(dir)) {
    const own = importers.get(dir)?.get(dependency);
    if (own !== undefined) return own;
  }
  return importers.get(".")?.get(dependency);
}

/**
 * The workspace links two pnpm lockfiles resolve differently. The lockfile is what an install obeys, so this sees a manifest edit
 * and a root override alike. An import whose dependency resolves on one side only is new or gone, so its own file changed.
 */
export function changedLinks(baseLockfile: string | undefined, headLockfile: string | undefined): ChangedLink[] {
  const [base, head] = [readImporters(baseLockfile), readImporters(headLockfile)];
  const changed: ChangedLink[] = [];
  for (const importer of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const dependencies = new Set([...(base.get(importer)?.keys() ?? []), ...(head.get(importer)?.keys() ?? [])]);
    for (const dependency of [...dependencies].sort()) {
      const [before, after] = [resolve(base, importer, dependency), resolve(head, importer, dependency)];
      if (before === undefined || after === undefined || before === after) continue;
      if (LOCAL.test(before) || LOCAL.test(after)) changed.push({ importer, dependency, before, after });
    }
  }
  return changed;
}

import {
  Project,
  ScriptTarget,
  ModuleKind,
  ModuleResolutionKind,
  type ExportDeclaration,
  type ImportDeclaration,
  type Node,
  type SourceFile,
} from "ts-morph";
import type { Extractor, ParsedFile } from "@titan-design/code-parser";
import type { GraphEdge, GraphFragment, GraphNode } from "../types.js";
import { workingTreeSource, type IndexSource } from "../index-source.js";
import { buildFileModuleNodes } from "./file-nodes.js";
import { externalId, fileId, symbolId } from "./ids.js";
import {
  addWeightedEdge,
  bindingWeight,
  buildLocalUsageCounts,
  importWeight,
  namedImportBindings,
  namespaceMemberUsage,
  reExportWeight,
  WHOLE_NAMESPACE,
} from "./reference-weight.js";
import { buildSymbolNodes } from "./symbol-nodes.js";
import { recordDynamicImportEdges, recordDynamicSymbolRefEdges } from "./dynamic-imports.js";
import { recordMockEdges } from "./mock-edges.js";
import { recordRequireEdges } from "./require-edges.js";
import { resolveReExportOrigin } from "./reexport-resolve.js";
import {
  inRepoFileId,
  isRelativeSpecifier,
  repoTypeRoots,
  resolveRelativeAbs,
} from "./module-resolution.js";
import { collectTsCallEdges } from "./ts-calls.js";
import { createSourceMapper } from "../output-mapping.js";

/** Mutable accumulator threaded through one file's edge collection. */
interface EdgeCollector {
  srcAbs: string;
  srcFileId: string;
  usage: Map<string, number>;
  agg: Map<string, GraphEdge>;
  externalNodes: GraphNode[];
  seenExternals: Set<string>;
}

export interface TsMorphGraphExtractorOptions {
  repoRoot: string;
  tsConfigPath?: string;
  project?: Project;
  source?: IndexSource;
}

const RETIRE_BATCH = 100;

export class TsMorphGraphExtractor implements Extractor<GraphFragment> {
  readonly name = "ts-morph-graph";
  private readonly repoRoot: string;
  private readonly tsConfigPath?: string;
  private project?: Project;
  private readonly ownsProject: boolean;
  private readonly source: IndexSource;
  private readonly retired: SourceFile[] = [];
  private readonly toSource: (abs: string) => string;

  constructor(options: TsMorphGraphExtractorOptions) {
    this.repoRoot = options.repoRoot;
    this.tsConfigPath = options.tsConfigPath;
    this.project = options.project;
    this.ownsProject = options.project === undefined;
    this.source = options.source ?? workingTreeSource();
    this.toSource = createSourceMapper(this.repoRoot, this.source);
  }

  extract(file: ParsedFile): GraphFragment[] {
    if (!isTypeScriptFile(file)) return [];

    const project = this.ensureProject();
    const sourceFile = this.loadSourceFile(project, file);
    try {
      return this.extractFrom(sourceFile, file);
    } finally {
      if (this.ownsProject) this.retire(project, sourceFile);
    }
  }

  private retire(project: Project, sourceFile: SourceFile): void {
    this.retired.push(sourceFile);
    if (this.retired.length < RETIRE_BATCH) return;
    for (const sf of this.retired.splice(0)) project.removeSourceFile(sf);
  }

  private extractFrom(sourceFile: SourceFile, file: ParsedFile): GraphFragment[] {
    const nodes = this.buildFileAndModuleNodes(sourceFile);
    const symbolNodes = buildSymbolNodes(this.repoRoot, sourceFile, file);
    const { edges, externalNodes } = this.collectEdges(sourceFile);
    const calls = collectTsCallEdges(sourceFile, {
      repoRoot: this.repoRoot,
      srcFileId: fileId(this.repoRoot, sourceFile.getFilePath()),
      localSymbols: new Set(symbolNodes.map((n) => n.name)),
      toSource: this.toSource,
    });
    return [{ nodes: [...nodes, ...symbolNodes, ...externalNodes], edges: [...edges, ...calls] }];
  }

  private ensureProject(): Project {
    if (this.project) return this.project;
    const fileSystem = this.source.fileSystem;
    this.project = this.tsConfigPath
      ? new Project({ tsConfigFilePath: this.tsConfigPath, fileSystem })
      : new Project({
          fileSystem,
          compilerOptions: {
            allowJs: true,
            target: ScriptTarget.ESNext,
            module: ModuleKind.ESNext,
            moduleResolution: ModuleResolutionKind.NodeNext,
            typeRoots: repoTypeRoots(this.repoRoot),
          },
        });
    return this.project;
  }

  private loadSourceFile(project: Project, file: ParsedFile): SourceFile {
    const existing = project.getSourceFile(file.filePath);
    if (existing) {
      if (existing.getFullText() !== file.content) {
        existing.replaceWithText(file.content);
      }
      return existing;
    }
    return project.createSourceFile(file.filePath, file.content, {
      overwrite: true,
    });
  }

  private buildFileAndModuleNodes(sourceFile: SourceFile): GraphNode[] {
    return buildFileModuleNodes(this.repoRoot, sourceFile.getFilePath());
  }

  private collectEdges(sourceFile: SourceFile): {
    edges: GraphEdge[];
    externalNodes: GraphNode[];
  } {
    const c: EdgeCollector = {
      srcAbs: sourceFile.getFilePath(),
      srcFileId: fileId(this.repoRoot, sourceFile.getFilePath()),
      usage: buildLocalUsageCounts(sourceFile),
      agg: new Map(),
      externalNodes: [],
      seenExternals: new Set(),
    };
    for (const decl of sourceFile.getImportDeclarations()) {
      this.recordImportEdge(c, decl);
    }
    for (const decl of sourceFile.getExportDeclarations()) {
      this.recordReExportEdge(c, decl);
    }
    const resolve = (specifier: string) => this.resolveRelativeInternal(c.srcAbs, specifier);
    recordDynamicImportEdges(sourceFile, c.srcFileId, c.agg, resolve);
    recordRequireEdges(sourceFile, c.srcFileId, c.agg, resolve);
    // C-68: destructured dynamic imports (`const { x } = await import(...)`) also
    // credit the target symbol; resolution is delegated so this stays out of the
    // (churn-hot, LOC-bound) extractor body.
    recordDynamicSymbolRefEdges(sourceFile, c.srcFileId, c.agg, resolve);
    recordMockEdges(sourceFile, c.srcFileId, c.agg, resolve);
    return { edges: [...c.agg.values()], externalNodes: c.externalNodes };
  }

  private recordImportEdge(c: EdgeCollector, decl: ImportDeclaration): void {
    const specifier = decl.getModuleSpecifierValue();
    const dstId = this.resolveTarget(c, specifier, decl);
    if (dstId) {
      addWeightedEdge(c.agg, c.srcFileId, dstId, "imports", specifier, importWeight(decl, c.usage), decl.isTypeOnly());
    }
    this.recordSymbolReferences(c, decl);
  }

  /**
   * Split an import into per-export `references` edges targeting `symbol` nodes,
   * so per-symbol utilization (which exports are hot) falls out of the same
   * inbound-weight sum that powers file utilization (C-53). Extracted *forward*
   * from the importing file — source-local, exactly like the file-level import
   * weight — which sidesteps the reuse-breaking reverse `findReferences` query:
   * an unchanged file's outbound reference edges are carried forward verbatim.
   */
  private recordSymbolReferences(c: EdgeCollector, decl: ImportDeclaration): void {
    const specifier = decl.getModuleSpecifierValue();
    for (const binding of namedImportBindings(decl)) {
      const dstId = this.resolveSymbolTarget(c, decl, binding.importedName);
      if (!dstId) continue;
      addWeightedEdge(
        c.agg,
        c.srcFileId,
        dstId,
        "references",
        specifier,
        bindingWeight(binding, c.usage),
      );
    }
    const ns = decl.getNamespaceImport();
    if (ns) this.recordNamespaceReferences(c, decl, ns.getText());
  }

  /**
   * Credit the exports a namespace import actually touches (TP-2474 c). A
   * whole-object use credits every export of the target, which is only
   * enumerable when ts-morph linked the target; otherwise only the named
   * members are credited, through the on-disk re-export walk. The export map is
   * read once per import, and never for an out-of-repo target.
   */
  private recordNamespaceReferences(c: EdgeCollector, decl: ImportDeclaration, localName: string): void {
    const targetSf = decl.getModuleSpecifierSourceFile();
    if (targetSf && !this.resolveInternal(targetSf)) return;
    const exported = targetSf?.getExportedDeclarations();
    const usage = namespaceMemberUsage(decl.getSourceFile(), localName);
    const names = new Set(usage.keys());
    if (names.delete(WHOLE_NAMESPACE)) {
      for (const name of exported?.keys() ?? []) names.add(name);
    }
    const specifier = decl.getModuleSpecifierValue();
    for (const name of names) {
      const dstId = targetSf
        ? this.originSymbolId(targetSf, exported!.get(name), name)
        : this.resolveReExportedSymbol(c, specifier, name);
      if (!dstId) continue;
      addWeightedEdge(c.agg, c.srcFileId, dstId, "references", specifier, Math.max(usage.get(name) ?? 0, 1));
    }
  }

  /**
   * Resolve an imported name to the id of the `symbol` node for the export that
   * actually *declares* it — following re-exports through barrels via ts-morph's
   * own `getExportedDeclarations`, so `import { x } from "./barrel"` credits the
   * origin file's `x`, not the barrel. When ts-morph can't resolve the specifier
   * (e.g. an extensionless relative import), falls back to a filesystem-based
   * re-export walk that still sees through barrel hops (C-70). Returns null for
   * external / unresolved targets.
   * A name that resolves to no local declaration (an aliased re-export the
   * origin doesn't export under this name) yields a dangling edge, pruned after
   * assembly (`pruneDanglingReferences`).
   */
  private resolveSymbolTarget(
    c: EdgeCollector,
    decl: ImportDeclaration,
    importedName: string,
  ): string | null {
    const targetSf = decl.getModuleSpecifierSourceFile();
    if (targetSf) {
      return this.originSymbolId(targetSf, targetSf.getExportedDeclarations().get(importedName), importedName);
    }
    // ts-morph couldn't link the specifier (extensionless / out-of-project);
    // trace the target's re-export hops on disk so an import through an
    // extensionless barrel still credits the origin symbol (C-70).
    return this.resolveReExportedSymbol(c, decl.getModuleSpecifierValue(), importedName);
  }

  private originSymbolId(targetSf: SourceFile, decls: Node[] | undefined, name: string): string | null {
    const originSf = decls && decls.length > 0 ? decls[0]!.getSourceFile() : targetSf;
    const originId = this.inRepoFileId(this.toSource(originSf.getFilePath()));
    return originId ? symbolId(originId, name) : null;
  }

  private resolveReExportedSymbol(c: EdgeCollector, specifier: string, name: string): string | null {
    return resolveReExportOrigin(
      { project: this.ensureProject(), repoRoot: this.repoRoot },
      c.srcAbs,
      specifier,
      name,
    );
  }

  private recordReExportEdge(c: EdgeCollector, decl: ExportDeclaration): void {
    if (!decl.hasModuleSpecifier()) return;
    const specifier = decl.getModuleSpecifierValue();
    if (!specifier) return;
    const dstId = this.resolveTarget(c, specifier, decl);
    if (dstId) {
      addWeightedEdge(c.agg, c.srcFileId, dstId, "re-exports", specifier, reExportWeight(decl), decl.isTypeOnly());
    }
  }

  /**
   * Resolve an import/export specifier to a graph node id (an in-repo file id or
   * an `external` node, creating the external node on first sight), or `null`
   * when it should not produce an edge.
   */
  private resolveTarget(
    c: EdgeCollector,
    specifier: string,
    decl: ImportDeclaration | ExportDeclaration,
  ): string | null {
    const internal =
      this.resolveInternal(decl.getModuleSpecifierSourceFile()) ??
      this.resolveRelativeInternal(c.srcAbs, specifier);
    if (internal) return internal;
    if (isRelativeSpecifier(specifier)) {
      // A relative import ts-morph could not resolve and that does not point at
      // a file on disk (e.g. an alias, or a genuinely missing target). Dropping
      // it is correct: bucketing it as an npm external produced `npm:..` junk
      // nodes and masked real internal edges for any out-of-project TS (C-44).
      return null;
    }
    const extId = externalId(specifier);
    if (!c.seenExternals.has(extId)) {
      c.seenExternals.add(extId);
      c.externalNodes.push({ id: extId, kind: "external", name: specifier });
    }
    return extId;
  }

  private resolveInternal(target: SourceFile | undefined): string | null {
    if (!target) return null;
    return this.inRepoFileId(this.toSource(target.getFilePath()));
  }

  /**
   * Resolve a relative specifier ts-morph failed to link by walking the
   * filesystem from the importing file. ts-morph's NodeNext resolution only
   * links relative imports that carry an explicit `.js` extension, so
   * extensionless bundler-style imports (`../types`, common in code outside the
   * tsconfig project such as `dashboard/`) resolve to nothing and would
   * otherwise fall through to the `npm:` external bucket (C-44). Resolves
   * through the ts-morph filesystem host so it honours in-memory test fixtures.
   */
  private resolveRelativeInternal(
    srcAbs: string,
    specifier: string,
  ): string | null {
    const abs = resolveRelativeAbs(
      this.ensureProject().getFileSystem(),
      srcAbs,
      specifier,
    );
    return abs ? inRepoFileId(this.repoRoot, abs) : null;
  }

  private inRepoFileId(abs: string): string | null {
    return inRepoFileId(this.repoRoot, abs);
  }
}

function isTypeScriptFile(file: ParsedFile): boolean {
  return file.language === "typescript" || file.language === "tsx";
}

import { join, relative, sep } from "node:path";
import ts from "typescript";
import { COMPILER_OPTIONS, sourceProgram } from "./gate-resolve-closure.test-helpers.js";

/** Where each writer is declared, relative to `products/factory/src`: the calls that lift, swap or place a hold, or record a waiver. */
const WRITERS: Record<string, readonly string[]> = {
  "shepherd/store.ts": ["release", "releaseIfHeld", "releaseClass", "releaseOwnerHold", "reclassIfHeld", "holdIfUnchanged", "holdUnlessAdversary"],
  "shepherd/proof-waiver-table.ts": ["waive"],
  "shepherd/proof-waiver.ts": ["waiveProof"],
};
/** Names other classes also use, so only the type checker can tell a hold's from a freeze's or a merge order's. */
const SHARED_NAMES = new Set(["release", "waive"]);
/** The rest match by name too, which finds a call through a structural port that never names the store. */
const DISTINCT_NAMES = new Set(Object.values(WRITERS).flat().filter((name) => !SHARED_NAMES.has(name)));
const WRITTEN_FIELD = "mergeUpFrom";

export interface WriteSite {
  /** Relative to the scanned source directory. */
  file: string;
  line: number;
  writes: string;
}

const textOf = (node: ts.Node | undefined): string | undefined => {
  if (node && ts.isComputedPropertyName(node)) return textOf(node.expression);
  return node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;
};

function accessedName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return textOf(node.name);
  return ts.isElementAccessExpression(node) ? textOf(node.argumentExpression) : undefined;
}

const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

function writesField(node: ts.Node): boolean {
  if (ts.isObjectLiteralElementLike(node)) return textOf(node.name) === WRITTEN_FIELD;
  if (isAssignment(node)) return accessedName(node.left) === WRITTEN_FIELD;
  return ts.isDeleteExpression(node) && accessedName(node.expression) === WRITTEN_FIELD;
}

/** The symbol a name refers to, with a destructured binding read through to the property it takes and an import to its export. */
function symbolAt(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  const { parent } = node;
  if (ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent) && (parent.propertyName ?? parent.name) === node) {
    return checker.getTypeAtLocation(parent.parent).getProperty(textOf(node) ?? "");
  }
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The writer a name refers to, called or not, so a bound, aliased or passed-on method counts as a write site too. */
function writerNamed(checker: ts.TypeChecker, dir: string, node: ts.Node): string | undefined {
  if (!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) return undefined;
  if (ts.isIdentifier(node) && DISTINCT_NAMES.has(node.text)) return node.text;
  if (ts.isElementAccessExpression(node.parent) && DISTINCT_NAMES.has(node.text)) return node.text;
  const symbol = symbolAt(checker, node);
  const declared = symbol?.declarations?.some((decl) => WRITERS[relative(dir, decl.getSourceFile().fileName).split(sep).join("/")]?.includes(symbol.name));
  return declared ? symbol?.name : undefined;
}

/**
 * Every place the named files, relative to `dir`, write a field g10-release reads: a reference to a store or waiver
 * method that writes one, or a write of `mergeUpFrom`. It cannot see a method picked by a name computed at run time, a
 * shared name (`release`, `waive`) called through `any` or a structural port, raw SQL, or a whole verdict copied by
 * spread with `mergeUpFrom` already on it. A new store method that writes a hold must be added to `WRITERS`.
 */
export function writeSites(program: ts.Program, dir: string, names: readonly string[]): WriteSite[] {
  // Asked for before the walk: creating the checker is what sets each node's parent.
  const checker = program.getTypeChecker();
  return names.flatMap((file) => {
    const source = program.getSourceFile(join(dir, file));
    if (!source) throw new Error(`the scan could not read ${file}`);
    const sites: WriteSite[] = [];
    const visit = (node: ts.Node): void => {
      const writes = writesField(node) ? WRITTEN_FIELD : writerNamed(checker, dir, node);
      if (writes !== undefined) sites.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, writes });
      ts.forEachChild(node, visit);
    };
    visit(source);
    return sites;
  });
}

/** A program over the named files in `dir`, with `fixtures` (also relative to it) read from memory. */
export function programWith(dir: string, names: readonly string[], fixtures: Record<string, string>): ts.Program {
  const texts = new Map(Object.entries(fixtures).map(([name, text]) => [join(dir, name), text]));
  const host = ts.createCompilerHost(COMPILER_OPTIONS);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (path) => texts.has(path) || fileExists(path);
  host.readFile = (path) => texts.get(path) ?? readFile(path);
  host.getSourceFile = (path, version, ...rest) => {
    const text = texts.get(path);
    return text === undefined ? getSourceFile(path, version, ...rest) : ts.createSourceFile(path, text, version, true);
  };
  return sourceProgram([...names.map((name) => join(dir, name)), ...texts.keys()], host);
}

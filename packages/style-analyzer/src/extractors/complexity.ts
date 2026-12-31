import type { Node } from "web-tree-sitter";
import { cyclomaticOf, PY_NESTING_TYPES, TS_NESTING_TYPES } from "@titan-design/code-parser";
import {
  PY_FUNCTION_TYPES,
  TS_BOUND_FUNCTION_TYPES,
  TS_FUNCTION_TYPES,
} from "@titan-design/code-parser/node-kinds";
import type { StyleExtractor, ParsedFile, Observation } from "./types.js";

interface FunctionInfo {
  name: string;
  statementCount: number;
  maxNestingDepth: number;
  cyclomaticComplexity: number;
  line: number;
}

// A bound function takes its `const`/`let` name; without one it stays part of the function around it.
function functionName(node: Node): string | null {
  if (!TS_BOUND_FUNCTION_TYPES.has(node.type)) {
    return node.childForFieldName("name")?.text ?? null;
  }
  if (node.parent?.type !== "variable_declarator") return null;
  const nameNode = node.parent.childForFieldName("name");
  return nameNode?.type === "identifier" ? nameNode.text : null;
}

// The outermost functions under `node` that are reported on their own.
function measuredWithin(node: Node, functionTypes: ReadonlySet<string>): Node[] {
  return node.namedChildren.flatMap((child) =>
    functionTypes.has(child.type) && functionName(child) !== null
      ? [child]
      : measuredWithin(child, functionTypes),
  );
}

function cyclomaticWithout(body: Node, excluded: Node[], language: string): number {
  return excluded.reduce(
    (total, fn) => total - (cyclomaticOf(fn, language) - 1),
    cyclomaticOf(body, language),
  );
}

// `nestingDepthOf` cannot skip a subtree. An `else if` stays at its `if`'s depth.
function nestingWithout(node: Node, excluded: ReadonlySet<number>, language: string, depth = 0): number {
  const nestingTypes = language === "python" ? PY_NESTING_TYPES : TS_NESTING_TYPES;
  let maxDepth = depth;
  for (const child of node.namedChildren) {
    if (excluded.has(child.id)) continue;
    const isElseIf = node.type === "else_clause" && child.type === "if_statement";
    const childDepth = nestingTypes.has(child.type) && !isElseIf ? depth + 1 : depth;
    maxDepth = Math.max(maxDepth, nestingWithout(child, excluded, language, childDepth));
  }
  return maxDepth;
}

export class ComplexityExtractor implements StyleExtractor {
  readonly name = "complexity";

  extract(file: ParsedFile): Observation[] {
    const observations: Observation[] = [];

    const lineCount = file.content
      .split("\n")
      .filter((l) => l.trim() !== "").length;

    observations.push({
      type: "complexity.fileLength",
      category: "complexity",
      value: lineCount,
      file: file.filePath,
      line: 1,
    });

    const functionTypes = this.getFunctionTypes(file.language);
    const functions = this.findFunctions(
      file.tree.rootNode, functionTypes, file.language,
    );

    for (const fn of functions) {
      observations.push(...this.functionObservations(fn, file.filePath));
    }

    return observations;
  }

  private functionObservations(fn: FunctionInfo, filePath: string): Observation[] {
    const metrics: Array<[string, number]> = [
      ["complexity.functionLength", fn.statementCount],
      ["complexity.nestingDepth", fn.maxNestingDepth],
      ["complexity.cyclomatic", fn.cyclomaticComplexity],
    ];
    return metrics.map(([type, value]) => ({
      type,
      category: "complexity",
      value,
      file: filePath,
      line: fn.line,
      metadata: { functionName: fn.name },
    }));
  }

  private getFunctionTypes(language: string): ReadonlySet<string> {
    return language === "python" ? PY_FUNCTION_TYPES : TS_FUNCTION_TYPES;
  }

  private findFunctions(
    root: Node,
    functionTypes: ReadonlySet<string>,
    language: string,
  ): FunctionInfo[] {
    const functions: FunctionInfo[] = [];

    const visit = (node: Node): void => {
      if (functionTypes.has(node.type)) {
        const info = this.analyzeFunctionNode(node, functionTypes, language);
        if (info) functions.push(info);
      }
      for (const child of node.children) {
        visit(child);
      }
    };

    visit(root);
    return functions;
  }

  private analyzeFunctionNode(
    node: Node,
    functionTypes: ReadonlySet<string>,
    language: string,
  ): FunctionInfo | null {
    const name = functionName(node);
    const body = node.childForFieldName("body");
    if (name === null || !body) return null;

    // An arrow with an expression body is one implicit return.
    const isExpressionBody = node.type === "arrow_function" && body.type !== "statement_block";
    const nested = measuredWithin(body, functionTypes);
    const nestedIds = new Set(nested.map((fn) => fn.id));

    return {
      name,
      statementCount: isExpressionBody ? 1 : this.countStatements(body, language),
      maxNestingDepth: nestingWithout(body, nestedIds, language),
      cyclomaticComplexity: cyclomaticWithout(body, nested, language),
      line: node.startPosition.row + 1,
    };
  }

  private countStatements(body: Node, language: string): number {
    let count = 0;
    for (const child of body.namedChildren) {
      if (this.isStatement(child, language)) {
        count++;
      }
    }
    return count;
  }

  private isStatement(node: Node, language: string): boolean {
    if (language === "python") {
      return this.isPythonStatement(node);
    }
    return this.isTypeScriptStatement(node);
  }

  private isTypeScriptStatement(node: Node): boolean {
    const statementTypes = new Set([
      "lexical_declaration",
      "variable_declaration",
      "expression_statement",
      "return_statement",
      "if_statement",
      "for_statement",
      "for_in_statement",
      "while_statement",
      "do_statement",
      "switch_statement",
      "try_statement",
      "throw_statement",
      "break_statement",
      "continue_statement",
    ]);
    return statementTypes.has(node.type);
  }

  private isPythonStatement(node: Node): boolean {
    const statementTypes = new Set([
      "expression_statement",
      "return_statement",
      "if_statement",
      "for_statement",
      "while_statement",
      "try_statement",
      "raise_statement",
      "assert_statement",
      "pass_statement",
      "break_statement",
      "continue_statement",
      "assignment",
      "augmented_assignment",
    ]);
    return statementTypes.has(node.type);
  }
}

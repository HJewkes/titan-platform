import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const REPO_ROOT = path.join(import.meta.dirname, "..", "..", "..");

/** Source parse, because the console may not import factory code and must not pull it in just for a test. */
function stringsInInitializer(file: string, declaration: RegExp): string[] {
  const source = readFileSync(path.join(REPO_ROOT, file), "utf8");
  const initializer = declaration.exec(source)?.[1];
  if (initializer === undefined) throw new Error(`no matching declaration found in ${file}`);
  return [...initializer.matchAll(/"([^"]+)"/g)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

/** Every key of the object literal, however it is written; a spread or computed key cannot be read from source, so it fails. */
function keysOfObjectLiteral(file: string, name: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(path.join(REPO_ROOT, file), "utf8"), ts.ScriptTarget.Latest);
  const declarations = source.statements.filter(ts.isVariableStatement).flatMap((statement) => [...statement.declarationList.declarations]);
  const initializer = declarations.find((each) => each.name.getText(source) === name)?.initializer;
  if (initializer === undefined || !ts.isObjectLiteralExpression(initializer)) throw new Error(`no object literal ${name} found in ${file}`);
  return initializer.properties.map((property) => {
    const key = property.name;
    if (key === undefined || ts.isComputedPropertyName(key)) throw new Error(`unreadable key in ${name}: ${property.getText(source)}`);
    return key.text;
  });
}

it("the console reviewer-hold classes mirror Shepherd's HOLD_CLASSES", () => {
  const shepherdClasses = stringsInInitializer("products/factory/src/shepherd/hold-reason.ts", /export const HOLD_CLASSES\s*=\s*\[([^\]]*)\]/);
  const shepherdG10 = shepherdClasses.filter((holdClass) => holdClass.startsWith("g10-"));
  const mirror = keysOfObjectLiteral("apps/console/server/g10-hold.ts", "MERGES_NEEDED");

  expect(shepherdG10.length).toBeGreaterThan(0);
  expect([...mirror].sort()).toEqual([...shepherdG10].sort());
});

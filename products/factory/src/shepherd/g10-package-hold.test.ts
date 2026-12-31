import { pathTouches } from "@titan-design/review-panel";
import { describe, expect, it } from "vitest";
import { SHEPHERD_CLASS_RULES } from "./g10-class-rules.js";
import { adversaryTouches } from "./signoffs.js";

const MODULES = ["index.ts", "linux.ts", "read.ts", "readings.ts", "stop.ts"];

const isHeld = (name: string): boolean => adversaryTouches(pathTouches([{ path: `packages/machine-pressure/src/${name}` }], SHEPHERD_CLASS_RULES)).length > 0;

describe("the G10 hold on code moved out of the factory tree", () => {
  it("holds every machine-pressure module, which the closure walk cannot reach", () => {
    expect(MODULES.filter((name) => !isHeld(name))).toEqual([]);
  });
});

import * as wire from "@titan-design/agent-protocol/wire";
import { describe, expect, it } from "vitest";
import * as profiles from "./index.js";

const LISTS = [
  "AGENT_ROLES",
  "CACHE_TTLS",
  "EFFORT_LEVELS",
  "HARNESSES",
  "ISOLATION_NAMES",
  "PUSH_POLICIES",
  "RETURN_CONTRACTS",
  "SETTING_SOURCES",
  "SURFACE_LIFETIMES",
  "SURFACE_NAMES",
] as const;

describe("profile value lists", () => {
  it.each(LISTS)("accept exactly the values the wire accepts for %s", (name) => {
    expect(profiles[name]).toBe(wire[name]);
  });
});

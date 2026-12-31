import { silentLogger } from "@titan-design/daemon";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "./config.js";
import type { ConfigRef } from "./config-ref.js";
import { followUpExpirySweep } from "./serve-sweeps.js";

const STAMP = { sha: null, loadedAt: "" };
const configOf = (config: object): ConfigRef => ({ get: () => parseConfig("config.json", JSON.stringify(config)), reload: () => STAMP, stamp: () => STAMP });

afterEach(() => vi.unstubAllGlobals());

describe("followUpExpirySweep", () => {
  it("lists tasks at the env's active-work port as soon as it starts", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ ok: true, data: { tasks: [] } }));
    });

    await followUpExpirySweep(configOf({ shepherd: { agentChatBin: "/opt/agent-chat" } }), { AW_PORT: "7999" }, silentLogger)!.stop();

    expect(urls).toEqual(["http://127.0.0.1:7999/rpc/task.list", "http://127.0.0.1:7999/rpc/task.list"]);
  });

  it.each([
    ["no config", undefined],
    ["no configured agent-chat", configOf({})],
  ])("starts nothing with %s", (_name, config) => {
    expect(followUpExpirySweep(config, {}, silentLogger)).toBeUndefined();
  });
});

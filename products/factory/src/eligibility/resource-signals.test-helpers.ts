import { octokitClient, rateBudget, type GitHubClient } from "@titan-design/github";
import type { ResourcePorts } from "./resource-signals.js";

interface Answer {
  status: number;
  body: unknown;
}

/** A real client over a fake fetch, so the reader sends the request it sends to GitHub. */
export function githubAnswering(answer: (url: string) => Answer | Promise<Answer>, seen: { method: string; url: string }[] = []): () => GitHubClient {
  const fetch = (async (input, init) => {
    const url = String(input);
    seen.push({ method: init?.method ?? "GET", url });
    const { status, body } = await answer(url);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return () => octokitClient({ token: async () => "synthetic", fetch, budget: rateBudget(), throttleId: "resource-signals-test", poolOwnsWaits: true });
}

/** A machine, roster, account and GitHub with room to spare. */
export const calmPorts: ResourcePorts = {
  readFile: () => "some avg10=1.00 avg60=5.25 avg300=1.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n",
  machine: () => ({ freeMemoryPct: 60, pressureLevel: 1 }),
  roster: async () => [],
  accounts: () => [{ account: "alpha", windows: { seven_day: { used_pct: 20 } }, age_seconds: 60, auth_fail: false }],
  github: githubAnswering(() => ({ status: 200, body: { total_count: 0, workflow_runs: [] } })),
  queueTimeoutMs: 5_000,
};

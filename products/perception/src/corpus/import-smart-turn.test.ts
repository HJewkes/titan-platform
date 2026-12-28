import { describe, expect, it } from "vitest";
import type { Fetch } from "./import-common.js";
import { FilterPageSchema, selectRows, type FilterPage } from "./import-smart-turn.js";
import type { SmartTurnSpec } from "./import-spec.js";

const REV = "0123456789abcdef0123456789abcdef01234567";

const spec: SmartTurnSpec = {
  licence: { spdx: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/", readAt: "https://example.org/card", readOn: "2026-01-01", attribution: "a dataset" },
  set: "st-x",
  dataset: "someone/turn-test",
  revision: REV,
  language: "eng",
  perEndpoint: 2,
};

const asset = (idx: number, rev = REV): string => `https://datasets-server.example/cached-assets/someone/turn-test/--/${rev}/--/default/train/${idx}/audio/audio.flac?Expires=1`;

function row(idx: number, fields: { language?: string; endpoint: boolean; synthetic: boolean }, rev = REV): FilterPage["rows"][number] {
  const { language = "eng", endpoint, synthetic } = fields;
  return { row_idx: idx, row: { id: `row-${idx}`, language, endpoint_bool: endpoint, synthetic, audio: [{ src: asset(idx, rev) }] } };
}

// Shaped like a datasets-server filter page; every id and URL is invented.
const PAGE = FilterPageSchema.parse({
  num_rows_total: 7,
  rows: [
    row(0, { endpoint: true, synthetic: true }),
    row(1, { endpoint: true, synthetic: false }),
    row(2, { endpoint: false, synthetic: false }),
    row(3, { endpoint: true, synthetic: false, language: "deu" }),
    row(4, { endpoint: false, synthetic: true }),
    row(5, { endpoint: true, synthetic: false }),
    row(6, { endpoint: true, synthetic: false }),
  ],
});

const pageFetch = (page: unknown): Fetch => () => Promise.resolve(Response.json(page));

describe("selectRows", () => {
  it("keeps only human English rows, labelled with their endpoint, up to the quota per endpoint value", async () => {
    const picks = await selectRows(spec, { fetch: pageFetch(PAGE) });

    expect(picks.map((p) => [p.id, p.endpoint])).toEqual([
      ["row-1", true],
      ["row-2", false],
      ["row-5", true],
    ]);
  });

  it("asks the server for the spec's language", async () => {
    const urls: string[] = [];
    const fetch: Fetch = (url) => {
      urls.push(url);
      return Promise.resolve(Response.json(PAGE));
    };

    await selectRows(spec, { fetch });

    expect(new URL(urls[0]!).searchParams.get("where")).toBe(`"language"='eng'`);
  });

  it("stops when an asset is served from a revision other than the pinned one", async () => {
    const moved = { num_rows_total: 1, rows: [row(0, { endpoint: true, synthetic: false }, "f".repeat(40))] };

    await expect(selectRows(spec, { fetch: pageFetch(moved) })).rejects.toThrow(/not at pinned revision/);
  });
});

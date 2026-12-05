import manifest from "../../fixtures/export/manifest.json";
import teamDocument from "../../fixtures/export/teams/t-def/testmap.json";
import teams from "../../fixtures/export/teams.json";
import replay from "../../fixtures/export/replays/testmap/game-1-1.json";
import { describe, expect, it, vi } from "vitest";
import type { TeamMapDocument } from "./types";
import { createDataSource, DataRequestError, MissingDataError } from "./source";

function fixtureSource(profile: unknown = teamDocument) {
  const files: Record<string, unknown> = {
    "/data/manifest.json": manifest,
    "/data/teams.json": teams,
    "/data/maps/testmap.json": {
      map_name: "testmap",
      callouts: [],
      minimap: null,
    },
    "/data/teams/t-def/testmap.json": profile,
    "/data/replays/testmap/game-1-1.json": replay,
  };
  const fetcher: typeof fetch = vi.fn(async (input) => {
    const body = files[new URL(String(input), "http://localhost").pathname];
    return body
      ? new Response(JSON.stringify(body), { status: 200 })
      : new Response("missing", { status: 404 });
  });
  return { source: createDataSource(fetcher), fetcher };
}

describe("static data source", () => {
  it("loads a profile, evidence and its replay through the data layer", async () => {
    const { source } = fixtureSource();
    const filters = { roster: "all" as const };
    const selected = await source.getProfile("t-def", "testmap", filters);
    const pattern = selected.combination.headline.pattern;
    expect(pattern).toBe("opening.0-20s.zone.a-main");

    const evidence = await source.getEvidence("t-def", "testmap", filters, pattern!);
    expect(evidence.rounds).toHaveLength(2);
    expect(evidence.rounds.filter((round) => round.matched)).toHaveLength(1);

    const loadedReplay = await source.getReplay("t-def", "testmap", filters, pattern!, "matches", 0);
    expect(loadedReplay.number).toBe(1);
  });

  it("distinguishes an absent precomputed combination from a request failure", async () => {
    const { combinations, ...document } = teamDocument as TeamMapDocument;
    const withoutCurrent = fixtureSource({
      ...document,
      combinations: { "roster=all": combinations["roster=all"] },
    });
    await expect(
      withoutCurrent.source.getProfile("t-def", "testmap", { roster: "current" }),
    ).rejects.toBeInstanceOf(MissingDataError);

    const failingSource = createDataSource(async () => new Response("unavailable", { status: 503 }));
    await expect(failingSource.getManifest()).rejects.toBeInstanceOf(DataRequestError);
  });
});
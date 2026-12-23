import manifest from "../../fixtures/export/manifest.json";
import teamDocument from "../../fixtures/export/teams/t-def/testmap.json";
import teams from "../../fixtures/export/teams.json";
import replay from "../../fixtures/export/replays/testmap/game-1-1.json";
import replayTwo from "../../fixtures/export/replays/testmap/game-1-2.json";
import { describe, expect, it, vi } from "vitest";
import { combinationKey, replayRoundKey, replayRoundKeys, type TeamMapDocument } from "./types";
import { createDataSource, DataRequestError, MissingDataError } from "./source";

function fixtureSource(
  profile: unknown = teamDocument,
  reliabilityPath: string | null = null,
  reliability: unknown = undefined,
) {
  const files: Record<string, unknown> = {
    "/data/manifest.json": { ...manifest, reliability_path: reliabilityPath },
    "/data/teams.json": teams,
    "/data/maps/testmap.json": {
      map_name: "testmap",
      callouts: [],
      minimap: null,
    },
    "/data/teams/t-def/testmap.json": profile,
    "/data/replays/testmap/game-1-1.json": replay,
    "/data/replays/testmap/game-1-2.json": replayTwo,
  };
  if (reliabilityPath && reliability !== undefined) files[`/data/${reliabilityPath}`] = reliability;
  const fetcher: typeof fetch = vi.fn(async (input) => {
    const body = files[new URL(String(input), "http://localhost").pathname];
    return body
      ? new Response(JSON.stringify(body), { status: 200 })
      : new Response("missing", { status: 404 });
  });
  return { source: createDataSource(fetcher), fetcher };
}

describe("static data source", () => {
  it("loads optional reliability and tolerates old exports or a missing file", async () => {
    const oldExport = fixtureSource();
    expect(await oldExport.source.getReliability()).toBeNull();

    const missingFile = fixtureSource(teamDocument, "reliability.json");
    expect(await missingFile.source.getReliability()).toBeNull();

    const reliability = { schema_version: 2, maps: [], constants: {}, results: [] };
    const withReliability = fixtureSource(teamDocument, "reliability.json", reliability);
    expect(await withReliability.source.getReliability()).toEqual(reliability);
  });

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
    expect(await source.getRoundReplay("t-def", "testmap", filters, "game-1", 1)).toEqual(loadedReplay);
    expect(await source.getRoundReplay("t-def", "testmap", filters, "game-1", 2)).toMatchObject({ number: 2 });
    expect(replayRoundKey("game-1", 1)).toBe("game-1:1");
    expect(combinationKey({ roster: "all", period: "3m", patch: "latest" }))
      .toBe("roster=all&period=3m&patch=latest");
    expect(replayRoundKeys(selected.combination)).toEqual(new Set(["game-1:1", "game-1:2"]));
  });

  it("reports when a round has no exported replay", async () => {
    const { source } = fixtureSource();
    await expect(source.getRoundReplay("t-def", "testmap", { roster: "all" }, "game-1", 3))
      .rejects.toBeInstanceOf(MissingDataError);
  });

  it("distinguishes an absent precomputed combination from a request failure", async () => {
    const { combinations, ...document } = teamDocument as TeamMapDocument;
    const withoutCurrent = fixtureSource({
      ...document,
      combinations: { "roster=all&period=all&patch=all": combinations["roster=all&period=all&patch=all"] },
    });
    await expect(
      withoutCurrent.source.getProfile("t-def", "testmap", { roster: "all", period: "3m", patch: "latest" }),
    ).rejects.toBeInstanceOf(MissingDataError);

    const failingSource = createDataSource(async () => new Response("unavailable", { status: 503 }));
    await expect(failingSource.getManifest()).rejects.toBeInstanceOf(DataRequestError);
  });

  it("treats the index page a static host returns for unknown paths as missing data", async () => {
    const source = createDataSource(vi.fn<typeof fetch>().mockImplementation(async () => new Response("<!doctype html>", { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } })));
    await expect(source.getManifest()).rejects.toBeInstanceOf(MissingDataError);
  });
});

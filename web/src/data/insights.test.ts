import { describe, expect, it, vi } from "vitest";
import { killLines, mapCrop, openingCounts, recencyByMap, zonesWithOther } from "./insights";
import type { RoundRow, Share } from "./types";

const share = (count: number, total: number): Share => ({ count, total, matches: 2, level: "solid", pattern: "pattern" });
const row = (game_id: string, date: string, opening_zone: string | null, first_kill: string | null, round_type = "full", carrier: string | null = "kairo"): RoundRow => ({
  agent: "jett", carrier, date, first_kill, game_id, number: 1, opening_zone, patch: "12.0", rival: "Invented", round_type, series_id: `series-${game_id}`, won: true,
});

describe("dashboard insights", () => {
  it("calculates recency by map and verifies opening and first-contact denominators", () => {
    const rows = [row("old", "2026-01-01", "A Main", "operator_kill"), row("new", "2026-02-01", "A Main", "other"), row("new", "2026-02-01", null, null)];
    const opening = recencyByMap(rows, { kind: "opening", zone: "A Main", share: share(2, 2) });
    expect(opening?.map(({ gameId, count, total }) => ({ gameId, count, total })))
      .toEqual([{ gameId: "new", count: 1, total: 1 }, { gameId: "old", count: 1, total: 1 }]);
    const firstKill = recencyByMap(rows, { kind: "first-kill", outcome: "other", share: share(1, 2) });
    expect(firstKill?.map(({ count, total }) => [count, total]))
      .toEqual([[1, 1], [0, 1]]);
  });

  it("hides recency and warns when computed totals contradict the profile", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(recencyByMap([row("one", "2026-01-01", "A Main", "other")], { kind: "opening", zone: "A Main", share: share(1, 2) })).toBeNull();
    expect(warning).toHaveBeenCalledOnce();
  });

  it("filters opening rows by buy type or carrier and counts zones", () => {
    const rows = [row("one", "2026-01-01", "A Main", null, "full", "kairo"), row("one", "2026-01-01", "A Site", null, "force", "sable"), row("one", "2026-01-01", null, null, "full")];
    expect(openingCounts(rows, { roundType: "force" })).toMatchObject({ total: 1, zones: [{ name: "A Site", count: 1 }] });
    expect(openingCounts(rows, { carrier: "others", otherCarriers: ["kairo"] }).total).toBe(1);
  });

  it("adds Other zones and keeps unknown deaths out of the map", () => {
    expect(zonesWithOther([{ name: "A Main", share: share(2, 3), outside_site: true }, { name: "unknown", share: share(1, 3) }], 5))
      .toEqual([{ name: "A Main", count: 2, outsideSite: true }, { name: "Other zones", count: 3, outsideSite: null, other: true }]);
  });

  it("crops to callout bounds and exposes only kill lines reached by the replay clock", () => {
    expect(mapCrop([{ name: "A", u: 0.2, v: 0.3, outside_site: true }, { name: "B", u: 0.8, v: 0.9, outside_site: false }])).toMatchObject({ x: 0.182, y: 0.282 });
    const events = [
      { t: 1, kind: "kill", detail: "operator", at: [0.8, 0.7] as [number, number], from_at: [0.2, 0.3] as [number, number] },
      { t: 2, kind: "kill", detail: "rifle", at: [0.5, 0.5] as [number, number], from_at: null },
      { t: 3, kind: "plant", detail: null, at: null, from_at: null },
    ];
    expect(killLines(events, 1)).toEqual([{ time: 1, start: [0.2, 0.3], end: [0.8, 0.7], operator: true }]);
  });
});
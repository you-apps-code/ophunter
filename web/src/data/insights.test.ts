import { describe, expect, it, vi } from "vitest";
import { alphaBounds, killLines, mapCrop, openingCounts, phaseRows, recencyByMap, recentHalf, spotList, sumRecency, zoneCall, zoneRounds, zonesWithOther } from "./insights";
import type { ProfilePosition, RoundRow, Share } from "./types";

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

  it("joins per-round phase positions and verifies hold recency against its share", () => {
    const rows = [
      row("one", "2026-01-01", "A Main", "operator_kill"),
      { ...row("one", "2026-01-01", "A Main", "other"), number: 2 },
      row("two", "2026-02-01", "A Main", "other"),
    ];
    const positions: ProfilePosition[] = [
      { row: 0, phase: "0-20s", zone: "A Main", u: 0.2, v: 0.3 },
      { row: 0, phase: "20-40s", zone: "A Main", u: 0.25, v: 0.35 },
      { row: 1, phase: "0-20s", zone: "A Main", u: 0.3, v: 0.4 },
      { row: 1, phase: "20-40s", zone: "A Site", u: 0.6, v: 0.7 },
      { row: 2, phase: "20-40s", zone: "A Main", u: null, v: null },
    ];
    const later = phaseRows(rows, positions, "20-40s");
    expect(later.map(({ zone, holdsOpening, u }) => [zone, holdsOpening, u]))
      .toEqual([["A Main", true, 0.25], ["A Site", false, 0.6], ["A Main", null, null]]);
    const holds = recencyByMap(rows, { kind: "holds", share: share(1, 2) }, later);
    expect(holds?.map(({ gameId, count, total }) => [gameId, count, total]))
      .toEqual([["one", 1, 2]]);
    const phase = phaseRows(rows, positions, "20-40s").slice(0, 2);
    const zones = recencyByMap(rows.slice(0, 2), { kind: "phase", phase: "20-40s", zone: "A Site", share: share(1, 2) }, phase);
    expect(zones?.map(({ count, total }) => [count, total])).toEqual([[1, 2]]);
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

  it("finds normalized visible image bounds and includes them in the map crop", () => {
    const pixels = new Uint8ClampedArray(4 * 3 * 4);
    pixels[(1 * 4 + 1) * 4 + 3] = 2;
    pixels[(2 * 4 + 2) * 4 + 3] = 255;
    const bounds = alphaBounds(pixels, 4, 3, 1);
    expect(bounds).toEqual({ x: 0.25, y: 1 / 3, width: 0.5, height: 2 / 3 });
    const crop = mapCrop([{ name: "A", u: 0.2, v: 0.3, outside_site: true }, { name: "B", u: 0.8, v: 0.8, outside_site: false }], 0.03, { x: 0.1, y: 0.15, width: 0.8, height: 0.7 });
    expect(crop.x).toBeCloseTo(0.076);
    expect(crop.y).toBeCloseTo(0.129);
    expect(crop.width).toBeCloseTo(0.848);
    expect(crop.height).toBeCloseTo(0.742);
    expect(alphaBounds(new Uint8ClampedArray(4), 1, 1)).toBeNull();
  });
});
describe("briefing spread and recency", () => {

  it("headlines the most common zone only when it leads by more than one round", () => {
    const rounds = (counts: Record<string, number>) => zoneRounds(Object.entries(counts).flatMap(([zone, count]) => Array.from({ length: count }, () => ({ zone }))));
    const top = (counts: Record<string, number>) => {
      const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
      return Object.entries(counts).slice(0, 3).map(([name, count]) => ({ name, share: share(count, total) }));
    };
    const call = (counts: Record<string, number>) => zoneCall(top(counts), rounds(counts));

    expect(call({ "C Site": 9, "B Site": 5, "B Main": 4, "A Link": 2 })).toMatchObject({ kind: "single", eyebrow: "Most seen at · 9 of 20 rounds", headline: "C Site", note: "No fixed spot: 4 zones." });
    expect(call({ "C Site": 6, "B Site": 4 })).toMatchObject({ kind: "single", note: "Spreads over 2 zones." });
    expect(call({ "C Site": 12 })).toMatchObject({ kind: "always", eyebrow: "Always seen at · 12 of 12 rounds", headline: "C Site", note: null });
    expect(call({ "A Main": 1, "B Main": 1 })).toMatchObject({ kind: "level", tied: true, eyebrow: "Most seen at · tied, 1 of 2 rounds each", headline: "A Main or B Main", note: "Splits evenly between A Main and B Main." });
    expect(call({ "B Main": 5, "A Main": 4, "C Main": 2 })).toMatchObject({ kind: "level", tied: false, eyebrow: "Most seen at · 5 and 4 of 11 rounds", headline: "B Main or A Main", note: "No fixed spot: 3 zones." });
    expect(call({ "B Main": 5, "A Main": 4 })).toMatchObject({ note: "Splits almost evenly between B Main and A Main." });
    expect(call({ "A Main": 1, "B Main": 1, "C Main": 1, "D Main": 1 })).toMatchObject({ kind: "many", names: ["A Main", "B Main", "C Main", "D Main"], eyebrow: "4 zones tied · 1 of 4 rounds each", headline: "No fixed spot", note: null });
    expect(call({ "A Main": 4, "B Main": 3, "C Main": 3, "D Main": 1 })).toMatchObject({ kind: "many", tied: false, eyebrow: "3 zones nearly tied · 3–4 of 11 rounds each", note: "4 zones in total." });
    expect(zoneCall(top({ "C Site": 9, "B Site": 5, "B Main": 4, "A Link": 2 }), null)).toMatchObject({ kind: "single", headline: "C Site", note: "Its top 3 spots cover 18 of 20 rounds." });
    expect(zoneCall([], null)).toBeNull();
  });

  it("splits a pattern between the newest half of the matches and the rest", () => {
    const maps = [
      { gameId: "g4", date: "2026-04-01", count: 4, total: 7 },
      { gameId: "g3", date: "2026-03-01", count: 0, total: 1 },
      { gameId: "g2", date: "2026-02-01", count: 2, total: 3 },
      { gameId: "g1", date: "2026-01-01", count: 1, total: 1 },
      { gameId: "g0", date: "2025-12-01", count: 1, total: 4 },
    ];
    expect(recentHalf(maps)).toEqual({ count: 6, total: 8, recentMatches: 3, matches: 5 });
    expect(recentHalf(maps.slice(0, 1))).toBeNull();
    expect(recentHalf(null)).toBeNull();
    expect(recentHalf(maps.map((item) => ({ ...item, count: 0 })))).toBeNull();
  });
});

describe("tied zones", () => {
  it("adds tied zones' counts match by match", () => {
    const a = [{ gameId: "g2", date: "2026-02-01", count: 2, total: 5 }, { gameId: "g1", date: "2026-01-01", count: 1, total: 4 }];
    const b = [{ gameId: "g2", date: "2026-02-01", count: 1, total: 5 }, { gameId: "g1", date: "2026-01-01", count: 2, total: 4 }];
    expect(sumRecency([a, b])).toEqual([{ gameId: "g2", date: "2026-02-01", count: 3, total: 5 }, { gameId: "g1", date: "2026-01-01", count: 3, total: 4 }]);
    expect(sumRecency([a, null])).toBeNull();
    expect(sumRecency([])).toBeNull();
  });
});

describe("spot list", () => {
  const points = (counts: Record<string, number>) => Object.entries(counts).flatMap(([zone, count]) => Array.from({ length: count }, () => ({ zone })));

  it("groups zones tied at the cut when they do not fit", () => {
    const list = spotList(points({ "Zone A": 9, "Zone B": 5, "Zone F": 3, "Zone C": 3, "Zone E": 3, "Zone D": 3, "Zone G": 1, "Zone H": 1 }));
    expect(list.spots.map((spot) => [spot.key, spot.count])).toEqual([["Zone A", 9], ["Zone B", 5], ["tied", 12]]);
    expect(list.spots[2].zones).toEqual(["Zone C", "Zone D", "Zone E", "Zone F"]);
    expect(list.other).toEqual({ count: 2, zones: 2 });
    expect(list.total).toBe(28);
  });

  it("keeps tied zones in their own rows when they fit, and marks a tie for first", () => {
    const list = spotList(points({ "A Stairs": 2, "A Drop": 2, "Defender Side Spawn": 2, "A Door": 1, "C Site": 1 }));
    expect(list.spots.map((spot) => [spot.key, spot.tiedForFirst])).toEqual([["A Drop", true], ["A Stairs", true], ["Defender Side Spawn", true]]);
    expect(list.other).toEqual({ count: 2, zones: 2 });
  });

  it("handles fewer zones than rows and a tie of everything", () => {
    expect(spotList(points({ "A Main": 1, "A Site": 1 })).spots.map((spot) => spot.key)).toEqual(["A Main", "A Site"]);
    const flat = spotList(points({ A: 1, B: 1, C: 1, D: 1 }));
    expect(flat.spots).toHaveLength(1);
    expect(flat.spots[0]).toMatchObject({ key: "tied", zones: ["A", "B", "C", "D"], tiedForFirst: true });
    expect(flat.other.count).toBe(0);
  });
});

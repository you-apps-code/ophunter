import { describe, expect, it } from "vitest";
import { filterOpponents, monthsSince, opponentOptions, sortOpponentMaps } from "./opponents";
import type { TeamSummary } from "./types";

const base: TeamSummary = {
  team_id: "t-1", team_name: "Invented Club", map_name: "alpha", path: "teams/t-1/alpha.json",
  defense_rounds: 40, matches: 4, sample_level: "low", operator_rounds: 5, last_date: "2026-01-10", current_roster_date: "2026-03-01",
};

describe("opponent options", () => {
  it("groups maps per team and sorts them by sample, then Operator rounds", () => {
    const maps = sortOpponentMaps([
      base,
      { ...base, map_name: "beta", sample_level: "medium", operator_rounds: 12 },
      { ...base, map_name: "gamma", sample_level: "medium", operator_rounds: 20 },
      { ...base, map_name: "delta", sample_level: "solid", operator_rounds: 25, last_date: "2026-02-01" },
    ]);
    expect(maps.map((map) => map.map_name)).toEqual(["delta", "gamma", "beta", "alpha"]);
  });

  it("keeps teams with the same name apart, newest first, and dates them by their latest map", () => {
    const options = opponentOptions([
      { ...base, team_id: "old", team_name: "Twin Squad", current_roster_date: null, last_date: "2025-05-01" },
      { ...base, team_id: "new", team_name: "Twin Squad", current_roster_date: null, last_date: "2026-06-01" },
      { ...base, team_id: "new", team_name: "Twin Squad", map_name: "beta", current_roster_date: null, last_date: "2026-07-01" },
      { ...base, team_id: "a", team_name: "another Club" },
    ]);
    expect(options.map((option) => [option.teamId, option.lastDate, option.maps.length])).toEqual([
      ["a", "2026-03-01", 1],
      ["new", "2026-07-01", 2],
      ["old", "2025-05-01", 1],
    ]);
  });

  it("matches names regardless of case and accents", () => {
    const options = opponentOptions([{ ...base, team_name: "Leviatán Esports" }, { ...base, team_id: "t-2", team_name: "Other" }]);
    expect(filterOpponents(options, " LEVIATAN ").map((option) => option.teamName)).toEqual(["Leviatán Esports"]);
    expect(filterOpponents(options, "")).toHaveLength(2);
  });

  it("counts calendar months since a date", () => {
    expect(monthsSince("2025-08-31", new Date("2026-12-05T00:00:00Z"))).toBe(16);
    expect(monthsSince("2026-12-01", new Date("2026-12-05T00:00:00Z"))).toBe(0);
    expect(monthsSince("2027-01-01", new Date("2026-12-05T00:00:00Z"))).toBe(0);
  });
});

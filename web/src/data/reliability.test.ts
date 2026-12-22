import { describe, expect, it } from "vitest";
import {
  agentRuleLabel,
  agentRuleReliability,
  carrierCall,
  carrierPhrase,
  carrierTies,
  formatPercent,
  labelForVerdict,
  readingReliability,
  recentCarrier,
  rosterStatus,
  variantFor,
} from "./reliability";
import type { Carrier, ReliabilityDocument, ReliabilityRow, RoundRow, TeamMapDocument } from "./types";

function result(overrides: Partial<ReliabilityRow> = {}): ReliabilityRow {
  return {
    metric: "carrier",
    kind: "choice",
    variant: "base",
    distinct_teams: 24,
    team_map_cases: 40,
    rounds_evaluated: 160,
    team_value: 0.6,
    reference_value: 0.4,
    difference: 0.2,
    ci95: [0.1, 0.3],
    verdict: "repeats",
    ...overrides,
  };
}

function round(carrier: string | null): RoundRow {
  return {
    agent: "jett",
    carrier,
    date: "2026-01-01",
    first_kill: null,
    game_id: "game-1",
    number: 1,
    opening_zone: "A Main",
    patch: "1.0",
    rival: "Other team",
    round_type: "full",
    series_id: "series-1",
    won: true,
  };
}

const carrier: Carrier = {
  player_id: "player-2",
  name: "Player Two",
  share: { count: 4, total: 10, matches: 2, level: "medium", pattern: "header.main_carrier" },
  agents: [],
};

describe("reliability data", () => {
  it("selects base and roster variants explicitly", () => {
    const data: ReliabilityDocument = {
      schema_version: 2,
      maps: [],
      constants: { minimum_training_rounds: 8 },
      results: [result(), result({ variant: "roster", verdict: "insufficient" })],
    };
    expect(variantFor("all")).toBe("base");
    expect(variantFor("current")).toBe("roster");
    expect(readingReliability(data, "carrier", "all")).toMatchObject({ label: "Tends to repeat", row: { variant: "base" } });
    expect(readingReliability(data, "carrier", "current")).toMatchObject({ label: "Not enough teams to test", row: { variant: "roster" } });
  });

  it.each([
    ["repeats", "Tends to repeat"],
    ["not_shown", "History only"],
    ["insufficient", "Not enough teams to test"],
    [undefined, "Not tested"],
  ] as const)("labels verdict %s as %s", (verdict, label) => {
    expect(labelForVerdict(verdict)).toBe(label);
  });

  it("keeps untested position readings and missing reliability explicit", () => {
    const data: ReliabilityDocument = { schema_version: 2, maps: [], constants: {}, results: [result()] };
    expect(readingReliability(data, "position:20-40s", "all")).toEqual({ row: null, label: "Not tested" });
    expect(readingReliability(null, "carrier", "all")).toEqual({ row: null, label: "Not tested" });
    expect(formatPercent(0.625)).toBe("62.5%");
  });

  it("labels the agent comparison from its interval and team sufficiency", () => {
    expect(agentRuleLabel(result({ agent_reference_value: 0.7, agent_ci95: [-0.3, -0.1] }))).toBe("Tends to repeat");
    expect(agentRuleLabel(result({ agent_reference_value: 0.7, agent_ci95: [-0.1, 0.1] }))).toBe("History only");
    expect(agentRuleLabel(result({ verdict: "insufficient", agent_reference_value: 0.7, agent_ci95: [-0.3, -0.1] })))
      .toBe("Not enough teams to test");
    expect(agentRuleLabel(result())).toBe("Not tested");
  });

  it("selects the agent reference from the matching roster variant", () => {
    const data: ReliabilityDocument = {
      schema_version: 2,
      maps: [],
      constants: {},
      results: [
        result({ agent_reference_value: 0.7, agent_ci95: [-0.3, -0.1] }),
        result({ variant: "roster", agent_reference_value: 0.6, agent_ci95: [-0.1, 0.1] }),
      ],
    };
    expect(agentRuleReliability(data, "all")).toMatchObject({ label: "Tends to repeat", row: { variant: "base" } });
    expect(agentRuleReliability(data, "current")).toMatchObject({ label: "History only", row: { variant: "roster" } });
  });

  it("reports every tied carrier and falls back to the profile carrier when rows lack names", () => {
    expect(carrierTies([round("Player Two"), round("Player One"), round("Player One"), round("Player Two")], carrier))
      .toEqual({ names: ["Player One", "Player Two"], count: 2 });
    expect(carrierTies([round(null)], carrier)).toEqual({ names: ["Player Two"], count: 4 });
    const defensiveRows = Array.from({ length: 50 }, (_, index) => round(index < 12 ? "kairo" : null));
    expect(carrierTies(defensiveRows, null)).toEqual({ names: ["kairo"], count: 12 });
  });

  it("shares one carrier rule between the Briefing and the IGL sheet", () => {
    const current = { kind: "current" as const, date: "2026-03-01" };
    const past = { kind: "not-current" as const, date: "2026-03-01" };
    const unavailable = { kind: "unavailable" as const, date: null };
    const call = (operatorRounds: number, names: string[], count: number, roster: Parameters<typeof carrierCall>[0]["roster"] = current, minimumTrainingRounds: number | undefined = 8) =>
      carrierCall({ operatorRounds, minimumTrainingRounds, carrier: { names, count }, roster });

    expect(call(0, [], 0, unavailable)).toMatchObject({ kind: "none", showTag: false });
    const few = call(2, ["vexa"], 2);
    expect(few).toMatchObject({ kind: "small-sample", shared: false, showTag: false });
    expect(carrierPhrase(few)).toBe("Op on vexa so far");
    const fewTied = call(2, ["other", "vexa"], 1);
    expect(fewTied).toMatchObject({ kind: "small-sample", shared: true, showTag: false });
    expect(carrierPhrase(fewTied)).toBe("No fixed carrier: other and vexa lead");
    const shared = call(30, ["vexa"], 9);
    expect(shared).toMatchObject({ kind: "shared", count: 9, total: 30, showTag: false });
    expect(carrierPhrase(shared)).toBe("No fixed carrier: vexa leads");
    expect(call(20, ["other", "vexa"], 10)).toMatchObject({ kind: "shared", showTag: false });
    expect(call(20, ["vexa"], 10)).toMatchObject({ kind: "expect", showTag: true });
    const gone = call(24, ["Nilo"], 18, past);
    expect(gone).toMatchObject({ kind: "past", showTag: false });
    expect(carrierPhrase(gone)).toBe("Past carrier: Nilo, not in the current roster");
    expect(carrierPhrase(call(30, ["vexa"], 27))).toBe("Expect vexa on the Op");
    expect(carrierPhrase(call(30, [], 0))).toBe("No carrier identified");
    expect(carrierCall({ operatorRounds: 30, carrier: { names: ["vexa"], count: 27 }, roster: current }).showTag).toBe(false);
  });

  it("counts a player whose name changes only in case once, with the latest spelling", () => {
    const rows = [
      { ...round("Kairo"), date: "2026-01-01" }, { ...round("Kairo"), date: "2026-01-02" },
      { ...round("kairo"), date: "2026-02-01" }, { ...round("vexa"), date: "2026-02-02" }, { ...round("vexa"), date: "2026-02-03" },
    ];
    expect(carrierTies(rows, null)).toEqual({ names: ["kairo"], count: 3 });
  });

  it("notices when someone else has carried the Operator in the last three matches", () => {
    const match = (day: number, names: string[]) => names.map((name) => ({ ...round(name), agent: "yoru", game_id: `game-${day}`, date: `2026-01-0${day}` }));
    const old = [...match(1, ["kairo", "kairo", "kairo", "kairo"]), ...match(2, ["kairo", "kairo", "kairo"])];
    const rows = [...old, ...match(3, ["vexa"]), ...match(4, ["vexa", "kairo"]), ...match(5, ["vexa", "vexa"])];
    const recent = recentCarrier(rows, null);
    expect(recent).toEqual({ name: "vexa", count: 4, total: 5, agents: [{ name: "yoru", count: 4 }], inRoster: null });
    const roster = { kind: "unavailable" as const, date: null };
    const call = carrierCall({ operatorRounds: rows.length, minimumTrainingRounds: 8, carrier: carrierTies(rows, null), recent, roster });
    expect(call).toMatchObject({ kind: "changed", names: ["kairo"], count: 8, total: 12, showTag: false });
    expect(carrierPhrase(call)).toBe("Op lately on vexa, earlier kairo");

    expect(recentCarrier([...old, ...match(3, ["vexa"])], null)).toBeNull();
    expect(recentCarrier([...old, ...match(3, ["vexa"]), ...match(4, ["kairo"]), ...match(5, ["nilo"])], null)).toBeNull();
    const same = carrierCall({ operatorRounds: 12, minimumTrainingRounds: 8, carrier: { names: ["Kairo"], count: 8 }, recent: { name: "kairo", count: 3, total: 3, agents: [], inRoster: true }, roster });
    expect(same).toMatchObject({ kind: "expect", recent: null, showTag: true });
    expect(carrierCall({ operatorRounds: 7, minimumTrainingRounds: 8, carrier: { names: ["kairo"], count: 5 }, recent, roster })).toMatchObject({ kind: "small-sample", recent: null });

    const promoted = recentCarrier(rows, ["Vexa", "nilo"]);
    expect(promoted?.inRoster).toBe(true);
    expect(carrierCall({ operatorRounds: 12, minimumTrainingRounds: 8, carrier: carrierTies(rows, null), recent: promoted, roster })).toMatchObject({ kind: "changed", standIn: null });
    const left = recentCarrier(rows, ["kairo", "nilo"]);
    const kept = carrierCall({ operatorRounds: 12, minimumTrainingRounds: 8, carrier: carrierTies(rows, null), recent: left, roster: { kind: "current", date: null } });
    expect(kept).toMatchObject({ kind: "expect", recent: null, standIn: { name: "vexa", count: 4, total: 5 }, showTag: false });
    expect(carrierPhrase(kept)).toBe("Op most often on kairo");
  });

  it("checks the current roster date and handles a map without roster data", () => {
    const noRoster = { current_roster_date: null, combinations: {} } as unknown as TeamMapDocument;
    expect(rosterStatus(noRoster, carrier)).toEqual({ kind: "unavailable", date: null });

    const document = {
      current_roster_date: "2026-01-10",
      combinations: {
        "roster=current&period=all&patch=all": {
          profile: { header: { filters: { roster: { player_ids: ["player-1"], names: ["Player One"], as_of: "2026-01-10", min_players: 5 } } } },
        },
      },
    } as unknown as TeamMapDocument;
    expect(rosterStatus(document, carrier)).toEqual({ kind: "not-current", date: "2026-01-10" });
    expect(rosterStatus(document, { ...carrier, player_id: "player-1" })).toEqual({ kind: "current", date: "2026-01-10" });
  });
});
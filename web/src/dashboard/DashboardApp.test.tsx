/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardApp } from "./DashboardApp";
import { MissingDataError } from "../data/source";
import type { DataSource, EvidenceResult, MapDocument, ReliabilityDocument, ReliabilityRow, Replay, SelectedProfile, TeamMapDocument, TeamSummary } from "../data/types";
import map from "../../fixtures/export/maps/testmap.json";
import roundOne from "../../fixtures/export/replays/testmap/game-1-1.json";
import roundTwo from "../../fixtures/export/replays/testmap/game-1-2.json";
import teamDocument from "../../fixtures/export/teams/t-def/testmap.json";
import teams from "../../fixtures/export/teams.json";

const storedValues = new Map<string, string>();

beforeEach(() => {
  storedValues.clear();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storedValues.get(key) ?? null,
      setItem: (key: string, value: string) => storedValues.set(key, value),
      removeItem: (key: string) => storedValues.delete(key),
      clear: () => storedValues.clear(),
    },
  });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("local notes endpoint is not running")));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
});

function fixtureSource(reliability: ReliabilityDocument | null = null, mapOverride?: MapDocument): DataSource {
  const document = teamDocument as TeamMapDocument;
  const teamList = teams as TeamSummary[];
  const mapDocument = mapOverride ?? (map as MapDocument);
  const matchingReplay = roundOne as Replay;
  const exceptionReplay = roundTwo as Replay;
  const selected: SelectedProfile = { document, combination: document.combinations["roster=all&period=all&patch=all"] };
  return {
    async getManifest() {
      return {
        schema_version: 2,
        mode: "full",
        maps: { testmap: { path: "maps/testmap.json", last_date: "2026-01-02" } },
        combinations: ["roster=all&period=all&patch=all"],
        filters: { roster: ["all", "current"], period: ["all", "6m", "3m"], patch: ["all", "latest"] },
        teams_path: "teams.json",
      };
    },
    async getReliability() { return reliability; },
    async getTeams() { return teamList; },
    async getMap() { return mapDocument; },
    async getProfile(): Promise<SelectedProfile> { return selected; },
  async getEvidence(_team, _map, _filters, pattern): Promise<EvidenceResult> {
      const evidence = selected.combination.evidence[pattern];
      const matched = new Set(evidence.matched);
      return {
        label: evidence.label,
        share: evidence.share,
        rounds: evidence.rounds.map((rowIndex) => ({ row: document.rows[rowIndex], matched: matched.has(rowIndex) })),
      };
    },
    async getReplay(_team, _map, _filters, _pattern, kind): Promise<Replay> {
      return kind === "matches" ? matchingReplay : exceptionReplay;
    },
    async getRoundReplay(_team, _map, _filters, _gameId, round): Promise<Replay> {
      return round === 1 ? matchingReplay : exceptionReplay;
    },
  };
}

function renderDashboard(source = fixtureSource()) {
  return render(<BrowserRouter><DashboardApp source={source} /></BrowserRouter>);
}

function whoLine() {
  return document.querySelector(".oh-who-line")?.textContent;
}

function validationRow(variant: string, verdict: ReliabilityRow["verdict"], value: number): ReliabilityRow {
  return {
    metric: "carrier",
    kind: "choice",
    variant,
    distinct_teams: 24,
    team_map_cases: 40,
    rounds_evaluated: 160,
    team_value: value,
    reference_value: 0.4,
    difference: value - 0.4,
    ci95: [value - 0.1, value + 0.1],
    verdict,
  };
}

describe("Proposal 3 coach dashboard", () => {
  it("finds an opponent, shows its maps and opens the coach briefing", async () => {
    renderDashboard();
    const search = await screen.findByRole("combobox", { name: "Opponent" });
    expect(screen.getByRole("heading", { name: "Who are you facing?" })).toBeTruthy();
    fireEvent.change(search, { target: { value: "invented" } });
    fireEvent.click(within(screen.getByRole("listbox", { name: "Opponents" })).getByRole("option", { name: /Invented Defenders/ }));
    expect(screen.getByRole("heading", { name: "Invented Defenders" })).toBeTruthy();
    expect(window.localStorage.getItem("ophunter-last-opponent")).toBe("t-def");
    const card = screen.getByRole("link", { name: /^Testmap: 2 of 2 defense rounds with an Operator, low sample/ });
    expect(card.textContent).toContain("Few Op rounds · open anyway");
    fireEvent.click(card);
    expect(await screen.findByRole("heading", { name: "A Main or A Site" })).toBeTruthy();
    expect(screen.getByText("THE CALL · DEFENSE")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "THREE READS FOR THE IGL" })).toBeTruthy();
    expect(screen.getByText("Past rounds, not a forecast.")).toBeTruthy();
    expect(screen.queryByText("PREPARE")).toBeNull();
    expect(document.querySelector(".oh-who-line .oh-reliability-tag")).toBeNull();
    expect(screen.getAllByText(/(Low|Medium|Solid) sample/).length).toBeGreaterThan(0);
  });

  it("lists opponents alphabetically, filters by name and supports the keyboard, without temporary skins", async () => {
    const [base] = teams as TeamSummary[];
    const catalogue: TeamSummary[] = [
      { ...base, team_id: "t-1", team_name: "Zeta Invented" },
      { ...base, team_id: "t-2", team_name: "alpha Invented" },
      { ...base, team_id: "t-2", team_name: "alpha Invented", map_name: "othermap", sample_level: "solid", operator_rounds: 30, defense_rounds: 90 },
      { ...base, team_id: "t-3", team_name: "Équipe Fictive" },
    ];
    renderDashboard({ ...fixtureSource(), async getTeams() { return catalogue; } });
    const search = await screen.findByRole("combobox", { name: "Opponent" });
    fireEvent.click(screen.getByRole("button", { name: "Open the opponent list" }));
    const names = () => within(screen.getByRole("listbox", { name: "Opponents" })).getAllByRole("option").map((option) => option.querySelector("strong")?.textContent);
    expect(names()).toEqual(["alpha Invented", "Équipe Fictive", "Zeta Invented"]);
    expect(screen.getByText("All opponents · 3")).toBeTruthy();
    fireEvent.change(search, { target: { value: "equipe" } });
    expect(names()).toEqual(["Équipe Fictive"]);
    fireEvent.change(search, { target: { value: "nobody" } });
    expect(screen.getByText(/No opponent matches “nobody”/)).toBeTruthy();
    fireEvent.change(search, { target: { value: "invented" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("heading", { name: "Zeta Invented" })).toBeTruthy();
    fireEvent.change(search, { target: { value: "alpha" } });
    fireEvent.keyDown(search, { key: "Enter" });
    const cards = within(screen.getByRole("list")).getAllByRole("link").map((card) => card.getAttribute("aria-label")?.split(":")[0]);
    expect(cards).toEqual(["Othermap", "Testmap"]);
    expect(screen.queryByRole("combobox", { name: /visual mode|skin/i })).toBeNull();
  });

  it("remembers the last opponent and dates the list without a separate staleness warning", async () => {
    window.localStorage.setItem("ophunter-last-opponent", "t-def");
    renderDashboard();
    expect(await screen.findByRole("heading", { name: "Invented Defenders" })).toBeTruthy();
    expect(screen.getByText("Last opponent you opened. Type or open the list to change it.")).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "Opponent" }) as HTMLInputElement).value).toBe("Invented Defenders");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-01T12:00:00Z"));
    cleanup();
    renderDashboard();
    await screen.findByRole("heading", { name: "Invented Defenders" });
    expect(screen.queryByText(/may not be the current team/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open the opponent list" }));
    expect(screen.getByText("14 mo ago").className).toContain("is-stale");
    vi.useRealTimers();
  });

  it("locks the sections on the landing page and keeps the pilot on its hidden backup route", async () => {
    renderDashboard();
    await screen.findByRole("combobox", { name: "Opponent" });
    expect(screen.queryByRole("link", { name: "IGL sheet" })).toBeNull();
    expect(screen.getByText("Pick an opponent and a map to open the sections")).toBeTruthy();

    cleanup();
    window.history.replaceState(null, "", "/?team=t-def&map=testmap");
    renderDashboard();
    await screen.findByRole("heading", { name: "Invented Defenders" });
    expect(screen.getByRole("link", { name: "IGL sheet" })).toBeTruthy();
    expect(screen.queryByText(/All rounds · All time/)).toBeNull();
    expect(screen.queryByText("Pick an opponent and a map to open the sections")).toBeNull();

    cleanup();
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard();
    await screen.findByRole("heading", { name: "A Main or A Site" });
    expect(screen.getByRole("link", { name: "IGL sheet" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Defensive setup|Validation/i })).toBeNull();
    expect(screen.getAllByRole("link", { name: "How we tested this" }).length).toBeGreaterThan(0);

    cleanup();
    window.history.replaceState(null, "", "/pilot");
    renderDashboard();
    expect(await screen.findByRole("heading", { name: "Know where the Operator opens." })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Pilot/i })).toBeNull();
  });

  it("leads with the zone, keeps the carrier on one line and changes only the zone with the phase", async () => {
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard();
    await screen.findByRole("heading", { level: 1, name: "A Main or A Site" });
    expect(whoLine()).toBe("WHOD1 2/2Jettin the current roster");
    expect(screen.getByText("Most seen at · tied, 1 of 2 rounds each")).toBeTruthy();
    expect(screen.getByText("THE CALL · DEFENSE")).toBeTruthy();
    expect(screen.getByText("Splits evenly between A Main and A Site.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See the 1 round in A Main" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "See the 1 round in A Site" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "A Main 1, A Site 1 of 2 rounds" })).toBeTruthy();
    expect(screen.queryByText(/MAP BY MAP/)).toBeNull();
    expect(screen.getByRole("heading", { name: "THREE READS FOR THE IGL" })).toBeTruthy();

    expect(screen.queryByText(/Holds its 0–20 s spot until 40 s in/)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "20–40 s" }));
    expect(await screen.findByText(/Holds its 0–20 s spot until 40 s in/)).toBeTruthy();
    expect(window.location.search).toContain("phase=20-40s");
    expect(whoLine()).toBe("WHOD1 2/2Jettin the current roster");

    expect(screen.getByText(/Low sample: fewer than 10 Operator rounds/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Current roster only" })).toBeNull();
  });

  it("never shows the mixed-patch warning, and hides the mixed-roster one when the current roster keeps the same rounds", async () => {
    const base = fixtureSource();
    const withWarning = (currentRounds: number, latestRounds = 1): DataSource => ({
      ...base,
      async getProfile() {
        const selected = await base.getProfile("t-def", "testmap", { roster: "all", period: "all", patch: "all" });
        const header = { ...selected.combination.profile.header, warnings: ["Mixed rosters: 7 players across the sample.", "Mixed major patches: 1, 2."] };
        const combination = { ...selected.combination, profile: { ...selected.combination.profile, header } };
        const currentKey = "roster=current&period=all&patch=all";
        const current = selected.document.combinations[currentKey];
        const currentHeader = { ...current.profile.header, defense_rounds: currentRounds };
        const latestKey = "roster=all&period=all&patch=latest";
        const latest = selected.document.combinations[latestKey];
        const latestHeader = { ...latest.profile.header, defense_rounds: latestRounds };
        const document = { ...selected.document, combinations: { ...selected.document.combinations, [currentKey]: { ...current, profile: { ...current.profile, header: currentHeader } }, [latestKey]: { ...latest, profile: { ...latest.profile, header: latestHeader } } } };
        return { document, combination };
      },
    });
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(withWarning(2));
    expect(await screen.findByRole("heading", { name: "A Main or A Site" })).toBeTruthy();
    expect(screen.queryByText(/Mixed major patches/)).toBeNull();
    expect(screen.queryByText(/Mixed rosters/)).toBeNull();
    expect(screen.getByText(/The Op never takes the first kill: 0 of 2/)).toBeTruthy();
    expect(screen.getByText(/Carrier dies first/)).toBeTruthy();

    cleanup();
    renderDashboard(withWarning(1));
    expect(await screen.findByText(/Mixed rosters: 7 players across the sample\./)).toBeTruthy();
    expect(screen.queryByText(/Mixed major patches/)).toBeNull();
  });

  it("closes the filters panel on an outside click or Escape", async () => {
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard();
    const summary = await screen.findByText("Filters · none");
    const details = summary.closest("details")!;
    fireEvent.click(summary);
    await waitFor(() => expect(details.open).toBe(true));
    expect((screen.getByRole("button", { name: "Reset filters" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(details.open).toBe(false));
    fireEvent.click(summary);
    await waitFor(() => expect(details.open).toBe(true));
    fireEvent.pointerDown(screen.getByRole("combobox", { name: "Roster filter" }));
    expect(details.open).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(details.open).toBe(false));
  });

  it("keeps the selected phase in the URL from Positions", async () => {
    window.history.replaceState(null, "", "/positions?team=t-def&map=testmap");
    renderDashboard();
    const phase = await screen.findByRole("tab", { name: "20–40 s" });
    fireEvent.click(phase);
    await waitFor(() => expect(window.location.search).toContain("phase=20-40s"));
    expect(phase.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/Dot = one round, where the carrier spent most of the phase/)).toBeTruthy();
  });

  it("splits positions by buy type with counts and disables empty splits", async () => {
    window.history.replaceState(null, "", "/positions?team=t-def&map=testmap");
    renderDashboard();
    const fullBuy = await screen.findByRole("button", { name: "Full buy 2" });
    expect((screen.getByRole("button", { name: "Eco 0" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(fullBuy);
    await waitFor(() => expect(window.location.search).toContain("buy=full"));
    expect(screen.getByText("Showing 2 of 2 rounds in this phase.")).toBeTruthy();
  });

  it("shows the selected spot's rounds on the map and match by match, and opens a round", async () => {
    window.history.replaceState(null, "", "/positions?team=t-def&map=testmap");
    renderDashboard();
    expect(await screen.findByRole("heading", { name: "MATCH BY MATCH · NEWEST FIRST" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Round \d+ vs /, hidden: false }).length).toBeGreaterThan(0);
    const spots = screen.getAllByRole("button", { pressed: true }).filter((button) => button.classList.contains("oh-spot-row"));
    expect(spots).toHaveLength(1);
    expect(screen.getByText(/On site or behind it\.|Outside the site, toward the attackers\./)).toBeTruthy();
    const squares = document.querySelectorAll(".oh-match-grid-cells button");
    expect(squares).toHaveLength(2);
    expect(document.querySelectorAll(".oh-match-grid-cells button.is-hit")).toHaveLength(1);
    expect(document.querySelectorAll(".oh-map-round-point")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Show all rounds/ }));
    await waitFor(() => expect(window.location.search).toContain("rounds=all"));
    expect(document.querySelectorAll(".oh-map-round-point")).toHaveLength(2);
    expect(document.querySelectorAll(".oh-map-round-point.is-dim")).toHaveLength(1);
    fireEvent.click(squares[0]);
    await waitFor(() => expect(window.location.pathname).toBe("/rounds"));
    expect(window.location.search).toContain("round=");
  });

  it("filters evidence matches and loads the selected replay", async () => {
    window.history.replaceState(null, "", "/rounds?team=t-def&map=testmap");
    renderDashboard();
    expect(await screen.findByText("All defensive rounds")).toBeTruthy();
    const firstRound = screen.getAllByRole("button").find((button) => button.textContent?.startsWith("R1 ·"));
    expect(firstRound).toBeTruthy();
    fireEvent.click(firstRound!);
    expect(await screen.findByRole("slider", { name: "Replay position" })).toBeTruthy();
    expect(screen.getByText("Op kill")).toBeTruthy();
  });

  it("loads a replay from a non-headline round", async () => {
    const source = fixtureSource();
    const replayRequest = vi.spyOn(source, "getRoundReplay");
    window.history.replaceState(null, "", "/rounds?team=t-def&map=testmap");
    renderDashboard(source);
    const secondRound = (await screen.findAllByRole("button", { name: /R2 ·/ }))[0];
    fireEvent.click(secondRound);
    expect(await screen.findByRole("slider", { name: "Replay position" })).toBeTruthy();
    expect(replayRequest).toHaveBeenCalledWith("t-def", "testmap", { roster: "all", period: "all", patch: "all" }, "game-1", 2);
  });

  it("applies period and patch filters and resets when a combination is missing", async () => {
    const source = fixtureSource();
    const profileRequest = vi.spyOn(source, "getProfile");
    profileRequest.mockImplementation(async (team, mapName, filters) => {
      if (filters.period === "3m" && filters.patch === "latest") throw new MissingDataError("No exported combination");
      return fixtureSource().getProfile(team, mapName, filters);
    });
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    fireEvent.change(await screen.findByRole("combobox", { name: "Period filter" }), { target: { value: "3m" } });
    await waitFor(() => expect(window.location.search).toContain("period=3m"));
    expect(profileRequest).toHaveBeenLastCalledWith("t-def", "testmap", { roster: "all", period: "3m", patch: "all" });
    fireEvent.change(screen.getByRole("combobox", { name: "Patch filter" }), { target: { value: "latest" } });
    await waitFor(() => expect(window.location.search).toContain("patch=latest"));
    fireEvent.click(await screen.findByRole("button", { name: "Reset filters" }));
    await waitFor(() => expect(window.location.search).not.toContain("period="));
    expect(window.location.search).not.toContain("patch=");
  });

  it("stores IGL notes locally when the development endpoint is unavailable", async () => {
    const clipboard = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: clipboard } });
    window.history.replaceState(null, "", "/igl-sheet?team=t-def&map=testmap");
    renderDashboard();
    expect(await screen.findByText(/^Expect D1 on the Op$/)).toBeTruthy();
    expect(screen.getAllByText("Not tested").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Copy as text" }));
    await waitFor(() => expect(clipboard).toHaveBeenCalled());
    expect(clipboard.mock.calls[0][0]).toMatch(/1\. Expect D1 on the Op — 2\/2 · 1 matches · On Jett/);
    expect(clipboard.mock.calls[0][0]).toMatch(/2\. Most often opens at A Main or A Site — 1\/2 .* tied, same figure for each/);
    expect(clipboard.mock.calls[0][0]).toMatch(/4\. After 40 s, most often at A Main or A Site — 1\/2/);
    expect(screen.getByText("Holds its opening spot until 40 s")).toBeTruthy();
    expect(await screen.findByRole("textbox", { name: "SIGNAL" })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(window.localStorage.getItem("ophunter-notes:t-def:testmap")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "SIGNAL" }), { target: { value: "Fake signal note" } });
    await waitFor(() => expect(window.localStorage.getItem("ophunter-notes:t-def:testmap")).toContain("Fake signal note"), { timeout: 2500 });
    expect(screen.getByRole("status").textContent).toContain("Saved in this browser only");
  });

  it("shows an explicit state when a selection has no Operator rounds", async () => {
    const source: DataSource = {
      ...fixtureSource(),
      async getProfile() {
        const selected = await fixtureSource().getProfile("t-def", "testmap", { roster: "all", period: "all", patch: "all" });
        const combination = {
          ...selected.combination,
          profile: {
            ...selected.combination.profile,
            header: { ...selected.combination.profile.header, operator_rounds: { ...selected.combination.profile.header.operator_rounds, count: 0 }, main_carrier: null },
          },
        };
        const document = { ...selected.document, rows: selected.document.rows.map((row) => ({ ...row, carrier: null })) };
        return { document, combination };
      },
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    expect(await screen.findByRole("heading", { name: "No Operator rounds in this sample" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Expect .* on the Op$/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "THREE READS FOR THE IGL" })).toBeNull();
    expect(screen.queryByText("Tends to repeat")).toBeNull();
  });

  it("uses base and roster reliability separately and hides the percentage below the test minimum", async () => {
    const reliability: ReliabilityDocument = {
      schema_version: 2,
      maps: [],
      constants: { minimum_training_rounds: 8 },
      results: [validationRow("base", "repeats", 0.67), validationRow("roster", "not_shown", 0.52)],
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(fixtureSource(reliability));
    await screen.findByText("only 2 Op rounds so far");
    expect(whoLine()).toContain("D1 2/2");
    expect(screen.queryByText("Tends to repeat")).toBeNull();
    expect(screen.queryByText(/67%/)).toBeNull();

    cleanup();
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap&roster=current");
    renderDashboard(fixtureSource(reliability));
    await screen.findByText("only 2 Op rounds so far");
    expect(screen.queryByText("History only")).toBeNull();
    expect(screen.queryByText(/52%/)).toBeNull();
  });

  it("lists tied carriers and the map-wide top Operator agents", async () => {
    const source = fixtureSource(null, {
      ...(map as MapDocument),
      operator_agents: [
        { agent: "jett", operator_rounds: 18, defense_rounds: 50, rate: 0.36 },
        { agent: "chamber", operator_rounds: 12, defense_rounds: 50, rate: 0.24 },
        { agent: "astra", operator_rounds: 8, defense_rounds: 50, rate: 0.16 },
      ],
    });
    const baseGetProfile = source.getProfile;
    source.getProfile = async (team, mapName, filters) => {
      const selected = await baseGetProfile(team, mapName, filters);
      const carrierName = selected.combination.profile.header.main_carrier!.name;
      const rows = selected.document.rows.map((row, index) => ({ ...row, carrier: index === 0 ? carrierName : "D2" }));
      return { ...selected, document: { ...selected.document, rows } };
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    expect(await screen.findByText("No fixed carrier")).toBeTruthy();
    expect(whoLine()).toBe("WHONo fixed carrierD1 and D2 lead with 1/2 each");
    expect(screen.getByText(/Jett, Chamber or Astra: the agents that carry the Op most on Testmap\./)).toBeTruthy();
  });

  it("keeps player names exactly as exported", async () => {
    const base = fixtureSource();
    const source: DataSource = {
      ...base,
      async getProfile(team, mapName, filters) {
        const selected = await base.getProfile(team, mapName, filters);
        const previous = selected.combination.profile.header.main_carrier!;
        const carrier = { ...previous, name: "vexa" };
        const header = { ...selected.combination.profile.header, main_carrier: carrier };
        const combination = { ...selected.combination, profile: { ...selected.combination.profile, header } };
        const rows = selected.document.rows.map((row) => ({ ...row, carrier: "vexa" }));
        return { ...selected, document: { ...selected.document, rows }, combination };
      },
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    expect((await screen.findByText("vexa")).className).toBe("oh-who-name");
    expect(screen.queryByText("Vexa")).toBeNull();
  });

  it("warns when the carrier is outside the dated roster and when roster data is unavailable", async () => {
    const base = fixtureSource();
    const source: DataSource = {
      ...base,
      async getProfile(team, mapName, filters) {
        const selected = await base.getProfile(team, mapName, filters);
        const currentKey = "roster=current&period=all&patch=all";
        const currentProfile = {
          ...selected.combination.profile,
          header: {
            ...selected.combination.profile.header,
            filters: {
              ...selected.combination.profile.header.filters,
              roster: { player_ids: ["someone-else"], names: ["Someone Else"], as_of: "2026-03-01", min_players: 5 },
            },
          },
        };
        const currentCombination = { ...selected.combination, profile: currentProfile };
        return {
          ...selected,
          document: {
            ...selected.document,
            current_roster_date: "2026-03-01",
            combinations: { ...selected.document.combinations, [currentKey]: currentCombination },
          },
        };
      },
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    await screen.findByText("not in the current roster");
    expect(whoLine()).toBe("WHOD1 2/2Jettnot in the current roster");

    cleanup();
    window.history.replaceState(null, "", "/igl-sheet?team=t-def&map=testmap");
    renderDashboard(source);
    expect(await screen.findByText("Past carrier: D1, not in the current roster")).toBeTruthy();
    expect(screen.getByText("MAIN CARRIER").parentElement?.textContent).toBe("MAIN CARRIERD1not in the current roster");

    cleanup();
    const noRoster: DataSource = {
      ...base,
      async getProfile(team, mapName, filters) {
        const selected = await base.getProfile(team, mapName, filters);
        const combinations = Object.fromEntries(Object.entries(selected.document.combinations).filter(([key]) => !key.startsWith("roster=current&")));
        return { ...selected, document: { ...selected.document, combinations, current_roster_date: null } };
      },
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(noRoster);
    await screen.findByRole("heading", { name: "A Main or A Site" });
    expect(screen.queryByText(/in the current roster/)).toBeNull();
  });

  it("says when an opening repeats one zone and keeps the level separate from reliability", async () => {
    const base = fixtureSource();
    const source: DataSource = {
      ...base,
      async getProfile(team, mapName, filters) {
        const selected = await base.getProfile(team, mapName, filters);
        const profile = selected.combination.profile;
        const firstPhase = profile.opening[0];
        const topZone = firstPhase.zones[0];
        const repeatedZone = { ...topZone, share: { ...topZone.share, count: 2, total: 2 } };
        const updatedProfile = {
          ...profile,
          opening: profile.opening.map((phase, index) => index === 0 ? { ...phase, zones: [repeatedZone] } : phase),
        };
        const document = { ...selected.document, rows: selected.document.rows.map((row) => ({ ...row, opening_zone: "A Main" })) };
        return {
          ...selected,
          document,
          combination: {
            ...selected.combination,
            profile: updatedProfile,
            positions: selected.combination.positions.map((position) => position.phase === "0-20s" ? { ...position, zone: "A Main" } : position),
          },
        };
      },
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    expect(await screen.findByRole("heading", { level: 1, name: "A Main" })).toBeTruthy();
    expect(screen.getByText("Always seen at · 2 of 2 rounds")).toBeTruthy();
    expect(screen.getAllByText("Not tested").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Low sample|Medium sample|Solid sample/).length).toBeGreaterThan(0);
  });

  it("puts a recent change of carrier first in the Briefing and the IGL sheet", async () => {
    const base = fixtureSource();
    let rosterNames = ["vexa", "D1"];
    const source: DataSource = {
      ...base,
      async getProfile(team, mapName, filters) {
        const selected = await base.getProfile(team, mapName, filters);
        const [first] = selected.document.rows;
        const rows = Array.from({ length: 12 }, (_, index) => ({ ...first, number: index + 1, agent: "yoru", carrier: index < 8 ? "kairo" : "vexa", game_id: `game-${index}`, date: `2026-01-${String(index + 1).padStart(2, "0")}` }));
        const all = rows.map((_, index) => index);
        const evidence = { ...selected.combination.evidence["header.operator_rounds"], rounds: all, matched: all };
        const { profile } = selected.combination;
        const header = { ...profile.header, operator_rounds: { ...profile.header.operator_rounds, count: 12, total: 12 } };
        const currentKey = "roster=current&period=all&patch=all";
        const current = selected.document.combinations[currentKey];
        const roster = { player_ids: ["p-vexa", "d1"], names: rosterNames, as_of: "2026-01-12", min_players: 4 };
        const combinations = { ...selected.document.combinations, [currentKey]: { ...current, profile: { ...current.profile, header: { ...current.profile.header, filters: { ...current.profile.header.filters, roster } } } } };
        return { document: { ...selected.document, rows, combinations }, combination: { ...selected.combination, profile: { ...profile, header }, evidence: { ...selected.combination.evidence, "header.operator_rounds": evidence } } };
      },
    };
    const reliability: ReliabilityDocument = { schema_version: 2, maps: [], constants: { minimum_training_rounds: 8 }, results: [validationRow("base", "repeats", 0.67)] };
    source.getReliability = async () => reliability;
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    await screen.findByText("THE CALL · DEFENSE");
    expect(whoLine()).toBe("WHOvexa 3/3 in the last 3 matches with the OpYoruOverall: kairo 8/12");
    expect(screen.queryByText("Tends to repeat")).toBeNull();

    cleanup();
    window.history.replaceState(null, "", "/igl-sheet?team=t-def&map=testmap");
    renderDashboard(source);
    expect(await screen.findByText("Op lately on vexa, earlier kairo")).toBeTruthy();
    expect(screen.getByText("MAIN CARRIER").parentElement?.textContent).toBe("MAIN CARRIERvexain the last 3 matches");

    cleanup();
    rosterNames = ["kairo", "D1"];
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    await screen.findByText("THE CALL · DEFENSE");
    expect(whoLine()).toBe("WHOkairo 8/12Jettin the current rosterLast 3 matches with the Op: vexa 3/3, not in the current roster");
    expect(screen.queryByText("Tends to repeat")).toBeNull();
  });

  it("says when a phase has no recorded position and keeps the carrier line", async () => {
    const base = fixtureSource();
    const source: DataSource = {
      ...base,
      async getProfile(team, mapName, filters) {
        const selected = await base.getProfile(team, mapName, filters);
        const profile = { ...selected.combination.profile, opening: selected.combination.profile.opening.map((phase, index) => index === 0 ? { ...phase, zones: [] } : phase) };
        return { ...selected, combination: { ...selected.combination, profile, positions: selected.combination.positions.filter((position) => position.phase !== "0-20s") } };
      },
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    expect(await screen.findByRole("heading", { level: 1, name: "No position data" })).toBeTruthy();
    expect(screen.getByText("No Operator position was recorded in this phase.")).toBeTruthy();
    expect(document.querySelector(".oh-call-label")).toBeNull();
    expect(whoLine()).toContain("D1 2/2");
  });

  it("keeps method accessible without an opponent and treats old exports as untested", async () => {
    window.history.replaceState(null, "", "/method");
    renderDashboard(fixtureSource());
    expect(await screen.findByRole("heading", { name: "How we tested this" })).toBeTruthy();
    expect(document.querySelector(".oh-method-untested")?.textContent).toContain("Not tested: Most frequent past carrier · Most common opening zone · 0–20 s");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("link", { name: "Method" })).toBeNull();
    expect(screen.getAllByRole("link", { name: "How we tested this" })[0].tabIndex).toBe(0);

    cleanup();
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    const legacyMap = { ...(map as MapDocument) };
    delete legacyMap.operator_agents;
    renderDashboard(fixtureSource(null, legacyMap));
    await screen.findByRole("heading", { name: "A Main or A Site" });
    expect(screen.queryByText(/At map start/)).toBeNull();
    expect(screen.getAllByText("Not tested").length).toBeGreaterThan(0);
  });

  it("shows one base row per tested reading and adds roster and agent comparisons for the carrier", async () => {
    const baseCarrier = {
      ...validationRow("base", "repeats", 0.67),
      agent_reference_value: 0.72,
      agent_difference: -0.2,
      agent_ci95: [-0.3, -0.1] as [number, number],
    };
    const rosterCarrier = validationRow("roster", "not_shown", 0.52);
    const fullBuy = { ...validationRow("base", "insufficient", 0.2), metric: "economy.type.full" };
    const recentFullBuy = { ...validationRow("recent", "repeats", 0.9), metric: "economy.type.full" };
    const reliability: ReliabilityDocument = {
      schema_version: 2,
      maps: [],
      constants: { minimum_training_rounds: 8 },
      results: [baseCarrier, rosterCarrier, fullBuy, recentFullBuy],
    };
    window.history.replaceState(null, "", "/method");
    renderDashboard(fixtureSource(reliability));
    await screen.findByRole("heading", { name: "How we tested this" });
    const rows = document.querySelectorAll(".oh-method-table tbody tr");
    expect(rows).toHaveLength(2);
    const carrierRow = screen.getByRole("row", { name: /Most frequent past carrier/ });
    expect(within(carrierRow).getByText(/Improved reference: 67% vs 40%/)).toBeTruthy();
    const carrierText = carrierRow.textContent ?? "";
    expect(within(carrierRow).getAllByText("Tends to repeat")).toHaveLength(2);
    expect(carrierText).toContain("Current roster:");
    expect(carrierText).toContain("History only");
    expect(carrierText).toContain("No consistent improvement: 52% vs 40%.");
    expect(carrierText).toContain("Agent rule:");
    expect(carrierText).toContain("Improved reference: 72% vs 40%.");
    expect(carrierText).toContain("24 teams · 40 team-map samples · 160 later Op rounds");
  });

  it("shows missing-profile and catalogue loading/error states", async () => {
    const missing: DataSource = { ...fixtureSource(), async getProfile() { throw new MissingDataError("No exported combination"); } };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap&roster=current");
    renderDashboard(missing);
    expect(await screen.findByRole("heading", { name: "No data for this selection" })).toBeTruthy();

    cleanup();
    const pending: DataSource = { ...fixtureSource(), getTeams: () => new Promise(() => undefined) };
    renderDashboard(pending);
    expect(screen.getByRole("heading", { name: "Loading scouting data" })).toBeTruthy();
    cleanup();
    const offline: DataSource = { ...fixtureSource(), async getTeams() { throw new Error("offline"); } };
    renderDashboard(offline);
    expect(await screen.findByRole("heading", { name: "Export unavailable" })).toBeTruthy();
  });

  it("explains the public demo, marks the rounds with a replay and points to them", async () => {
    const base = fixtureSource();
    const document = structuredClone(teamDocument) as TeamMapDocument;
    const combination = document.combinations["roster=all&period=all&patch=all"];
    combination.round_replays = { "game-1:2": "replays/testmap/game-1-2.json" };
    combination.replays = {};
    const demo: DataSource = {
      ...base,
      async getManifest() { return { ...await base.getManifest(), mode: "demo" as const, demo_replays: { testmap: 1 } }; },
      async getProfile() { return { document, combination }; },
    };
    renderDashboard(demo);
    expect((await screen.findByText("Public demo")).parentElement?.textContent).toContain("Invented Defenders on Testmap, with a few round replays on Testmap.");

    cleanup();
    const complete: DataSource = { ...demo, async getManifest() { return { ...await base.getManifest(), mode: "demo" as const, demo_replays: { testmap: 9999 } }; } };
    renderDashboard(complete);
    expect((await screen.findByText("Public demo")).parentElement?.textContent).toContain("Invented Defenders on Testmap, with the replay of every defensive round.");

    cleanup();
    window.history.replaceState(null, "", "/rounds?team=t-def&map=testmap&round=game-1%3A1");
    renderDashboard(demo);
    expect(await screen.findByText(/This replay is not part of the public demo/)).toBeTruthy();
    expect(screen.getAllByText("Replay")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "R2 vs Invented Attackers" }));
    expect(await screen.findByRole("slider", { name: "Replay position" })).toBeTruthy();

    cleanup();
    combination.evidence["other.pattern"] = { ...combination.evidence["opening.0-20s.zone.a-main"], rounds: [0], matched: [0] };
    window.history.replaceState(null, "", "/rounds?team=t-def&map=testmap&pattern=other.pattern");
    renderDashboard(demo);
    expect(await screen.findByText(/The public demo has no replays for these rounds/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "R2 vs Invented Attackers" }));
    expect(await screen.findByRole("slider", { name: "Replay position" })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get("pattern")).toBeNull();

    cleanup();
    combination.evidence["other.pattern"] = { ...combination.evidence["other.pattern"], rounds: [1], matched: [1] };
    window.history.replaceState(null, "", "/rounds?team=t-def&map=testmap&pattern=other.pattern");
    renderDashboard(demo);
    expect(await screen.findByText("Rounds here with a replay:")).toBeTruthy();
    expect(screen.queryByText(/The public demo has no replays/)).toBeNull();
    expect(screen.getByText("Select a round to view its replay.")).toBeTruthy();

    cleanup();
    combination.round_replays = { "game-1:1": "replays/testmap/game-1-1.json", "game-1:2": "replays/testmap/game-1-2.json" };
    combination.evidence["other.pattern"] = { ...combination.evidence["other.pattern"], rounds: [0, 1], matched: [1] };
    window.history.replaceState(null, "", "/rounds?team=t-def&map=testmap&pattern=other.pattern");
    renderDashboard(demo);
    await screen.findByText("Rounds here with a replay:");
    expect(screen.getAllByRole("button", { name: /· (fits|exception)$/ }).map((button) => button.textContent)).toEqual(["R2 vs Invented Attackers · fits", "R1 vs Invented Attackers · exception"]);

    cleanup();
    window.history.replaceState(null, "", "/briefing?team=t-other&map=testmap");
    renderDashboard(demo);
    expect(await screen.findByText("This opponent and map are not part of the public demo.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Choose another opponent" }).getAttribute("href")).toBe("/");
  });

  it("shows the full Riot fan-project notice on every page", async () => {
    renderDashboard(fixtureSource());
    const notice = await screen.findByRole("note", { name: "Legal notice" });
    expect(notice.textContent).toContain("“Legal Jibber Jabber” policy using assets owned by Riot Games");
    expect(notice.textContent).toContain("does not endorse or sponsor this project");
  });
});

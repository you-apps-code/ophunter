/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardApp } from "./DashboardApp";
import { MissingDataError } from "../data/source";
import type { DataSource, EvidenceResult, MapDocument, Replay, SelectedProfile, TeamMapDocument, TeamSummary } from "../data/types";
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

function fixtureSource(): DataSource {
  const document = teamDocument as TeamMapDocument;
  const teamList = teams as TeamSummary[];
  const mapDocument = map as MapDocument;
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
    expect(await screen.findByText("THEIR OPERATOR")).toBeTruthy();
    expect(screen.getByText("COACH READOUT")).toBeTruthy();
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
    await screen.findByText("THEIR OPERATOR");
    expect(screen.getByRole("link", { name: "IGL sheet" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Defensive setup|Replay overlay|Validation/i })).toBeNull();

    cleanup();
    window.history.replaceState(null, "", "/pilot");
    renderDashboard();
    expect(await screen.findByRole("heading", { name: "Know where the Operator opens." })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Pilot/i })).toBeNull();
  });

  it("leads the briefing with when the Op shows up and how its spots spread", async () => {
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard();
    expect(await screen.findByText("THEIR OPERATOR")).toBeTruthy();
    expect(screen.getByText("WHEN")).toBeTruthy();
    expect(screen.getByText(/Only on full buys:/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "A Main or A Site" })).toBeTruthy();
    expect(screen.getByText("Splits evenly between A Main and A Site: 1 of 2 Op rounds each.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See the 1 round in A Main" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "See the 1 round in A Site" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "A Main 1, A Site 1 of 2 rounds" })).toBeTruthy();
    expect(screen.queryByText(/MAP BY MAP/)).toBeNull();
    expect(screen.queryByText(/most recent of/)).toBeNull();
    expect(screen.getByText("The Op never takes the first kill: 0 of 2")).toBeTruthy();
    expect(screen.getAllByText(/Solid sample|Medium sample|Low sample/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("tab", { name: "20–40 s" }));
    expect(await screen.findByText("FROM 20 S IT IS")).toBeTruthy();
    expect(screen.getByText(/Holds its 0–20 s spot until 40 s in/)).toBeTruthy();
    expect(window.location.search).toContain("phase=20-40s");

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
    expect(await screen.findByText("THEIR OPERATOR")).toBeTruthy();
    expect(screen.queryByText(/Mixed major patches/)).toBeNull();
    expect(screen.queryByText(/Mixed rosters/)).toBeNull();
    expect(screen.getByRole("img", { name: "First kill with the Op 0, carrier dies first 0, something else 2 of 2 rounds" })).toBeTruthy();
    expect(screen.getByText("Something else")).toBeTruthy();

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
    window.history.replaceState(null, "", "/igl-sheet?team=t-def&map=testmap");
    renderDashboard();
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
        return { ...selected, combination };
      },
    };
    window.history.replaceState(null, "", "/briefing?team=t-def&map=testmap");
    renderDashboard(source);
    expect(await screen.findByRole("heading", { name: "No Operator rounds in this sample" })).toBeTruthy();
    expect(screen.queryByText("THEIR OPERATOR")).toBeNull();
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
});
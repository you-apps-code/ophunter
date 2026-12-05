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
  it("shows coverage and opens the coach briefing for a selected opponent", async () => {
    renderDashboard();
    expect(await screen.findByRole("heading", { name: "Map coverage" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Landing opponent" }), { target: { value: "t-def" } });
    fireEvent.click(screen.getByRole("button", { name: "Open briefing" }));
    expect(await screen.findByText("THEIR OPERATOR")).toBeTruthy();
    expect(screen.getByText("COACH READOUT")).toBeTruthy();
    expect(screen.getAllByText(/(Low|Medium|Solid) sample/).length).toBeGreaterThan(0);
  });

  it("keeps opponent and map options alphabetically ordered without temporary skins", async () => {
    const [base] = teams as TeamSummary[];
    const unordered: TeamSummary[] = [
      { ...base, team_id: "t-1", team_name: "Zeta Invented" },
      { ...base, team_id: "t-2", team_name: "alpha Invented" },
      { ...base, team_id: "t-3", team_name: "Made Up Squad", map_name: "othermap" },
      { ...base, team_id: "t-4", team_name: "Mock Five" },
      { ...base, team_id: "t-5", team_name: "Fictional Club", map_name: "Anothermap" },
    ];
    window.history.replaceState(null, "", "/?map=testmap");
    renderDashboard({ ...fixtureSource(), async getTeams() { return unordered; } });
    await screen.findByRole("heading", { name: "Map coverage" });
    const options = (name: string) => within(screen.getByRole("combobox", { name })).getAllByRole("option").map((option) => option.textContent);
    expect(options("Landing opponent")).toEqual(["Choose a team", "alpha Invented", "Mock Five", "Zeta Invented"]);
    expect(options("Landing map")).toEqual(["Anothermap", "othermap", "testmap"]);
    expect(screen.queryByRole("combobox", { name: /visual mode|skin/i })).toBeNull();
  });

  it("shows only implemented sections and keeps the pilot on its hidden backup route", async () => {
    renderDashboard();
    await screen.findByRole("heading", { name: "Map coverage" });
    expect(screen.getByRole("link", { name: "IGL sheet" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Defensive setup|Replay overlay|Validation/i })).toBeNull();

    cleanup();
    window.history.replaceState(null, "", "/pilot");
    renderDashboard();
    expect(await screen.findByRole("heading", { name: "Know where the Operator opens." })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Pilot/i })).toBeNull();
  });

  it("keeps the selected phase in the URL from Positions", async () => {
    window.history.replaceState(null, "", "/positions?team=t-def&map=testmap");
    renderDashboard();
    const phase = await screen.findByRole("tab", { name: "20–40 s" });
    fireEvent.click(phase);
    await waitFor(() => expect(window.location.search).toContain("phase=20-40s"));
    expect(phase.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/one round's most-held carrier position/)).toBeTruthy();
  });

  it("filters 0–20 second positions by buy type", async () => {
    window.history.replaceState(null, "", "/positions?team=t-def&map=testmap");
    renderDashboard();
    fireEvent.click(await screen.findByRole("button", { name: "Full buy" }));
    await waitFor(() => expect(window.location.search).toContain("buy=full"));
    expect(screen.getByText(/Showing \d+ of \d+ positioned rounds in this phase/)).toBeTruthy();
  });

  it("filters later-phase positions by buy type and renders per-round dots", async () => {
    window.history.replaceState(null, "", "/positions?team=t-def&map=testmap");
    renderDashboard();
    fireEvent.click(await screen.findByRole("tab", { name: "20–40 s" }));
    fireEvent.click(screen.getByRole("button", { name: "Full buy" }));
    await waitFor(() => expect(window.location.search).toContain("phase=20-40s"));
    expect(window.location.search).toContain("buy=full");
    expect(screen.getByRole("img", { name: /Round 1 position where the carrier spent most time/ })).toBeTruthy();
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
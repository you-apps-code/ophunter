/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PilotApp } from "./PilotApp";
import { MissingDataError } from "../data/source";
import type {
  DataSource,
  EvidenceResult,
  MapDocument,
  Replay,
  SelectedProfile,
  TeamMapDocument,
  TeamSummary,
} from "../data/types";
import map from "../../fixtures/export/maps/testmap.json";
import roundOne from "../../fixtures/export/replays/testmap/game-1-1.json";
import roundTwo from "../../fixtures/export/replays/testmap/game-1-2.json";
import teamDocument from "../../fixtures/export/teams/t-def/testmap.json";
import teams from "../../fixtures/export/teams.json";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

function fixtureSource(): DataSource {
  const document = teamDocument as TeamMapDocument;
  const teamList = teams as TeamSummary[];
  const mapDocument = map as MapDocument;
  const matches = roundOne as Replay;
  const exception = roundTwo as Replay;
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
    async getReliability() { return null; },
    async getTeams() {
      return teamList;
    },
    async getMap() {
      return mapDocument;
    },
    async getProfile(): Promise<SelectedProfile> {
      return { document, combination: document.combinations["roster=all&period=all&patch=all"] };
    },
    async getEvidence(_team, _map, _filters, pattern): Promise<EvidenceResult> {
      const evidence = document.combinations["roster=all&period=all&patch=all"].evidence[pattern];
      const matched = new Set(evidence.matched);
      return {
        label: evidence.label,
        share: evidence.share,
        rounds: evidence.rounds.map((index) => ({
          row: document.rows[index],
          matched: matched.has(index),
        })),
      };
    },
    async getReplay(_team, _map, _filters, _pattern, kind): Promise<Replay> {
      return kind === "matches" ? matches : exception;
    },
    async getRoundReplay(_team, _map, _filters, _gameId, round): Promise<Replay> {
      return round === 1 ? matches : exception;
    },
  };
}

describe("pilot profile screen", () => {
  it("starts without a selected opponent until the coach picks one", async () => {
    render(<PilotApp source={fixtureSource()} />);

    expect(await screen.findByRole("heading", { name: "Choose an opponent" })).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "Opponent" }) as HTMLSelectElement).value).toBe("");
    expect(window.location.search).not.toContain("team=");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows the quick read and lets a keyboard-operable control open the exception replay", async () => {
    render(<PilotApp source={fixtureSource()} />);

    fireEvent.change(await screen.findByRole("combobox", { name: "Opponent" }), { target: { value: "t-def" } });
    expect(window.location.search).toContain("team=t-def");
    expect(await screen.findByRole("heading", { name: "Operator opens from A Main most often" })).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review an exception (1)" }));
    expect(await screen.findByRole("heading", { name: "series-1 · Round 2" })).toBeTruthy();
    expect(window.location.search).toContain("round=exceptions%3A0");
  });

  it("shows an explicit empty state when an export lacks the selected profile", async () => {
    const source = fixtureSource();
    const emptySource: DataSource = {
      ...source,
      async getProfile() {
        throw new MissingDataError("No exported combination for roster=current");
      },
    };
    window.history.replaceState(null, "", "/?team=t-def&roster=current");
    render(<PilotApp source={emptySource} />);
    expect(await screen.findByRole("heading", { name: "No data for this selection" })).toBeTruthy();
  });

  it("announces loading and network error states", async () => {
    const pendingSource: DataSource = {
      ...fixtureSource(),
      getManifest: () => new Promise(() => {}),
      getTeams: () => new Promise(() => {}),
    };
    const pending = render(<PilotApp source={pendingSource} />);
    expect(screen.getByText("Loading opponent scouting data…")).toBeTruthy();
    pending.unmount();

    const errorSource: DataSource = {
      ...fixtureSource(),
      async getManifest() {
        throw new Error("offline");
      },
    };
    render(<PilotApp source={errorSource} />);
    expect(await screen.findByRole("heading", { name: "Could not load the export" })).toBeTruthy();
  });
});
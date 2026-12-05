import { useEffect, useMemo, useState } from "react";
import { Minimap } from "../components/Minimap";
import { ReplayPlayer } from "../components/ReplayPlayer";
import {
  dataSource,
  MissingDataError,
} from "../data/source";
import type {
  DataSource,
  EvidenceResult,
  MapDocument,
  Profile,
  ReplayReferences,
  Replay,
  RosterFilter,
  SelectedProfile,
  TeamSummary,
} from "../data/types";
import "./pilot.css";

interface ScreenState {
  team: string;
  map: string;
  roster: RosterFilter;
  phase: string;
  round: string;
}

interface ProfileView {
  selected: SelectedProfile;
  map: MapDocument;
  evidence: EvidenceResult | null;
}

type ViewState =
  | { kind: "loading" }
  | { kind: "empty"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; view: ProfileView };

function fromUrl(): ScreenState {
  const params = new URLSearchParams(window.location.search);
  return {
    team: params.get("team") ?? "",
    map: params.get("map") ?? "",
    roster: params.get("roster") === "current" ? "current" : "all",
    phase: params.get("phase") ?? "0-20s",
    round: params.get("round") ?? "matches:0",
  };
}

function writeUrl(state: ScreenState): void {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(state)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
}

function ratio(count: number, total: number): string {
  return `${count}/${total}`;
}

function FirstKillPanel({ profile }: { profile: Profile }) {
  const operatorKill = profile.first_kill.operator_kill;
  const carrierDiesFirst = profile.first_kill.carrier_dies_first;
  return (
    <section className="first-kill-panel" aria-labelledby="first-kill-title">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">P2 · First kill</p>
          <h2 id="first-kill-title">What happens first?</h2>
        </div>
      </div>
      <div className="kill-metrics">
        <article>
          <span className="metric-label">Operator gets first kill</span>
          <strong>{ratio(operatorKill.count, operatorKill.total)}</strong>
          <span>{operatorKill.matches} matches · {operatorKill.level} sample</span>
        </article>
        <article>
          <span className="metric-label">Operator carrier dies first</span>
          <strong>{ratio(carrierDiesFirst.count, carrierDiesFirst.total)}</strong>
          <span>{carrierDiesFirst.matches} matches · {carrierDiesFirst.level} sample</span>
        </article>
      </div>
    </section>
  );
}

function EvidenceList({ evidence }: { evidence: EvidenceResult }) {
  const latest = [...evidence.rounds].sort((a, b) => b.row.date.localeCompare(a.row.date)).slice(0, 8);
  return (
    <section className="evidence-panel" aria-labelledby="evidence-title">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Evidence · {evidence.share.pattern}</p>
          <h2 id="evidence-title">Rounds behind the pattern</h2>
        </div>
        <span className={`sample-badge sample-${evidence.share.level}`}>
          {evidence.share.count}/{evidence.share.total} rounds · {evidence.share.matches} matches
        </span>
      </div>
      <p className="evidence-description">{evidence.label}</p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr><th>Date</th><th>Round</th><th>Opponent</th><th>Opening zone</th><th>Evidence</th></tr>
          </thead>
          <tbody>
            {latest.map(({ row, matched }) => (
              <tr key={`${row.game_id}-${row.number}`}>
                <td>{row.date}</td>
                <td>{row.number}</td>
                <td>{row.rival}</td>
                <td>{row.opening_zone ?? "—"}</td>
                <td><span className={matched ? "match-tag" : "exception-tag"}>{matched ? "Match" : "Exception"}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="table-footnote">Showing {latest.length} of {evidence.rounds.length} rounds; replay examples are available below.</p>
    </section>
  );
}

function ReplayExamples({
  profile,
  state,
  onChoose,
}: {
  profile: SelectedProfile;
  state: ScreenState;
  onChoose(round: string): void;
}) {
  const pattern = profile.combination.headline.pattern;
  const references = pattern ? profile.combination.replays[pattern] : undefined;
  const requestedKind = state.round.startsWith("exceptions:") ? "exceptions" : "matches";
  const selectedKind = references?.[requestedKind].length
    ? requestedKind
    : references?.matches.length
      ? "matches"
      : "exceptions";
  return (
    <div className="replay-examples" aria-label="Choose an example replay">
      <button
        aria-pressed={selectedKind === "matches"}
        className="button"
        disabled={!references?.matches.length}
        onClick={() => onChoose("matches:0")}
        type="button"
      >
        Review a matching round {references?.matches.length ? `(${references.matches.length})` : "—"}
      </button>
      <button
        aria-pressed={selectedKind === "exceptions"}
        className="button"
        disabled={!references?.exceptions.length}
        onClick={() => onChoose("exceptions:0")}
        type="button"
      >
        Review an exception {references?.exceptions.length ? `(${references.exceptions.length})` : "—"}
      </button>
    </div>
  );
}

export function PilotApp({ source = dataSource }: { source?: DataSource }) {
  const [screen, setScreen] = useState(fromUrl);
  const [teams, setTeams] = useState<TeamSummary[] | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [viewState, setViewState] = useState<ViewState>({ kind: "loading" });
  const [replay, setReplay] = useState<Replay | null>(null);
  const [replayState, setReplayState] = useState<"idle" | "loading" | "error">("idle");
  const [reloadVersion, setReloadVersion] = useState(0);

  const maps = useMemo(() => [...new Set((teams ?? []).map((team) => team.map_name))].sort(), [teams]);
  const teamOptions = useMemo(
    () => (teams ?? []).filter((team) => team.map_name === screen.map),
    [screen.map, teams],
  );

  function updateScreen(change: Partial<ScreenState>): void {
    setScreen((current) => {
      const next = { ...current, ...change };
      writeUrl(next);
      return next;
    });
  }

  useEffect(() => {
    const handlePopState = () => setScreen(fromUrl());
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([source.getManifest(), source.getTeams()])
      .then(([, exportedTeams]) => {
        if (!active) return;
        const availableTeams = [...exportedTeams].sort((a, b) =>
          a.team_name.localeCompare(b.team_name, undefined, { sensitivity: "base", numeric: true }),
        );
        setTeams(availableTeams);
        if (availableTeams.length === 0) return;
        setScreen((current) => {
          const desiredMap = availableTeams.some((team) => team.map_name === current.map)
            ? current.map
            : availableTeams[0].map_name;
          const knownTeam = availableTeams.some(
            (team) => team.map_name === desiredMap && team.team_id === current.team,
          );
          const next = { ...current, map: desiredMap, team: knownTeam ? current.team : "" };
          writeUrl(next);
          return next;
        });
      })
      .catch((error: unknown) => {
        if (active) setCatalogError(error instanceof Error ? error.message : "Could not load the export.");
      });
    return () => { active = false; };
  }, [source]);

  useEffect(() => {
    if (!teams || !screen.team || !screen.map) return;
    let active = true;
    setViewState({ kind: "loading" });
    const filters = { roster: screen.roster };
    source.getProfile(screen.team, screen.map, filters)
      .then(async (selected) => {
        const [map, evidence] = await Promise.all([
          source.getMap(screen.map),
          selected.combination.headline.pattern
            ? source.getEvidence(screen.team, screen.map, filters, selected.combination.headline.pattern)
            : Promise.resolve(null),
        ]);
        if (active) setViewState({ kind: "ready", view: { selected, map, evidence } });
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof MissingDataError) setViewState({ kind: "empty", message: error.message });
        else setViewState({ kind: "error", message: error instanceof Error ? error.message : "Could not load this profile." });
      });
    return () => { active = false; };
  }, [reloadVersion, screen.map, screen.roster, screen.team, source, teams]);

  const selected = viewState.kind === "ready" ? viewState.view.selected : null;
  const headlinePattern = selected?.combination.headline.pattern ?? null;
  useEffect(() => {
    if (!selected || !headlinePattern) {
      setReplay(null);
      setReplayState("idle");
      return;
    }
    const [requestedKind, requestedIndex] = screen.round.split(":");
    let kind: keyof ReplayReferences = requestedKind === "exceptions" ? "exceptions" : "matches";
    let index = Number(requestedIndex) || 0;
    const references = selected.combination.replays[headlinePattern];
    if (!references?.[kind][index]?.length) {
      kind = references?.matches.length ? "matches" : "exceptions";
      index = 0;
    }
    if (!references?.[kind].length) {
      setReplay(null);
      setReplayState("idle");
      return;
    }
    let active = true;
    setReplayState("loading");
    source.getReplay(screen.team, screen.map, { roster: screen.roster }, headlinePattern, kind, index)
      .then((value) => {
        if (active) {
          setReplay(value);
          setReplayState("idle");
        }
      })
      .catch(() => {
        if (active) {
          setReplay(null);
          setReplayState("error");
        }
      });
    return () => { active = false; };
  }, [headlinePattern, screen.map, screen.round, screen.roster, screen.team, selected, source]);

  function selectMap(map: string): void {
    const keepsTeam = (teams ?? []).some((item) => item.map_name === map && item.team_id === screen.team);
    updateScreen({ map, team: keepsTeam ? screen.team : "" });
  }

  if (!teams && !catalogError) {
    return <main className="pilot-root state-panel" aria-live="polite">Loading opponent scouting data…</main>;
  }
  if (catalogError) {
    return <main className="pilot-root state-panel state-error" role="alert"><h1>Could not load the export</h1><p>{catalogError}</p></main>;
  }
  if (!teams?.length) {
    return <main className="pilot-root state-panel"><h1>No exported scouting profiles</h1><p>Export a local profile with <code>ophunter export --full</code> and reload.</p></main>;
  }

  return (
    <main className="pilot-root app-shell">
      <header className="site-header">
        <a className="wordmark" href="/" aria-label="OpHunter home">OP<span>H</span>UNTER</a>
        <p>Pre-match Operator scouting</p>
      </header>
      <section className="hero">
        <div>
          <p className="eyebrow">Opponent profile · Defense</p>
          <h1>Know where the Operator opens.</h1>
          <p className="hero-description">A map-first read of the opponent’s defensive habits, with the sample and rounds behind every pattern.</p>
        </div>
        <div className="filters" aria-label="Profile filters">
          <label>Opponent
            <select aria-label="Opponent" onChange={(event) => updateScreen({ team: event.target.value })} value={screen.team}>
              <option value="">Choose an opponent…</option>
              {teamOptions.map((team) => <option key={team.team_id} value={team.team_id}>{team.team_name}</option>)}
            </select>
          </label>
          <label>Map
            <select aria-label="Map" onChange={(event) => selectMap(event.target.value)} value={screen.map}>
              {maps.map((map) => <option key={map} value={map}>{map}</option>)}
            </select>
          </label>
          <label>Roster
            <select aria-label="Roster filter" onChange={(event) => updateScreen({ roster: event.target.value as RosterFilter })} value={screen.roster}>
              <option value="all">All rounds</option>
              <option value="current">Current roster</option>
            </select>
          </label>
        </div>
      </section>

      {!screen.team && (
        <section className="state-panel" aria-live="polite">
          <h2>Choose an opponent</h2>
          <p>Pick a team and a map to see where their Operator opens, what happens on first contact and the rounds behind it.</p>
        </section>
      )}
      {screen.team && viewState.kind === "loading" && <section className="state-panel" aria-live="polite">Loading profile…</section>}
      {screen.team && viewState.kind === "error" && (
        <section className="state-panel state-error" role="alert">
          <h2>Could not load this profile</h2><p>{viewState.message}</p>
          <button className="button" onClick={() => setReloadVersion((version) => version + 1)} type="button">Retry</button>
        </section>
      )}
      {screen.team && viewState.kind === "empty" && (
        <section className="state-panel" aria-live="polite">
          <h2>No data for this selection</h2>
          <p>{viewState.message}. Try all rounds or choose an opponent and map with a larger sample.</p>
        </section>
      )}
      {screen.team && viewState.kind === "ready" && (
        <ProfileScreen
          onChooseRound={(round) => updateScreen({ round })}
          onSelectPhase={(phase) => updateScreen({ phase })}
          replay={replay}
          replayState={replayState}
          screen={screen}
          view={viewState.view}
        />
      )}
      <footer className="site-footer">A fan-made scouting project. Not endorsed by Riot Games, Cloud9, or GRID.</footer>
    </main>
  );
}

function ProfileScreen({
  view,
  screen,
  replay,
  replayState,
  onSelectPhase,
  onChooseRound,
}: {
  view: ProfileView;
  screen: ScreenState;
  replay: Replay | null;
  replayState: "idle" | "loading" | "error";
  onSelectPhase(phase: string): void;
  onChooseRound(round: string): void;
}) {
  const { profile } = view.selected.combination;
  const headline = view.selected.combination.headline;
  return (
    <>
      <section className="sample-strip" aria-label="Profile sample">
        <div><span className="metric-label">Defensive sample</span><strong>{profile.header.defense_rounds} rounds</strong></div>
        <div><span className="metric-label">Operator rounds</span><strong>{profile.header.operator_rounds.count}/{profile.header.operator_rounds.total}</strong></div>
        <div><span className="metric-label">Matches</span><strong>{profile.header.matches}</strong></div>
        <div><span className="metric-label">Sample level</span><strong className={`sample-text sample-${profile.header.level}`}>{profile.header.level}</strong></div>
        <div><span className="metric-label">Corpus dates</span><strong>{profile.header.first_date ?? "—"} – {profile.header.last_date ?? "—"}</strong></div>
      </section>
      {profile.header.warnings.length > 0 && (
        <details className="data-notes">
          <summary>Data notes ({profile.header.warnings.length})</summary>
          <ul>{profile.header.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </details>
      )}
      <section className="headline-card" aria-labelledby="headline-title">
        <div>
          <p className="eyebrow">The quick read</p>
          <h2 id="headline-title">{headline.text}</h2>
        </div>
        <p className="headline-sample">
          {headline.count}/{headline.total} rounds · {headline.matches} matches · <span className={`sample-text sample-${headline.level}`}>{headline.level} sample</span>
        </p>
      </section>
      <div className="content-grid">
        <Minimap
          map={view.map}
          onSelectPhase={onSelectPhase}
          opening={profile.opening}
          selectedPhase={screen.phase}
        />
        <FirstKillPanel profile={profile} />
      </div>
      {view.evidence && <EvidenceList evidence={view.evidence} />}
      {headline.pattern && (
        <section className="replay-section" aria-labelledby="replay-section-title">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Check the evidence</p>
              <h2 id="replay-section-title">Two rounds, one pattern</h2>
            </div>
            <span className="map-caption">A match and an exception</span>
          </div>
          <ReplayExamples profile={view.selected} state={screen} onChoose={onChooseRound} />
          {replayState === "loading" && <p className="state-inline" aria-live="polite">Loading replay…</p>}
          {replayState === "error" && <p className="state-inline state-error" role="alert">This replay is not available in the export.</p>}
          {replay && <ReplayPlayer map={view.map} replay={replay} />}
          {!replay && replayState === "idle" && <p className="state-inline">No replay example is available for this pattern.</p>}
        </section>
      )}
    </>
  );
}
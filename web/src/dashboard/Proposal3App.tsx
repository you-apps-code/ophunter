import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Link, NavLink, Outlet, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router";
import { dataSource } from "../data/source";
import { combinationRows, mapCrop, phaseRows, recencyByMap, recentHalf, spotList, sumRecency, zoneCall, zoneRounds, zonesWithOther } from "../data/insights";
import type { MapRecency, PhaseRound, Spot, SpotList, ZoneCall } from "../data/insights";
import type { RecencyMetric } from "../data/insights";
import { loadNotes, saveNotes } from "../data/notes";
import { filterOpponents, monthsSince, opponentOptions, STALE_MONTHS } from "../data/opponents";
import type { OpponentOption } from "../data/opponents";
import { agentRuleLabel, carrierCall, carrierPhrase, carrierTies, currentRosterNames, formatPercent, labelForVerdict, RECENT_CARRIER_MATCHES, readingReliability, recentCarrier, rosterStatus } from "../data/reliability";
import type { CarrierCall, ReliabilityLabel, ReadingKey } from "../data/reliability";
import type { Carrier, CoachNotes, DataSource, MapDocument, PeriodFilter, PatchFilter, Profile, ProfileFilters, ProfilePosition, ReliabilityDocument, ReliabilityRow, Replay, RoundRow, RosterFilter, SelectedProfile, Share, TeamSummary } from "../data/types";
import { combinationKey, replayRoundKey, replayRoundKeys } from "../data/types";
import { DashboardReplayPlayer } from "./components/DashboardReplayPlayer";
import { useMinimapBounds } from "./components/useMinimapBounds";
import { dashboardSections } from "./sections";

const PilotApp = lazy(() => import("../pilot/PilotApp").then(({ PilotApp: Component }) => ({ default: Component })));

type ProfileState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "empty"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; selected: SelectedProfile; map: MapDocument };

interface DashboardContextValue {
  source: DataSource;
  /** The public demo: a few allowlisted teams, maps and replays instead of the full local export. */
  demo: boolean;
  /** Where the demo has replays, for example "Haven" or "12 maps"; empty when it has none. */
  demoReplays: string;
  /** The demo has the replay of every defensive round of its teams. */
  demoReplaysComplete: boolean;
  reliability: ReliabilityDocument | null;
  teams: TeamSummary[];
  maps: string[];
  teamId: string;
  mapName: string;
  roster: RosterFilter;
  period: PeriodFilter;
  patch: PatchFilter;
  profileFilters: ProfileFilters;
  team?: TeamSummary;
  search: URLSearchParams;
  profileState: ProfileState;
  updateQuery(name: string, value: string): void;
  updateQueries(values: Record<string, string>): void;
  chooseMap(mapName: string): void;
  href(path: string, values?: Record<string, string | undefined>): string;
  openRound(row: RoundRow, pattern?: string): void;
}

const DashboardContext = createContext<DashboardContextValue | null>(null);
const alphabetical = new Intl.Collator("en", { sensitivity: "base" });
const phaseLabels: Record<string, string> = { "0-20s": "0–20 s", "20-40s": "20–40 s", "40s-plant": "40 s → plant", "post-plant": "After plant" };
const resultLabels: Record<string, string> = { operator_kill: "Op first kill", carrier_dies_first: "Carrier dies first", other: "Other first kill" };
const buyLabels: Record<string, string> = { full: "full buys", force: "force", eco: "eco", pistol: "pistol" };

function useDashboard(): DashboardContextValue {
  const value = useContext(DashboardContext);
  if (!value) throw new Error("Dashboard page rendered outside its layout");
  return value;
}


export function Proposal3App({ source = dataSource }: { source?: DataSource }) {
  return <Routes>
    <Route element={<DashboardLayout source={source} />}>
      <Route index element={<LandingPage />} />
      <Route path="briefing" element={<BriefingPage />} />
      <Route path="method" element={<MethodPage />} />
      <Route path="positions" element={<PositionsPage />} />
      <Route path="first-contact" element={<FirstContactPage />} />
      <Route path="economy" element={<EconomyPage />} />
      <Route path="rounds" element={<RoundsPage />} />
      <Route path="igl-sheet" element={<IGLSheetPage />} />
      <Route path="*" element={<StateMessage title="Section not found" message="Choose a scouting section from the navigation." />} />
    </Route>
    <Route path="pilot" element={<Suspense fallback={<div className="pilot-root pilot-loading">Loading pilot…</div>}><PilotApp source={source} /></Suspense>} />
  </Routes>;
}

function DashboardLayout({ source }: { source: DataSource }) {
  const [query, setQuery] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const onLanding = location.pathname === "/";
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [reliability, setReliability] = useState<ReliabilityDocument | null>(null);
  const [demo, setDemo] = useState(false);
  const [demoReplays, setDemoReplays] = useState("");
  const [demoReplaysComplete, setDemoReplaysComplete] = useState(false);
  const [catalog, setCatalog] = useState<"loading" | "ready" | "error">("loading");
  const [profileState, setProfileState] = useState<ProfileState>({ kind: "idle" });
  const [retry, setRetry] = useState(0);
  const teamId = query.get("team") ?? "";
  const mapName = query.get("map") ?? "";
  const roster: RosterFilter = query.get("roster") === "current" ? "current" : "all";
  const period: PeriodFilter = query.get("period") === "3m" || query.get("period") === "6m" ? query.get("period") as PeriodFilter : "all";
  const patch: PatchFilter = query.get("patch") === "latest" ? "latest" : "all";
  const profileFilters = useMemo<ProfileFilters>(() => ({ roster, period, patch }), [patch, period, roster]);
  const maps = useMemo(() => [...new Set(teams.map((team) => team.map_name))].sort(alphabetical.compare), [teams]);
  const activeMap = mapName || maps[0] || "";
  const team = teams.find((item) => item.team_id === teamId && item.map_name === activeMap);

  useEffect(() => {
    let active = true;
    setCatalog("loading");
    Promise.all([source.getManifest(), source.getTeams()]).then(([manifest, items]) => {
      if (active) { setDemo(manifest.mode === "demo"); const replayMaps = Object.keys(manifest.demo_replays ?? {}); setDemoReplays(replayMaps.length > 3 ? `${replayMaps.length} maps` : replayMaps.map(mapLabel).join(", ")); setDemoReplaysComplete(replayMaps.length > 0 && Object.values(manifest.demo_replays ?? {}).reduce((sum, count) => sum + count, 0) >= items.reduce((sum, item) => sum + item.defense_rounds, 0)); setTeams(items); setCatalog("ready"); }
    }).catch(() => { if (active) setCatalog("error"); });
    return () => { active = false; };
  }, [retry, source]);

  useEffect(() => {
    let active = true;
    source.getReliability().then((result) => {
      if (active) setReliability(result);
    }).catch(() => {
      if (active) setReliability(null);
    });
    return () => { active = false; };
  }, [retry, source]);

  useEffect(() => {
    if (catalog !== "ready" || !teamId || onLanding) { setProfileState({ kind: "idle" }); return; }
    if (!team) { setProfileState({ kind: "empty", message: demo ? "This opponent and map are not part of the public demo." : "No profile for this opponent and map." }); return; }
    let active = true;
    setProfileState({ kind: "loading" });
    Promise.all([source.getProfile(teamId, activeMap, profileFilters), source.getMap(activeMap)]).then(([selected, map]) => {
      if (active) setProfileState({ kind: "ready", selected, map });
    }).catch((error: unknown) => {
      if (!active) return;
      const message = error instanceof Error ? error.message : "Could not load this profile.";
      setProfileState({ kind: error instanceof Error && error.name === "MissingDataError" ? "empty" : "error", message });
    });
    return () => { active = false; };
  }, [activeMap, catalog, demo, onLanding, profileFilters, retry, source, team, teamId]);

  const updateQueries = useCallback((values: Record<string, string>) => {
    const next = new URLSearchParams(query);
    for (const [name, value] of Object.entries(values)) if (value) next.set(name, value); else next.delete(name);
    if (Object.keys(values).some((name) => ["team", "map", "roster", "period", "patch"].includes(name))) { next.delete("pattern"); next.delete("round"); }
    setQuery(next);
  }, [query, setQuery]);
  const updateQuery = useCallback((name: string, value: string) => updateQueries({ [name]: value }), [updateQueries]);
  const chooseMap = useCallback((nextMap: string) => {
    const next = new URLSearchParams(query);
    next.set("map", nextMap);
    if (!teams.some((item) => item.map_name === nextMap && item.team_id === teamId)) next.delete("team");
    next.delete("pattern"); next.delete("round");
    setQuery(next);
  }, [query, setQuery, teamId, teams]);
  const href = useCallback((path: string, values: Record<string, string | undefined> = {}) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(values)) if (value) next.set(key, value); else next.delete(key);
    const search = next.toString();
    return `${path}${search ? `?${search}` : ""}`;
  }, [query]);
  const openRound = useCallback((row: RoundRow, pattern?: string) => {
    const next = new URLSearchParams(query);
    next.set("round", replayRoundKey(row.game_id, row.number));
    if (pattern) next.set("pattern", pattern);
    navigate({ pathname: "/rounds", search: next.toString() ? `?${next}` : "" });
  }, [navigate, query]);
  const value: DashboardContextValue = { source, demo, demoReplays, demoReplaysComplete, reliability, teams, maps, teamId, mapName: activeMap, roster, period, patch, profileFilters, team, search: new URLSearchParams(query), profileState, updateQuery, updateQueries, chooseMap, href, openRound };
  const sectionsLocked = onLanding && !(teamId && mapName);
  const isMethod = location.pathname === "/method";
  return <DashboardContext.Provider value={value}>
    <div className="oh-app">
      <header className="oh-header">
        <Link className="oh-brand" to={href("/")} aria-label="OpHunter home"><SightMark /><span>OPHUNTER</span></Link>
        <nav className="oh-nav" aria-label="Scouting sections">
          {dashboardSections.filter((section) => section.ready).map((section) => sectionsLocked
            ? <span key={section.path} className="oh-nav-link is-locked" aria-disabled="true">{section.label}</span>
            : <NavLink key={section.path} to={href(section.path)} className={({ isActive }) => isActive ? "oh-nav-link is-active" : "oh-nav-link"}>{section.label}</NavLink>)}
        </nav>
        {onLanding ? sectionsLocked && <p className="oh-header-hint">Pick an opponent and a map to open the sections</p>
          : <Link className="oh-versus" to={href("/")}><strong>VS</strong> {team?.team_name ?? "CHOOSE OPPONENT"} · {activeMap ? mapLabel(activeMap) : "MAP"}<span aria-hidden="true">⌄</span></Link>}
      </header>
      <main className="oh-main" id="main-content">
        {catalog === "loading" && <StateMessage title="Loading scouting data" message="Reading the opponent list…" />}
        {catalog === "error" && <StateMessage title="Export unavailable" message="Could not load the exported opponent catalogue." error onRetry={() => setRetry((value) => value + 1)} />}
        {catalog === "ready" && teams.length === 0 && !isMethod && <StateMessage title="No profiles exported" message="Create a local export, then reload this page." />}
        {catalog === "ready" && (teams.length > 0 || isMethod) && <Outlet />}
      </main>
      <footer className="oh-footer">
        <p>Free, non-commercial fan project · Not endorsed by Riot Games, Cloud9, or GRID · <Link to={href("/method")}>How we tested this</Link></p>
        <div className="oh-legal" role="note" aria-label="Legal notice">
          <p>OpHunter was created under Riot Games’ “Legal Jibber Jabber” policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.</p>
          <p>OpHunter isn’t endorsed by Riot Games and doesn’t reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc. This project is not endorsed by Cloud9 or GRID either.</p>
        </div>
      </footer>
    </div>
  </DashboardContext.Provider>;
}

function SightMark() {
  return <svg className="oh-sight" aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2.5" /><path d="M12 0v5M12 19v5M0 12h5M19 12h5" /></svg>;
}

function StateMessage({ title, message, error = false, onRetry }: { title: string; message: string; error?: boolean; onRetry?: () => void }) {
  return <section className="oh-state" role={error ? "alert" : undefined}><p className="oh-kicker">SCOUTING DATA</p><h1>{title}</h1><p>{message}</p>{onRetry && <button className="oh-button" type="button" onClick={onRetry}>Retry</button>}</section>;
}

const LAST_OPPONENT_KEY = "ophunter-last-opponent";
const shortDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function formatDate(date: string): string {
  return shortDate.format(new Date(`${date.slice(0, 10)}T00:00:00Z`));
}

function mapLabel(mapName: string): string {
  return mapName.charAt(0).toUpperCase() + mapName.slice(1);
}

function readLastOpponent(): string {
  try { return window.localStorage.getItem(LAST_OPPONENT_KEY) ?? ""; } catch { return ""; }
}

function rememberOpponent(teamId: string) {
  try { window.localStorage.setItem(LAST_OPPONENT_KEY, teamId); } catch { /* storage unavailable: nothing to remember */ }
}

function ageLabel(date: string): string {
  const months = monthsSince(date, new Date());
  return months < 1 ? "this month" : `${months} mo ago`;
}

function AgeChip({ date }: { date: string }) {
  const stale = monthsSince(date, new Date()) >= STALE_MONTHS;
  return <span className={stale ? "oh-age is-stale" : "oh-age"}>{ageLabel(date)}</span>;
}

function LandingPage() {
  const { teams, maps, demo, demoReplays, demoReplaysComplete, teamId, updateQuery, href } = useDashboard();
  const options = useMemo(() => opponentOptions(teams), [teams]);
  const [remembered] = useState(readLastOpponent);
  const selectedId = teamId || (options.some((option) => option.teamId === remembered) ? remembered : "");
  const selected = options.find((option) => option.teamId === selectedId);
  const fromMemory = !teamId && Boolean(selected);
  const choose = (option: OpponentOption) => { rememberOpponent(option.teamId); updateQuery("team", option.teamId); };
  return <div className="oh-landing">
    <section className="oh-landing-hero">
      <p className="oh-kicker">PRE-MATCH INTELLIGENCE · DEFENSE</p>
      <h1>Who are you facing?</h1>
      <OpponentCombobox demo={demo} options={options} selected={selected} onChoose={choose} />
      {demo && <p className="oh-landing-note oh-demo-note"><strong>Public demo</strong> · {options.length > 3 ? `${options.length} teams` : options.map((option) => option.teamName).join(", ")} on {maps.length > 3 ? `${maps.length} maps` : maps.map(mapLabel).join(", ")}{demoReplaysComplete ? ", with the replay of every defensive round" : demoReplays && `, with a few round replays on ${demoReplays}`}. The full tool covers every team and map in your own copy of the data.</p>}
      {fromMemory && <p className="oh-landing-note">Last opponent you opened. Type or open the list to change it.</p>}
    </section>
    {selected && <section className="oh-map-picker" aria-labelledby="map-picker-title">
      <div className="oh-map-picker-head">
        <div><p className="oh-kicker">CHOOSE A MAP</p><h2 id="map-picker-title">{selected.teamName}</h2></div>
        <p>Sorted by rounds with an Operator. The sample level counts those rounds, not every defense round: a map can have many rounds and still a low sample.</p>
      </div>
      <ul className="oh-map-choices">{selected.maps.map((item) => {
        const low = item.sample_level === "low";
        const opRounds = item.operator_rounds;
        const label = `${mapLabel(item.map_name)}: ${opRounds !== undefined ? `${opRounds} of ${item.defense_rounds} defense rounds with an Operator` : `${item.defense_rounds} defense rounds`}, ${item.sample_level} sample. Open briefing`;
        return <li key={item.map_name}><Link className={low ? "oh-map-choice is-low" : "oh-map-choice"} aria-label={label} onClick={() => rememberOpponent(selected.teamId)} to={href("/briefing", { team: selected.teamId, map: item.map_name, pattern: undefined, round: undefined })}>
          <span className="oh-map-choice-top"><span className="oh-map-choice-name">{mapLabel(item.map_name)}</span><SampleBadge level={item.sample_level} /></span>
          {opRounds !== undefined
            ? <span className="oh-map-choice-op"><span><span>Rounds with an Op</span><strong>{opRounds}<small>/{item.defense_rounds}</small></strong></span><span className="oh-share-bar is-op" aria-hidden="true"><span style={{ width: `${item.defense_rounds ? Math.min(100, opRounds / item.defense_rounds * 100) : 0}%` }} /></span></span>
            : <span className="oh-map-choice-op"><span><span>Defense rounds</span><strong>{item.defense_rounds}</strong></span></span>}
          <span className="oh-map-choice-meta">{item.matches} {item.matches === 1 ? "match" : "matches"}{item.last_date ? ` · last ${formatDate(item.last_date)}` : ""}</span>
          <span className="oh-map-choice-cta">{low ? "Few Op rounds · open anyway" : "Open briefing"}<span aria-hidden="true">→</span></span>
        </Link></li>;
      })}</ul>
    </section>}
  </div>;
}

function OpponentCombobox({ demo, options, selected, onChoose }: { demo: boolean; options: OpponentOption[]; selected?: OpponentOption; onChoose(option: OpponentOption): void }) {
  const [query, setQuery] = useState(selected?.teamName ?? "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  useEffect(() => { setQuery(selected?.teamName ?? ""); }, [selected?.teamId, selected?.teamName]);
  const browsing = !query.trim() || query === selected?.teamName;
  const results = browsing ? options : filterOpponents(options, query);
  const activeIndex = Math.min(active, Math.max(results.length - 1, 0));
  const pick = (option: OpponentOption) => { onChoose(option); setQuery(option.teamName); setOpen(false); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); if (open) setActive(Math.min(activeIndex + 1, results.length - 1)); else { setOpen(true); setActive(0); } }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(Math.max(activeIndex - 1, 0)); }
    else if (event.key === "Enter" && open && results[activeIndex]) { event.preventDefault(); pick(results[activeIndex]); }
    else if (event.key === "Escape") setOpen(false);
  };
  return <div className="oh-combobox" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
    <label className="sr-only" htmlFor="opponent-search">Opponent</label>
    <svg className="oh-combobox-icon" aria-hidden="true" viewBox="0 0 22 22"><circle cx="9.5" cy="9.5" r="6.5" /><path d="M14.5 14.5l5 5" /></svg>
    <input id="opponent-search" role="combobox" aria-expanded={open} aria-controls="opponent-options" aria-autocomplete="list"
      aria-activedescendant={open && results[activeIndex] ? `opponent-option-${activeIndex}` : undefined} autoComplete="off" spellCheck={false}
      placeholder="Type a team name or open the list" value={query}
      onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onKeyDown={onKeyDown} />
    <button className="oh-combobox-toggle" type="button" tabIndex={-1} aria-label={open ? "Close the opponent list" : "Open the opponent list"} onClick={() => setOpen((value) => !value)}>
      <svg className={open ? "is-open" : undefined} aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 6l4.5 4.5L12.5 6" /></svg>
    </button>
    {open && <div className="oh-combobox-popup">
      <p className="oh-combobox-head">{browsing ? `All opponents · ${options.length}` : `${results.length} matching “${query.trim()}”`}</p>
      {results.length ? <ul id="opponent-options" role="listbox" aria-label="Opponents">{results.map((option, index) =>
        <li id={`opponent-option-${index}`} key={option.teamId} role="option" aria-selected={option.teamId === selected?.teamId}
          className={index === activeIndex ? "is-active" : undefined} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => pick(option)}>
          <span className="oh-combobox-name"><strong>{option.teamName}</strong><small>{option.maps.length} {option.maps.length === 1 ? "map" : "maps"} {demo ? "in the demo" : "with data"} · best: {option.maps.slice(0, 3).map((item) => mapLabel(item.map_name)).join(", ")}</small></span>
          {option.lastDate && <span className="oh-combobox-date">Last match {formatDate(option.lastDate)} <AgeChip date={option.lastDate} /></span>}
        </li>)}</ul>
        : <p className="oh-combobox-empty">No opponent matches “{query.trim()}”. Check the spelling or clear the field to see the full list.</p>}
    </div>}
  </div>;
}

function ProfileGate({ children }: { children: (selected: SelectedProfile, map: MapDocument) => ReactNode }) {
  const { team, teamId, profileState, updateQueries } = useDashboard();
  if (!teamId) return <StateMessage title="Choose an opponent" message="Select a team and map from the briefing selector to load a coach-ready scouting profile." />;
  if (profileState.kind === "idle" || profileState.kind === "loading") return <StateMessage title="Loading profile" message="Preparing the opponent read and its round sample…" />;
  if (profileState.kind === "empty" || profileState.kind === "error") return <section className="oh-state" role={profileState.kind === "error" ? "alert" : undefined}><p className="oh-kicker">SCOUTING DATA</p><h1>No data for this selection</h1><p>{profileState.message}</p>{team ? <button className="oh-button" type="button" onClick={() => updateQueries({ roster: "", period: "", patch: "" })}>Reset filters</button> : <Link className="oh-button" to="/">Choose another opponent</Link>}</section>;
  return <>{children(profileState.selected, profileState.map)}</>;
}

function SampleBadge({ level }: { level: string }) {
  const label = level === "solid" ? "Solid sample" : level === "medium" ? "Medium sample" : "Low sample";
  return <span className={`oh-sample oh-sample-${level}`}>{label}</span>;
}

function PageHeader({ number, title, subtitle, aside }: { number: string; title: string; subtitle: string; aside?: ReactNode }) {
  return <header className="oh-page-heading"><div><p className="oh-kicker">{number}</p><h1>{title}</h1><p>{subtitle}</p></div>{aside}</header>;
}

function shareEvidenceHref(share: Share | null | undefined, href: DashboardContextValue["href"]): string | undefined {
  return share?.pattern ? href("/rounds", { pattern: share.pattern, round: undefined }) : undefined;
}

function Figure({ label, share, href, note, className = "" }: { label: string; share: Share | null | undefined; href?: string; note?: string; className?: string }) {
  const content = <><span className="oh-figure-label">{label}</span><strong className="oh-figure-value">{share ? <>{share.count}<small>/{share.total}</small></> : "—"}</strong><span className="oh-figure-note">{note ?? (share ? <><SampleBadge level={share.level} /> · {share.matches} matches</> : "No sample available")}</span></>;
  return href ? <Link className={`oh-figure ${className}`} to={href}>{content}</Link> : <div className={`oh-figure ${className}`}>{content}</div>;
}

function ShareBar({ share, color = "op" }: { share: Share | null | undefined; color?: string }) {
  return <div className={`oh-share-bar is-${color}`} role="img" aria-label={share ? `${share.count} of ${share.total} rounds` : "No round sample"}><span style={{ width: `${share?.total ? Math.min(100, share.count / share.total * 100) : 0}%` }} /></div>;
}

function EdgeTile({ label, value, color = "neutral", children }: { label: string; value?: ReactNode; color?: string; children?: ReactNode }) {
  return <div className={`oh-edge-tile is-${color}`}><span>{label}</span>{value !== undefined && <strong>{value}</strong>}{children}</div>;
}

function MetricLink({ children, href, className = "" }: { children: ReactNode; href?: string; className?: string }) {
  return href ? <Link className={className} to={href}>{children}</Link> : <span className={className}>{children}</span>;
}

function MapByMap({ rows, metric, compact = false, positions, positionRows }: { rows: RoundRow[]; metric: RecencyMetric; compact?: boolean; positions?: ProfilePosition[]; positionRows?: RoundRow[] }) {
  const phase = metric.kind === "holds" ? "20-40s" : metric.kind === "phase" ? metric.phase : undefined;
  const phaseData = phase && positions && positionRows ? phaseRows(positionRows, positions, phase) : [];
  const maps = recencyByMap(rows, metric, phaseData);
  if (!maps) return <p className="oh-muted">Map-by-map sample is unavailable because its totals do not match the profile.</p>;
  if (!maps.length) return <p className="oh-muted">No map-level sample for this pattern.</p>;
  if (compact) return <p className="oh-map-compact">By map, newest first: <strong>{maps.slice(0, 6).map((item) => `${item.count}/${item.total}`).join(" · ")}{maps.length > 6 ? " · …" : ""}</strong></p>;
  const max = Math.max(...maps.map((item) => item.total), 1);
  const metricLabel = metric.kind === "opening" ? `Opens ${metric.zone}`
    : metric.kind === "first-kill" ? resultLabels[metric.outcome]
      : metric.kind === "holds" ? "Holds the opening zone"
        : `${phaseLabels[metric.phase] ?? metric.phase} · ${metric.zone}`;
  return <section className="oh-map-by-map" aria-label="Map-by-map recency"><div className="oh-subhead"><strong>MAP BY MAP · NEWEST FIRST</strong><span>{metricLabel} · all {metric.share.count}/{metric.share.total}</span></div>
    <div className="oh-map-columns">{maps.map((item, index) => <div className={index === 0 ? "oh-map-column is-latest" : "oh-map-column"} key={item.gameId} aria-label={`${item.count} of ${item.total} rounds on ${item.date}`}><span>{index === 0 ? "LATEST" : ""}</span><strong>{item.count}/{item.total}</strong><i style={{ height: `${Math.max(4, item.total / max * 40)}px` }} /><time>{item.date}</time></div>)}</div>
  </section>;
}

const positionReadingByPhase: Record<string, ReadingKey> = {
  "0-20s": "position:0-20s",
  "20-40s": "position:20-40s",
  "40s-plant": "position:40s-plant",
  "post-plant": "position:post-plant",
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function listWords(words: string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;
}

function Fraction({ share }: { share: Share | null | undefined }) {
  return share ? <strong className="oh-fraction">{share.count}<small>/{share.total}</small></strong> : <strong className="oh-fraction">—</strong>;
}

function ReliabilityTag({ label }: { label: ReliabilityLabel }) {
  const symbol = label === "Tends to repeat" ? "↻" : label === "History only" ? "◷" : label === "Not enough teams to test" ? "!" : "?";
  const tone = label === "Tends to repeat" ? "repeat" : label === "History only" ? "history" : label === "Not enough teams to test" ? "insufficient" : "untested";
  return <span className={`oh-reliability-tag is-${tone}`}><span aria-hidden="true">{symbol}</span>{label}</span>;
}

function ReadCard({ label, tone, href, sample, phrase, bars }: { label: string; tone: string; href: string; sample?: Share | null; phrase: string; bars: ReactNode }) {
  return <article className={`oh-read-card is-${tone}`}>
    <div className="oh-read-card-head"><span>{label}</span><Link to={href}>Open details →</Link></div>
    <Link className="oh-read-summary" to={href}>{phrase}</Link>
    <div className="oh-read-bars">{bars}</div>
    {sample && <p className="oh-read-meta">{sample.total} rounds · {sample.matches} matches</p>}
  </article>;
}

function ReadRow({ label, share, bar = false, color = "op", swatch }: { label: string; share: Share | null | undefined; bar?: boolean; color?: string; swatch?: string }) {
  const { href } = useDashboard();
  return <MetricLink className="oh-read-row" href={shareEvidenceHref(share, href)}>
    <span className="oh-read-row-label">{swatch && <i className={`oh-read-swatch is-${swatch}`} />}{label}</span>
    <strong>{share ? `${share.count}/${share.total}` : "—"}</strong>
    {bar && <ShareBar share={share} color={color} />}
  </MetricLink>;
}

/** Where the Operator was in one phase: every recorded round when the positions match the profile, its top zones otherwise. */
function phaseReading(selected: SelectedProfile, phase: Profile["opening"][number] | undefined, defenseRows: RoundRow[]) {
  const zones = phase?.zones ?? [];
  const data = phase ? phaseRows(selected.document.rows, selected.combination.positions, phase.phase) : [];
  const keys = new Set(defenseRows.map((row) => `${row.game_id}:${row.number}`));
  const points = data.filter((item) => keys.has(`${item.row.game_id}:${item.row.number}`));
  const complete = zones.length > 0 && points.length === zones[0].share.total;
  return { data, spots: complete ? spotList(points) : null, call: zoneCall(zones, complete ? zoneRounds(points) : null) };
}

function agentList(agents: Array<{ name: string; count: number }>): string {
  return agents.length === 1 ? mapLabel(agents[0].name) : agents.map((item) => `${mapLabel(item.name)} ${item.count}`).join(", ");
}

function WhoLine({ call, carrier, roster, href, label }: { call: CarrierCall; carrier: Carrier | null; roster: ReturnType<typeof rosterStatus>["kind"]; href?: string; label: ReliabilityLabel }) {
  const figure = <MetricLink href={href}><strong className="oh-fraction">{call.count}<small>/{call.total}</small></strong></MetricLink>;
  const names = call.names.map((name, index) => <span key={name}>{index === 0 ? "" : index === call.names.length - 1 ? " and " : ", "}<strong className="oh-who-name">{name}</strong></span>);
  const single = call.names.length === 1;
  if (call.recent) return <div className="oh-when-line oh-who-line">
    <span className="oh-when-label">WHO</span>
    <span><strong className="oh-who-name">{call.recent.name}</strong> <strong className="oh-fraction">{call.recent.count}<small>/{call.recent.total}</small></strong> in the last {RECENT_CARRIER_MATCHES} matches with the Op</span>
    {call.recent.agents.length > 0 && <span>{agentList(call.recent.agents)}</span>}
    <span className="oh-when-muted">Overall: {names} {figure}{single ? "" : " each"}{single && roster === "not-current" ? ", not in the current roster" : ""}</span>
  </div>;
  const agents = call.shared ? [] : (carrier?.agents ?? []).map((item) => ({ name: item.name, count: item.share.count }));
  return <div className="oh-when-line oh-who-line">
    <span className="oh-when-label">WHO</span>
    {call.shared && <span>{call.names.length ? "No fixed carrier" : "No carrier identified"}</span>}
    {call.names.length > 0 && <span>{names}{call.shared ? (single ? " leads with " : " lead with ") : " "}{figure}{single ? "" : " each"}</span>}
    {agents.length > 0 && <span>{agentList(agents)}</span>}
    {call.kind === "small-sample" && <span className="oh-when-muted">only {call.total} Op {call.total === 1 ? "round" : "rounds"} so far</span>}
    {!call.shared && roster !== "unavailable" && <span className="oh-when-muted">{roster === "current" ? "in the current roster" : "not in the current roster"}</span>}
    {call.standIn && <span className="oh-when-muted">Last {RECENT_CARRIER_MATCHES} matches with the Op: <strong className="oh-who-name">{call.standIn.name}</strong> {call.standIn.count}/{call.standIn.total}, not in the current roster</span>}
    {call.showTag && <ReliabilityTag label={label} />}
  </div>;
}

function BriefingPage() {
  const { href, search, updateQueries, reliability, roster } = useDashboard();
  return <ProfileGate>{(selected, map) => {
    const { profile } = selected.combination;
    const { header } = profile;
    const rows = selected.document.rows;
    const defenseRows = combinationRows(rows, selected.combination.evidence["header.operator_rounds"]);
    const carrier = header.main_carrier;
    const currentRoster = rosterStatus(selected.document, carrier);
    const who = carrierCall({
      operatorRounds: header.operator_rounds.count,
      minimumTrainingRounds: reliability?.constants.minimum_training_rounds,
      carrier: carrierTies(defenseRows, carrier),
      recent: recentCarrier(defenseRows, currentRosterNames(selected.document)),
      roster: currentRoster,
    });
    if (who.kind === "none") {
      return <div className="oh-page oh-briefing-page"><SampleStrip selected={selected} /><SampleWarning selected={selected} />
        <StateMessage title="No Operator rounds in this sample" message="There are no defensive rounds with the Operator for this roster and map, so no Operator patterns can be reported." />
      </div>;
    }
    const phaseName = search.get("phase") ?? "0-20s";
    const phase = profile.opening.find((item) => item.phase === phaseName) ?? profile.opening[0];
    const zone = phase?.zones[0];
    const share = zone?.share ?? null;
    const { data: phaseData, spots, call } = phaseReading(selected, phase, defenseRows);
    const spreadParts = spots ? spotParts(spots) : share ? zonesWithOther(phase?.zones ?? [], share.total).map((item) => ({ name: item.name, count: item.count, other: Boolean(item.other) })) : [];
    const spotZones = spots?.spots.flatMap((spot) => spot.zones.map((name) => ({ name, count: spot.each, group: spot.group }))) ?? [];
    const shownZones = spotZones.length <= MAP_ZONE_LIMIT || call?.kind === "many" ? spotZones : spotZones.filter((item) => !item.group);
    const mapZones = spots ? shownZones.map(({ name, count }) => phase?.zones.find((item) => item.name === name) ?? { name, share: makeShare(count, spots.total, header.level), outside_site: map.callouts.find((point) => point.name === name)?.outside_site ?? false }) : phase?.zones ?? [];
    const mapCount = mapZones.reduce((sum, item) => sum + item.share.count, 0);
    const leaders = call && call.kind !== "many" ? call.names.flatMap((name) => phase?.zones.filter((item) => item.name === name) ?? []) : [];
    const several = leaders.length > 1;
    const recent = phase && leaders.length ? recentHalf(sumRecency(leaders.map((item) => recencyByMap(defenseRows, phase.phase === "0-20s"
      ? { kind: "opening", zone: item.name, share: item.share }
      : { kind: "phase", phase: phase.phase, zone: item.name, share: item.share }, phaseData)))) : null;
    const holds = profile.opening.find((item) => item.phase === "20-40s")?.holds_opening_zone ?? null;
    const phases = ["0-20s", "20-40s", "40s-plant"].filter((value) => profile.opening.some((item) => item.phase === value));
    const fk = profile.first_kill;
    const phaseReliability = readingReliability(reliability, positionReadingByPhase[phase?.phase ?? "0-20s"], roster);
    const mapAgents = map.operator_agents?.slice(0, 3) ?? [];
    const fullBuy = profile.economy.by_round_type.find((item) => item.name === "full");
    const otherBuys = profile.economy.by_round_type.filter((item) => item.name !== "full");
    const otherWithOp = otherBuys.reduce((sum, item) => sum + item.share.count, 0);
    const otherTotal = otherBuys.reduce((sum, item) => sum + item.share.total, 0);
    const onlyFullBuys = Boolean(fullBuy?.share.count) && otherWithOp === 0;
    const keptAlways = profile.economy.has_it_next_round.total > 0 && profile.economy.has_it_next_round.count === profile.economy.has_it_next_round.total;
    const outside = profile.opening[0]?.outside_site ?? null;
    const fullPhrase = onlyFullBuys ? `Only on full buys${keptAlways ? ", and kept when it survives" : ""}` : fullBuy ? `Operator on ${fullBuy.share.count} of ${fullBuy.share.total} full buys` : "No full-buy sample";
    return <div className="oh-page oh-briefing-page">
      <SampleStrip selected={selected} />
      <SampleWarning selected={selected} />
      <div className="oh-call-layout">
        <section className="oh-call-card">
          <div className="oh-call-top"><p className="oh-kicker">THE CALL · DEFENSE</p><SegmentedControl label="Round phase" value={phase?.phase ?? "0-20s"} options={phases.map((value) => ({ value, label: phaseLabels[value] ?? value }))} onChange={(value) => updateQueries({ phase: value, spot: "" })} /></div>
          <div className="oh-when-line">
            <span className="oh-when-label">WHEN</span>
            <span>Op in <Fraction share={header.operator_rounds} /> defense rounds</span>
            {fullBuy && fullBuy.share.count > 0 && <span>{onlyFullBuys ? "Only on full buys" : "On full buys"}: <Fraction share={fullBuy.share} /></span>}
            {otherBuys.length > 0 && (otherWithOp === 0
              ? <span className="oh-when-muted">Never on {listWords(otherBuys.map((item) => buyLabels[item.name] ?? item.name))}</span>
              : otherBuys.filter((item) => item.share.count > 0).map((item) => <span key={item.name}>On {buyLabels[item.name] ?? item.name}: <Fraction share={item.share} /></span>))}
          </div>
          <WhoLine call={who} carrier={carrier} roster={currentRoster.kind} href={carrier ? shareEvidenceHref(carrier.share, href) : undefined} label={readingReliability(reliability, "carrier", roster).label} />
          {call && <div className="oh-call-label"><span>{call.eyebrow}</span><ReliabilityTag label={phaseReliability.label} /></div>}
          <h1 className={`oh-zone-hero${call && call.headline.length > 12 ? " is-long" : ""}`}>{call?.headline ?? "No position data"}</h1>
          {call && share ? <>
            {call.note && <p className="oh-call-summary">{call.note}</p>}
            <ZoneSpreadBar parts={spreadParts} total={share.total} />
            {recent && <p className="oh-call-note"><strong>{recent.count} of the {recent.total}</strong>{several ? ` rounds in ${listWords(call.names)}` : ""} come from the {recent.recentMatches} most recent of {recent.matches} matches. <Link to={href("/positions", { phase: phase!.phase })}>See match by match →</Link></p>}
            {phase?.phase === "20-40s" && holds && <p className="oh-call-note">Holds its 0–20 s spot until 40 s in <MetricLink href={shareEvidenceHref(holds, href)}><Fraction share={holds} /></MetricLink> rounds.</p>}
            <div className="oh-call-actions"><Link className="oh-button oh-button-primary" to={href("/positions", { phase: phase?.phase })}>Open the map →</Link>
              {leaders.map((item) => <Link key={item.name} className="oh-button" to={href("/rounds", { pattern: item.share.pattern, round: undefined })}>See the {item.share.count} {item.share.count === 1 ? "round" : "rounds"}{several ? ` in ${item.name}` : ""}</Link>)}
            </div>
          </> : <p className="oh-call-summary">No Operator position was recorded in this phase.</p>}
        </section>
        <TacticalMap map={map} zones={mapZones} selected={call?.names} title={`${mapLabel(map.map_name)} · ${phaseLabels[phase?.phase ?? "0-20s"]}`} footnote={share && mapCount < share.total ? `Not on the map: ${share.total - mapCount} of ${share.total} rounds, in smaller zones` : undefined} />
      </div>
      <p className="oh-call-confirm">{mapAgents.length > 0 && <><strong>At map start</strong>, check who is on {listWords(mapAgents.map((item) => mapLabel(item.agent)))}: the agents that carry the Op most on {mapLabel(map.map_name)}. </>}<Link className="oh-method-link" to={href("/method")}>How we tested this</Link></p>
      <section className="oh-reads"><div className="oh-section-head"><div><p className="oh-kicker">COACH READOUT</p><h2>THREE READS FOR THE IGL</h2></div><span>Past rounds, not a forecast.</span></div><div className="oh-read-grid">
        <ReadCard label="POSITION" tone="position" href={href("/positions")} sample={outside}
          phrase={outside ? (outside.count * 2 >= outside.total ? `Op opens outside the site in ${outside.count} of ${outside.total}` : `Op opens on site or behind in ${outside.total - outside.count} of ${outside.total}`) : "No opening position pattern"}
          bars={<><ReadRow label="Outside the site, 0–20 s" share={outside} bar /><ReadRow label="Holds its opening spot to 40 s" share={holds} bar /></>} />
        <ReadCard label="FIRST CONTACT" tone="first" href={href("/first-contact")} sample={fk.operator_kill}
          phrase={fk.operator_kill.count ? `The Op takes the first kill in ${fk.operator_kill.count} of ${fk.operator_kill.total}` : `The Op never takes the first kill: 0 of ${fk.operator_kill.total}`}
          bars={<><div className="oh-stacked-bar" role="img" aria-label={`First kill with the Op ${fk.operator_kill.count}, carrier dies first ${fk.carrier_dies_first.count}, something else ${fk.other.count} of ${fk.operator_kill.total} rounds`}><span className="is-op" style={{ flex: fk.operator_kill.count }} /><span className="is-blue" style={{ flex: fk.carrier_dies_first.count }} /><span className="is-other" style={{ flex: fk.other.count }} /></div>
            <ReadRow label="First kill with the Op" share={fk.operator_kill} swatch="op" /><ReadRow label="Carrier dies first" share={fk.carrier_dies_first} swatch="blue" /><ReadRow label="Something else" share={fk.other} swatch="other" /></>} />
        <ReadCard label="ECONOMY" tone="economy" href={href("/economy")} sample={fullBuy?.share}
          phrase={fullPhrase}
          bars={<><ReadRow label="Full-buy rounds with an Op" share={fullBuy?.share} bar color="gold" />{otherBuys.length > 0 && <ReadRow label={`${capitalize(listWords(otherBuys.map((item) => buyLabels[item.name] ?? item.name)))} with an Op`} share={makeShare(otherWithOp, otherTotal, header.level)} />}<ReadRow label="Ends the round with it" share={profile.economy.ends_with_operator} /><ReadRow label="Still has it next round" share={profile.economy.has_it_next_round} /></>} />
      </div></section>
      {profile.economy.could_afford_not_carried_deduction && profile.economy.could_afford_not_carried_deduction.count > 0 && <DeductionNote share={profile.economy.could_afford_not_carried_deduction}>They could afford an Op and did not carry one in <strong>{profile.economy.could_afford_not_carried_deduction.count}/{profile.economy.could_afford_not_carried_deduction.total}</strong> eligible rounds.</DeductionNote>}
    </div>;
  }}</ProfileGate>;
}

const methodReadings: Array<{ title: string; metric: string | null }> = [
  { title: "Most frequent past carrier", metric: "carrier" },
  { title: "Most common opening zone · 0–20 s", metric: "opening.0-20s.zone" },
  { title: "Position · 20–40 s", metric: null },
  { title: "Position · 40 s to plant", metric: null },
  { title: "Position · after plant", metric: null },
  { title: "Outside the site · 0–20 s", metric: "opening.0-20s.outside_site" },
  { title: "Keeps opening position to 40 s", metric: "opening.20-40s.holds" },
  { title: "Operator on full buys", metric: "economy.type.full" },
  { title: "Operator on force buys", metric: "economy.type.force" },
  { title: "Operator gets first kill", metric: "first_kill.operator_kill" },
  { title: "Carrier dies first", metric: "first_kill.carrier_dies_first" },
  { title: "Keeps Operator next round", metric: "economy.next_round" },
  { title: "Afforded but not carried · deduction", metric: null },
];

function methodOutcome(row: ReliabilityRow | null): string {
  if (!row) return "No result included.";
  if (row.verdict === "insufficient") return "Comparison unavailable.";
  if (row.kind === "choice" && row.team_value != null && row.reference_value != null) {
    const comparison = row.verdict === "repeats" ? "Improved reference" : "No consistent improvement";
    return `${comparison}: ${formatPercent(row.team_value)} vs ${formatPercent(row.reference_value)}.`;
  }
  return row.verdict === "repeats" ? "Improved reference consistently." : "No consistent improvement shown.";
}

function methodSample(row: ReliabilityRow | null): string {
  return row ? `${row.distinct_teams} teams · ${row.team_map_cases} team-map samples · ${row.rounds_evaluated} later Op rounds` : "No test result";
}

function methodAgentOutcome(row: ReliabilityRow | null): string {
  if (!row || row.agent_reference_value == null) return "No agent-rule result included.";
  const label = agentRuleLabel(row);
  if (label === "Not enough teams to test") return "Comparison unavailable.";
  if (label === "Not tested") return "No result included.";
  const comparison = label === "Tends to repeat" ? "Improved reference" : "No consistent improvement";
  return `${comparison}: ${formatPercent(row.agent_reference_value)} vs ${formatPercent(row.reference_value)}.`;
}

function MethodPage() {
  const { reliability, href } = useDashboard();
  const minimumRounds = reliability?.constants.minimum_training_rounds;
  const minimumMatches = reliability?.constants.minimum_matches;
  const minimumEvaluations = reliability?.constants.minimum_evaluation_rounds;
  const minimumReference = reliability?.constants.minimum_reference_rounds;
  const thresholds = minimumMatches !== undefined && minimumEvaluations !== undefined && minimumReference !== undefined
    ? `Each case also needs at least ${minimumMatches} matches, ${minimumEvaluations} later rounds and ${minimumReference} reference rounds.`
    : "The match and reference minimums are included with the validation results when available.";
  const rows = methodReadings.flatMap((reading) => {
    if (!reading.metric) return [];
    const row = reliability?.results.find((result) => result.metric === reading.metric && result.variant === "base") ?? null;
    return row ? [{ reading, row }] : [];
  });
  const testedTitles = new Set(rows.map(({ reading }) => reading.title));
  const untestedReadings = methodReadings.filter((reading) => !testedTitles.has(reading.title)).map((reading) => reading.title);
  return <div className="oh-page oh-method-page">
    <PageHeader number="METHOD" title="How we tested this" subtitle="A straightforward check on whether a past reading helps with later Operator rounds." />
    <section className="oh-method-intro" aria-label="How the test works">
      <p>For each team, earlier matches make the reading; later matches test it. We compare that later-round result with a simple reference: one of the five players at random for the carrier, and other teams’ histories for the rest.</p>
      <p>{minimumRounds !== undefined ? `The test needs at least ${minimumRounds} Operator rounds to form a reading.` : "The reliability export includes the test's minimum-round requirement when available."} {thresholds} The sample size and the reliability result are separate.</p>
      <p className="oh-method-labels"><strong>Tends to repeat</strong> means a consistent improvement on the reference; <strong>History only</strong> means improvement was not demonstrated, not that the pattern is false; <strong>Not enough teams to test</strong> means too few teams; <strong>Not tested</strong> means no test was run or included. Percentages compare the reading with its reference; where there is no percentage, the result says whether a consistent improvement was demonstrated.</p>
    </section>
    {untestedReadings.length > 0 && <p className="oh-method-untested"><strong>Not tested:</strong> {untestedReadings.join(" · ")}.</p>}
    {rows.length > 0 && <div className="oh-table-scroll oh-method-table-wrap">
      <table className="oh-table oh-method-table">
        <thead><tr><th>Reading</th><th>Result</th><th>Label</th><th>Sample</th></tr></thead>
        <tbody>{rows.map(({ reading, row }) => {
          const label = labelForVerdict(row.verdict);
          const rosterRow = row.metric === "carrier"
            ? reliability?.results.find((result) => result.metric === "carrier" && result.variant === "roster") ?? null
            : null;
          return <tr key={reading.title}>
            <th scope="row">{reading.title}</th>
            <td>{methodOutcome(row)}
              {row.metric === "carrier" && <div className="oh-method-carrier-extra">
                <small>Current roster: <ReliabilityTag label={rosterRow ? labelForVerdict(rosterRow.verdict) : "Not tested"} /> {methodOutcome(rosterRow)} · {methodSample(rosterRow)}</small>
                <small>Agent rule: <ReliabilityTag label={agentRuleLabel(row)} /> {methodAgentOutcome(row)} · {methodSample(row)}</small>
              </div>}
            </td>
            <td><ReliabilityTag label={label} /></td>
            <td>{methodSample(row)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    <section className="oh-method-limits" aria-labelledby="method-limits-heading">
      <h2 id="method-limits-heading">Limits to keep in mind</h2>
      <ul>
        <li>Teams, patches and maps change; a cross-team result is not a promise about one opponent.</li>
        <li>Position readings report player positions, not view angles.</li>
        <li>When a round contains more than one Operator, the exported round history assigns one carrier; ties follow that recorded choice.</li>
        <li>This work profiles the Operator only; Marshal, Outlaw and Chamber’s Tour de Force are out of scope.</li>
        <li>The agent-based rule was added after the first results were reviewed, so treat it as a later comparison. Agents are only known at map start.</li>
      </ul>
    </section>
    <Link className="oh-button" to={href("/briefing")}>Back to Briefing</Link>
  </div>;
}

/** The export's warnings, without "Mixed major patches" (the strip already shows the patch range and the filter narrows it) and without "Mixed rosters" when filtering by the current roster would keep the very same rounds. */
function visibleWarnings(selected: SelectedProfile, filters: ProfileFilters): string[] {
  const { header } = selected.combination.profile;
  const current = selected.document.combinations[combinationKey({ ...filters, roster: "current" })]?.profile.header;
  const sameRoster = Boolean(current && current.defense_rounds === header.defense_rounds && current.operator_rounds.count === header.operator_rounds.count);
  return header.warnings.filter((warning) => !warning.startsWith("Mixed major patches") && !(sameRoster && warning.startsWith("Mixed rosters")));
}

function ProfileFilterMenu({ selected }: { selected: SelectedProfile }) {
  const { roster, period, patch, updateQuery, updateQueries } = useDashboard();
  const filterValues = selected.document.filter_values;
  const activeFilters = [roster === "current" ? "Current roster" : "", period === "all" ? "" : `Last ${period === "6m" ? "6" : "3"} months`, patch === "latest" ? `Patch ${filterValues.patch.latest ?? "n/a"}` : ""].filter(Boolean);
  return <FilterPopover label={`Filters · ${activeFilters.length ? activeFilters.join(" · ") : "none"}`}>
    <label>Roster<select aria-label="Roster filter" value={roster} onChange={(event) => updateQuery("roster", event.target.value === "all" ? "" : event.target.value)}><option value="all">All rounds</option><option value="current">Current roster</option></select></label>
    <label>Period<select aria-label="Period filter" value={period} onChange={(event) => updateQuery("period", event.target.value === "all" ? "" : event.target.value)}><option value="all">All time</option><option value="3m">Last 3 months · {filterValues.period["3m"]?.since ?? "—"} — {filterValues.period["3m"]?.until ?? "—"}</option><option value="6m">Last 6 months · {filterValues.period["6m"]?.since ?? "—"} — {filterValues.period["6m"]?.until ?? "—"}</option></select></label>
    <label>Patch<select aria-label="Patch filter" value={patch} onChange={(event) => updateQuery("patch", event.target.value === "all" ? "" : event.target.value)}><option value="all">All patches</option><option value="latest" disabled={!filterValues.patch.latest}>Latest major patch {filterValues.patch.latest ?? "unavailable"}</option></select></label>
    <button className="oh-button" type="button" disabled={!activeFilters.length} onClick={() => updateQueries({ roster: "", period: "", patch: "" })}>Reset filters</button>
  </FilterPopover>;
}

function SampleStrip({ selected }: { selected: SelectedProfile }) {
  const { header } = selected.combination.profile;
  return <section className="oh-sample-strip" aria-label="Sample">
    <SampleBadge level={header.level} />
    <span><strong>{header.matches}</strong> {header.matches === 1 ? "match" : "matches"} · <strong>{header.defense_rounds}</strong> defense rounds</span>
    <span>{header.first_date ? formatDate(header.first_date) : "—"} – {header.last_date ? formatDate(header.last_date) : "—"}{header.patches.length ? ` · patches ${header.patches[0]}${header.patches.length > 1 ? `–${header.patches.at(-1)}` : ""}` : ""}</span>
    <div className="oh-strip-filter"><ProfileFilterMenu selected={selected} /></div>
  </section>;
}

function SampleWarning({ selected }: { selected: SelectedProfile }) {
  const { roster, period, patch } = useDashboard();
  const warnings = visibleWarnings(selected, { roster, period, patch });
  return warnings.length ? <section className="oh-sample-warning" aria-label="Sample warning">
    <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M10 2l8.5 15h-17z" /><path d="M10 8v4M10 14.5v.5" /></svg>
    <p>{warnings.join(" ")}</p>
  </section> : null;
}

function FilterPopover({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); ref.current?.querySelector("summary")?.focus(); } };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => { document.removeEventListener("pointerdown", closeOutside); document.removeEventListener("keydown", closeOnEscape); };
  }, [open]);
  return <details ref={ref} className="oh-filter-popover" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 4h12M4 8h8M6 12h4" /></svg>{label}</summary>
    <div className="oh-filter-panel">{children}</div>
  </details>;
}

function spotParts(list: SpotList): Array<{ name: string; count: number; other: boolean }> {
  return [
    ...list.spots.map((spot) => ({ name: spot.group ? `${spot.zones.length} zones tied · ${spot.each} each` : spot.key, count: spot.count, other: false })),
    ...(list.other.count ? [{ name: "Other zones", count: list.other.count, other: true }] : []),
  ];
}

function ZoneSpreadBar({ parts, total }: { parts: Array<{ name: string; count: number; other: boolean }>; total: number }) {
  return <div className="oh-zone-spread">
    <div className="oh-zone-spread-bar" role="img" aria-label={`${parts.map((item) => `${item.name} ${item.count}`).join(", ")} of ${total} rounds`}>{parts.map((item, index) => <span key={item.name} className={item.other ? "is-other" : `is-rank-${Math.min(index, 2)}`} style={{ flex: item.count }} />)}</div>
    <div className="oh-zone-spread-legend">{parts.map((item, index) => <span key={item.name}><i className={item.other ? "is-other" : `is-rank-${Math.min(index, 2)}`} />{item.name} <strong>{item.count}</strong></span>)}</div>
  </div>;
}

function ProfileSampleLine({ profile }: { profile: Profile }) {
  const { header } = profile;
  return <div className="oh-profile-sample-line"><SampleBadge level={header.level} /> · {header.matches} matches · {header.operator_rounds.count}/{header.operator_rounds.total} with Operator · {header.first_date ?? "—"} — {header.last_date ?? "—"}</div>;
}

function SegmentedControl({ label, value, options, onChange }: { label: string; value: string; options: Array<{ value: string; label: string }>; onChange(value: string): void }) {
  return <div className="oh-segmented" role="tablist" aria-label={label}>{options.map((item) => <button key={item.value} type="button" role="tab" aria-selected={value === item.value} onClick={() => onChange(item.value)}>{item.label}</button>)}</div>;
}

function TacticalMap({ map, zones, selected, deaths = false, title, onSelect, points = [], footnote, onOpenPoint, action, aside }: { map: MapDocument; zones: Array<{ name: string; share?: Share; outside_site?: boolean }>; selected?: string | string[]; deaths?: boolean; title?: string; onSelect?(name: string): void; points?: Array<{ index: number; row: RoundRow; u: number | null; v: number | null; dim?: boolean }>; footnote?: string; onOpenPoint?(row: RoundRow): void; action?: ReactNode; aside?: ReactNode }) {
  const imageBounds = useMinimapBounds(map.minimap);
  const crop = mapCrop(map.callouts, 0.03, imageBounds ?? undefined);
  const viewBox = `${crop.x * 1000} ${crop.y * 1000} ${crop.width * 1000} ${crop.height * 1000}`;
  const max = Math.max(...zones.map((zone) => zone.share?.count ?? 0), 1);
  return <section className={`oh-map-card${deaths ? " is-deaths" : ""}${aside ? " has-aside" : ""}`} aria-label={title ?? `${map.map_name} tactical map`}>
    <div className="oh-map-title"><strong>{title ?? map.map_name}</strong>{action ?? <span>{deaths ? "CARRIER DEATHS" : "OPERATOR POSITIONS"}</span>}</div>
    <div className="oh-map-body"><div className="oh-map-canvas">
    <svg role="img" aria-label={`${map.map_name} position map`} viewBox={viewBox} preserveAspectRatio="xMidYMid meet">
      {map.minimap && <image href={`/data/${map.minimap}`} x="0" y="0" width="1000" height="1000" preserveAspectRatio="none" opacity=".65" />}
      {map.callouts.map((point) => <g key={point.name}>{/^[ABC] Site$/i.test(point.name) && <text className="oh-map-site-letter" x={point.u * 1000 - 20} y={point.v * 1000 + 20}>{point.name[0]}</text>}<circle cx={point.u * 1000} cy={point.v * 1000} r="5" fill="var(--oh-callout-dot)" />{!zones.some((zone) => zone.share && zone.name === point.name) && <text x={point.u * 1000 + 8} y={point.v * 1000 + 4}>{point.name}</text>}</g>)}
      {zones.filter((zone) => zone.share && zone.name.toLowerCase() !== "unknown").map((zone) => {
        const point = map.callouts.find((callout) => callout.name === zone.name);
        if (!point) return null;
        const radius = 17 + (zone.share?.count ?? 0) / max * 24;
        const className = `${deaths ? "oh-map-death" : "oh-map-point"}${zone.outside_site ? " is-outside" : ""}${(Array.isArray(selected) ? selected.includes(zone.name) : selected === zone.name) ? " is-selected" : ""}`;
        return <g className={className} key={zone.name} role={onSelect ? "button" : undefined} tabIndex={onSelect ? 0 : undefined} aria-label={`${zone.name}, ${zone.share?.count} of ${zone.share?.total} rounds`} aria-pressed={onSelect ? selected === zone.name : undefined} onClick={onSelect ? () => onSelect(zone.name) : undefined} onKeyDown={onSelect ? (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(zone.name); } } : undefined}><circle cx={point.u * 1000} cy={point.v * 1000} r={radius} /><text className="oh-map-point-count" x={point.u * 1000} y={point.v * 1000 + 5} textAnchor="middle">{zone.share?.count}</text><text className="oh-map-point-label" x={point.u * 1000} y={point.v * 1000 + radius + 16} textAnchor="middle">{zone.name}</text></g>;
      })}
      {points.filter((point) => point.u !== null && point.v !== null).map((point) => <circle className={`oh-map-round-point${point.dim ? " is-dim" : ""}`} key={`${point.row.game_id}-${point.row.number}-${point.index}`} cx={point.u! * 1000} cy={point.v! * 1000} r="9" role={onOpenPoint ? "button" : "img"} tabIndex={onOpenPoint ? 0 : undefined} aria-label={`Round ${point.row.number} vs ${point.row.rival}, ${formatDate(point.row.date)}`} onClick={onOpenPoint ? () => onOpenPoint(point.row) : undefined} onKeyDown={onOpenPoint ? (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpenPoint(point.row); } } : undefined}><title>{`R${point.row.number} vs ${point.row.rival} · ${formatDate(point.row.date)}`}</title></circle>)}
    </svg>
    </div>{aside}</div>
    <p className={`oh-map-legend${points.length ? " has-round-points" : ""}`}><span className="oh-legend-dot" /> {deaths ? "Carrier death position" : points.length ? `Dot = one round, where the carrier spent most of the phase${onOpenPoint ? " · click to open it" : ""} · not view direction` : "Observed player position · not view direction"}{footnote && <span className="oh-map-footnote">{footnote}</span>}</p>
  </section>;
}

function StackedBar({ items }: { items: Array<{ label: string; share: Share; color: string }> }) {
  const total = items.reduce((sum, item) => sum + item.share.count, 0);
  return <div className="oh-stacked-wrap"><div className="oh-stacked-bar" role="img" aria-label={items.map((item) => `${item.label} ${item.share.count}`).join(", ")}>{items.map((item) => <span key={item.label} className={`is-${item.color}`} style={{ flex: Math.max(item.share.count, 0.02) }} />)}</div><div className="oh-stacked-legend">{items.map((item) => <span key={item.label}><i className={`is-${item.color}`} />{item.label} · {item.share.count}</span>)}</div>{total === 0 && <p className="oh-muted">No Operator rounds in this sample.</p>}</div>;
}

function DeductionNote({ share, children }: { share: Share; children: ReactNode }) {
  return <div className="oh-deduction"><span aria-hidden="true">△</span><p><strong>DEDUCTION</strong> · {children} <Link to={shareEvidenceHref(share, useDashboard().href) ?? "/rounds"}>Review rounds →</Link></p></div>;
}

const OTHER_SPOT = "other";
/** More zones than this are not drawn on the Briefing map when they are only tied at the bottom of the list. */
const MAP_ZONE_LIMIT = 6;
const buyFilters = [{ value: "full", label: "Full buy" }, { value: "force", label: "Forced" }, { value: "eco", label: "Eco" }, { value: "pistol", label: "Pistol" }];

function PositionsPage() {
  const { search, updateQuery, updateQueries, href, openRound } = useDashboard();
  const phaseQuery = search.get("phase") ?? "0-20s";
  const filterType = search.get("buy") ?? "";
  const filterCarrier = search.get("carrier") ?? "";
  const spotQuery = search.get("spot") ?? "";
  const showAll = search.get("rounds") === "all";
  return <ProfileGate>{(selected, map) => {
    const profile = selected.combination.profile;
    const phase = profile.opening.find((item) => item.phase === phaseQuery) ?? profile.opening[0];
    const phaseName = phase?.phase ?? "0-20s";
    const profileRows = combinationRows(selected.document.rows, selected.combination.evidence["header.operator_rounds"]);
    const opKeys = new Set(profileRows.map((row) => `${row.game_id}:${row.number}`));
    const phasePoints = phaseRows(selected.document.rows, selected.combination.positions, phaseName).filter((item) => opKeys.has(`${item.row.game_id}:${item.row.number}`));
    const carrierCounts = new Map<string, number>();
    for (const item of phasePoints) if (item.row.carrier) carrierCounts.set(item.row.carrier, (carrierCounts.get(item.row.carrier) ?? 0) + 1);
    const carriers = [...carrierCounts].sort((a, b) => b[1] - a[1] || alphabetical.compare(a[0], b[0]));
    const topCarriers = carriers.slice(0, 2).map(([name]) => name);
    const matchesCarrier = (carrier: string | null, filter: string) => !filter || (filter === "others" ? Boolean(carrier && !topCarriers.includes(carrier)) : carrier === filter);
    const points = phasePoints.filter(({ row }) => (!filterType || row.round_type === filterType) && matchesCarrier(row.carrier, filterCarrier));
    const filtered = Boolean(filterType || filterCarrier);
    const list = spotList(points);
    const outsideOf = (zone: string) => map.callouts.find((point) => point.name === zone)?.outside_site ?? false;
    const listed = new Set(list.spots.flatMap((spot) => spot.zones));
    const selectedKey = (spotQuery && (list.spots.some((spot) => spot.key === spotQuery) || (spotQuery === OTHER_SPOT && list.other.count > 0))) ? spotQuery : list.spots[0]?.key ?? OTHER_SPOT;
    const selectedSpot = list.spots.find((spot) => spot.key === selectedKey);
    const inSelected = (item: PhaseRound) => selectedSpot ? selectedSpot.zones.includes(item.zone) : !listed.has(item.zone);
    const selectedPoints = points.filter(inSelected);
    const spotLabel = (spot?: Spot) => !spot ? "Other zones" : spot.group ? `${spot.zones.length} zones · ${spot.each} ${spot.each === 1 ? "round" : "rounds"} each` : spot.key;
    const exportZone = selectedSpot && !selectedSpot.group && !filtered ? phase?.zones.find((item) => item.name === selectedSpot.key) : undefined;
    const singles = list.spots.filter((spot) => !spot.group);
    const leaders = singles.filter((spot) => spot.tiedForFirst).map((spot) => spot.key);
    const mapZones = singles.map((spot) => ({ name: spot.key, share: makeShare(spot.count, list.total, profile.header.level), outside_site: outsideOf(spot.key) }));
    const outside = points.filter((item) => outsideOf(item.zone)).length;
    const carriersInSpot = new Map<string, number>();
    for (const item of selectedPoints) if (item.row.carrier) carriersInSpot.set(item.row.carrier, (carriersInSpot.get(item.row.carrier) ?? 0) + 1);
    const [spotCarrier, spotCarrierCount] = [...carriersInSpot].sort((a, b) => b[1] - a[1])[0] ?? [];
    const pickSpot = (key: string) => updateQuery("spot", key);
    const buyCount = (value: string) => phasePoints.filter(({ row }) => row.round_type === value).length;
    const phases = profile.opening.map((item) => ({ value: item.phase, label: phaseLabels[item.phase] ?? item.phase }));
    const sideLine = !selectedSpot ? `Spread over ${list.other.zones} zones with fewer rounds each. The map shows where each round was.`
      : selectedSpot.group ? `Tied at ${selectedSpot.each} ${selectedSpot.each === 1 ? "round" : "rounds"} each: ${selectedSpot.zones.join(", ")}. The map shows where each round was.`
        : `${outsideOf(selectedSpot.key) ? "Outside the site, toward the attackers." : "On site or behind it."}${selectedSpot.tiedForFirst ? ` Tied for first with ${listWords(leaders.filter((name) => name !== selectedSpot.key))}.` : ""}`;
    return <div className="oh-page"><PageHeader number="02 · POSITIONS" title="WHERE THE OPERATOR PLAYS" subtitle="Observed player positions by round phase. No view angles are inferred." aside={<SegmentedControl label="Round phase" value={phaseName} options={phases} onChange={(value) => updateQueries({ phase: value, spot: "" })} />} />
      <SampleStrip selected={selected} />
      <SampleWarning selected={selected} />
      <section className="oh-filter-chips" aria-label="Split the phase"><strong>SPLIT · {(phaseLabels[phaseName] ?? phaseName).toUpperCase()}</strong>
        <div><FilterChip label="All rounds" count={phasePoints.length} active={!filtered} onClick={() => updateQueries({ buy: "", carrier: "", spot: "" })} />
          {buyFilters.map((item) => <FilterChip key={item.value} label={item.label} count={buyCount(item.value)} active={filterType === item.value} onClick={() => updateQueries({ carrier: "", buy: filterType === item.value ? "" : item.value, spot: "" })} />)}
          <span className="oh-filter-divider" />
          {topCarriers.map((carrier) => <FilterChip key={carrier} label={carrier} count={carrierCounts.get(carrier) ?? 0} active={filterCarrier === carrier} onClick={() => updateQueries({ buy: "", carrier: filterCarrier === carrier ? "" : carrier, spot: "" })} />)}
          {carriers.length > 2 && <FilterChip label="Others" count={carriers.slice(2).reduce((sum, [, count]) => sum + count, 0)} active={filterCarrier === "others"} onClick={() => updateQueries({ buy: "", carrier: filterCarrier === "others" ? "" : "others", spot: "" })} />}</div>
        <p>{filtered ? `Showing ${points.length} of ${phasePoints.length} rounds in this phase.` : "Split the phase by buy type or by who carries the Op."}</p></section>
      <div className="oh-position-layout is-wide">
          <TacticalMap map={map} zones={mapZones} selected={selectedSpot && !selectedSpot.group ? selectedSpot.key : undefined} title={`${mapLabel(map.map_name)} · ${phaseLabels[phaseName]}`} onSelect={pickSpot}
            points={(showAll ? points : selectedPoints).map((item) => ({ index: item.index, row: item.row, u: item.u, v: item.v, dim: showAll && !inSelected(item) }))}
            onOpenPoint={(row) => openRound(row, exportZone?.share.pattern)}
            aside={<section className="oh-spots-card is-docked"><div className="oh-subhead"><strong>SPOTS · {phaseLabels[phaseName]}</strong><span>{list.total} rounds</span></div>
          {list.spots.map((spot) => <button className={`oh-spot-row${spot.key === selectedKey ? " is-selected" : ""}`} key={spot.key} type="button" aria-pressed={spot.key === selectedKey} onClick={() => pickSpot(spot.key)}>
            <span><strong>{spotLabel(spot)}</strong><small>{spot.group ? `Tied: ${spot.zones.join(", ")}` : `${outsideOf(spot.key) ? "Outside" : "On site"}${spot.tiedForFirst ? " · tied for first" : ""}`}</small></span>
            <b>{spot.count}/{list.total}</b><ShareBar share={makeShare(spot.count, list.total, profile.header.level)} color={spot.key === selectedKey ? "op" : "purple"} /></button>)}
          {list.other.count > 0 && <button className={`oh-spot-row is-other${selectedKey === OTHER_SPOT ? " is-selected" : ""}`} type="button" aria-pressed={selectedKey === OTHER_SPOT} onClick={() => pickSpot(OTHER_SPOT)}><span><strong>Other zones</strong><small>{list.other.zones} zones, fewer rounds each</small></span><b>{list.other.count}/{list.total}</b></button>}
          <div className="oh-position-totals"><EdgeTile label="OUTSIDE THE SITE" color="op" value={`${outside}/${list.total}`} /><EdgeTile label="ON SITE OR BEHIND" color="purple" value={`${list.total - outside}/${list.total}`} /></div></section>}
            action={<button className="oh-switch" type="button" aria-pressed={showAll} onClick={() => updateQuery("rounds", showAll ? "" : "all")}><span aria-hidden="true" />Show all rounds</button>} />
        <div className="oh-position-details">
          <section className="oh-selected-card"><p className="oh-kicker">SELECTED SPOT</p><h2>{spotLabel(selectedSpot)}</h2><strong>{selectedPoints.length}<small>/{list.total}</small></strong>
            <p>{sideLine}</p>
            {spotCarrier && <p>{spotCarrier} carried it in {spotCarrierCount} of these {selectedPoints.length}.</p>}
            {exportZone?.share.pattern ? <Link className="oh-text-link" to={href("/rounds", { pattern: exportZone.share.pattern, round: undefined })}>All {exportZone.share.count} rounds behind this spot →</Link>
              : <p className="oh-muted">Open each round from the map or from the match-by-match grid.</p>}
          </section>
          <MatchGrid points={points} inSelected={inSelected} label={spotLabel(selectedSpot)} subject={!selectedSpot ? "the other zones" : selectedSpot.group ? `those ${selectedSpot.zones.length} zones` : selectedSpot.key} onOpen={(row) => openRound(row, exportZone?.share.pattern)} />
        </div></div>
    </div>;
  }}</ProfileGate>;
}

function MatchGrid({ points, inSelected, label, subject, onOpen }: { points: PhaseRound[]; inSelected(item: PhaseRound): boolean; label: string; subject: string; onOpen(row: RoundRow): void }) {
  const games = new Map<string, PhaseRound[]>();
  for (const item of points) games.set(item.row.game_id, [...(games.get(item.row.game_id) ?? []), item]);
  const matches = [...games].map(([gameId, items]) => ({ gameId, date: items.reduce((latest, item) => item.row.date > latest ? item.row.date : latest, ""), rival: items[0].row.rival, items: items.sort((a, b) => a.row.number - b.row.number) }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.gameId.localeCompare(a.gameId));
  const recency: MapRecency[] = matches.map((match) => ({ gameId: match.gameId, date: match.date, count: match.items.filter(inSelected).length, total: match.items.length }));
  const recent = recentHalf(recency);
  return <section className="oh-match-grid" aria-label="Match by match">
    <div className="oh-match-grid-head"><h2>MATCH BY MATCH · NEWEST FIRST</h2><span><i className="is-hit" />{label}<i />Somewhere else<span>One square per round with an Op in this phase</span></span></div>
    {recent && <p className="oh-match-grid-summary"><strong>{recent.count} of the {recent.total}</strong> rounds in {subject} come from the {recent.recentMatches} most recent of {recent.matches} matches.</p>}
    <div className="oh-match-grid-rows">{matches.map((match) => {
      const hits = match.items.filter(inSelected).length;
      return <div className="oh-match-grid-row" key={match.gameId}>
        <span className="oh-match-grid-label"><strong>{formatDate(match.date)}</strong><small>vs {match.rival}</small></span>
        <span className="oh-match-grid-cells">{match.items.map((item) => <button key={`${item.row.game_id}-${item.row.number}`} type="button" className={inSelected(item) ? "is-hit" : undefined} aria-label={`Round ${item.row.number} vs ${match.rival}, ${item.zone}, ${item.row.won ? "won" : "lost"}`} title={`R${item.row.number} · ${item.zone} · ${item.row.won ? "won" : "lost"}`} onClick={() => onOpen(item.row)} />)}</span>
        <span className={hits ? "oh-match-grid-count" : "oh-match-grid-count is-zero"}>{hits}/{match.items.length}</span>
      </div>;
    })}</div>
  </section>;
}

function makeShare(count: number, total: number, level: Profile["header"]["level"], pattern?: string, matches = 0): Share {
  return { count, total, matches, level, pattern: pattern ?? "" };
}

function FilterChip({ label, active, onClick, count }: { label: string; active: boolean; onClick(): void; count?: number }) {
  return <button type="button" className="oh-filter-chip" aria-pressed={active} disabled={count === 0 && !active} onClick={onClick}>{label}{count !== undefined && <> <span className="oh-filter-count">{count}</span></>}</button>;
}

function FirstContactPage() {
  const { href, updateQuery, search } = useDashboard();
  const outcome = search.get("outcome") ?? "operator_kill";
  return <ProfileGate>{(selected, map) => {
    const profile = selected.combination.profile;
    const fk = profile.first_kill;
    const rows = combinationRows(selected.document.rows, selected.combination.evidence["header.operator_rounds"]);
    const options = [
      { key: "operator_kill", label: "FIRST KILL WITH THE OP", share: fk.operator_kill, color: "op", title: "The first kill of the round is made by any player on the team with the Operator." },
      { key: "carrier_dies_first", label: "CARRIER DIES FIRST", share: fk.carrier_dies_first, color: "blue", title: "The Operator carrier is the round's first death." },
      { key: "other", label: "SOMETHING ELSE", share: fk.other, color: "other", title: "The first kill is neither an Operator kill by the team nor the carrier's first death." },
    ];
    const chosen = options.find((item) => item.key === outcome) ?? options[0];
    const deathZones = zonesWithOther(fk.death_zones, fk.carrier_deaths);
    const maximumDeathPhase = [...fk.death_phases].sort((a, b) => b.share.count - a.share.count)[0];
    return <div className="oh-page"><PageHeader number="03 · FIRST CONTACT" title="WHO WINS THE FIRST DUEL" subtitle="First-kill outcomes, carrier deaths and the evidence rounds behind them." /><ProfileSampleLine profile={profile} />
      <div className="oh-contact-summary"><StackedBar items={options.map((item) => ({ label: item.label, share: item.share, color: item.color }))} /><div className="oh-contact-cards">{options.map((item) => <article key={item.key} className={`oh-contact-card is-${item.color}${chosen.key === item.key ? " is-selected" : ""}`}><button type="button" title={item.title} aria-pressed={chosen.key === item.key} className="oh-contact-select" onClick={() => updateQuery("outcome", item.key)}><span>{item.label}</span><strong>{item.share.count}<small>/{item.share.total}</small></strong><span>{item.share.total ? Math.round(item.share.count / item.share.total * 100) : 0}% of Op rounds · {item.share.matches} matches</span><SampleBadge level={item.share.level} /><MapByMap compact rows={rows} metric={{ kind: "first-kill", outcome: item.key as "operator_kill" | "carrier_dies_first" | "other", share: item.share }} /></button><Link className="oh-contact-evidence" to={href("/rounds", { pattern: item.share.pattern, round: undefined })}>View evidence →</Link></article>)}</div>
        <EdgeTile label="SELECTED RESULT" color="op" value={`${chosen.share.count}/${chosen.share.total}`}><p>{chosen.label}</p><Link to={href("/rounds", { pattern: chosen.share.pattern, round: undefined })}>Open the {chosen.share.count} rounds →</Link></EdgeTile>
      </div>
      <div className="oh-first-contact-grid"><div><TacticalMap map={map} zones={deathZones.map((zone) => ({ name: zone.name, share: makeShare(zone.count, fk.carrier_deaths, profile.header.level), outside_site: zone.outsideSite ?? false }))} deaths title="WHERE THE CARRIER DIES" /><p className="oh-map-caption">{fk.carrier_deaths} carrier deaths · {profile.header.operator_rounds.count} Operator rounds in sample{deathZones.some((zone) => zone.name === "Other zones") && ` · Other zones: ${deathZones.find((zone) => zone.name === "Other zones")?.count}`}</p></div>
        <section className="oh-death-phases oh-panel"><p className="oh-kicker">WHEN THE CARRIER DIES</p><h2>Death phase</h2>{fk.death_phases.map((item) => <div className="oh-phase-bar" key={item.name}><span>{phaseLabels[item.name] ?? item.name}</span><div><i className={item === maximumDeathPhase ? "is-peak" : ""} style={{ width: `${item.share.total ? item.share.count / item.share.total * 100 : 0}%` }} /></div><b>{item.share.count}/{item.share.total}</b></div>)}{maximumDeathPhase && <EdgeTile label="MOST DEATHS COME" color="blue" value={`${phaseLabels[maximumDeathPhase.name] ?? maximumDeathPhase.name} · ${maximumDeathPhase.share.count}/${maximumDeathPhase.share.total}`} />}
          <div className="oh-two-metrics"><Figure label="Rounds with at least one Op kill" share={fk.rounds_with_operator_kill} href={shareEvidenceHref(fk.rounds_with_operator_kill, href)} /><div className="oh-figure"><span className="oh-figure-label">Operator kills in total</span><strong className="oh-figure-value">{fk.operator_kills}</strong></div></div>
        </section></div>
    </div>;
  }}</ProfileGate>;
}

function EconomyPage() {
  const { demo, search, updateQuery, openRound, href } = useDashboard();
  const selectedRound = search.get("round") ?? "";
  return <ProfileGate>{(selected) => {
    const { profile, evidence } = selected.combination;
    const rows = [...selected.document.rows].sort((a, b) => b.date.localeCompare(a.date) || b.number - a.number);
    const grouped = groupRowsByMap(rows);
    const selectedRow = rows.find((row) => replayRoundKey(row.game_id, row.number) === selectedRound);
    const afford = new Set(evidence["economy.could_afford"]?.rounds ?? []);
    const rowIndices = new Map(selected.document.rows.map((row, index) => [replayRoundKey(row.game_id, row.number), index]));
    const replayKeys = replayRoundKeys(selected.combination);
    return <div className="oh-page"><PageHeader number="04 · ECONOMY" title="WHEN THE OPERATOR SHOWS UP" subtitle="Buy-type presence, inferred acquisitions and continuity between defensive rounds." /><ProfileSampleLine profile={profile} />
      <div className="oh-economy-layout"><section className="oh-economy-main"><section className="oh-economy-grid oh-panel"><div className="oh-subhead"><strong>ROUND-BY-ROUND · NEWEST MAP FIRST</strong><span>Rows are defensive rounds · no match score in this export</span></div><div className="oh-economy-scroll">{grouped.map((group) => <div className="oh-economy-map-row" key={group.gameId}><div className="oh-economy-map-label"><strong>vs {group.rows[0]?.rival}</strong><time>{group.date}</time></div><div className="oh-economy-cells">{group.rows.sort((a, b) => a.number - b.number).map((row) => {
          const index = rowIndices.get(replayRoundKey(row.game_id, row.number)) ?? -1;
          const deduction = !row.carrier && afford.has(index);
          const isSelected = replayRoundKey(row.game_id, row.number) === selectedRound;
          return <button key={`${row.game_id}-${row.number}`} type="button" className={`oh-economy-cell${row.carrier ? " has-op" : deduction ? " is-deduction" : ""}${isSelected ? " is-selected" : ""}`} aria-label={`Round ${row.number}, ${row.carrier ? `Operator carried by ${row.carrier}` : deduction ? "could afford Operator deduction" : "no Operator"}`} onClick={() => updateQuery("round", replayRoundKey(row.game_id, row.number))}><span>{({ pistol: "P", eco: "E", force: "F", full: "B" } as Record<string, string>)[row.round_type] ?? "?"}</span></button>;
        })}</div></div>)}</div></section>
        {selectedRow ? <section className="oh-round-detail"><p className="oh-kicker">ROUND {selectedRow.number} · {selectedRow.date}</p>{selectedRow.carrier ? <p>{selectedRow.carrier} ({selectedRow.agent ?? "agent n/a"}) · {selectedRow.opening_zone ?? "No opening position"} · {resultLabels[selectedRow.first_kill ?? ""] ?? "No first-kill result"}</p> : afford.has(rowIndices.get(selectedRound) ?? -1) ? <p><strong>DEDUCTION</strong> · The usual carrier could afford an Op and the team did not carry one.</p> : <p>No Operator on the team this round.</p>}<button className="oh-button" type="button" disabled={!replayKeys.has(selectedRound)} onClick={() => openRound(selectedRow)}>{replayKeys.has(selectedRound) ? "Watch the round" : demo ? "Replay not in the demo" : "Replay not in this export"}</button></section> : <p className="oh-muted">Select a round to inspect its data.</p>}</section>
          <aside className="oh-economy-sidebar"><section className="oh-panel"><p className="oh-kicker">PRESENCE BY BUY</p><h2>Operator rounds</h2>{profile.economy.by_round_type.map((item) => <div className="oh-econ-share" key={item.name}><span>{item.name}</span><b>{item.share.count}/{item.share.total}</b><ShareBar share={item.share} color="gold" /><small>{item.share.matches} matches · <SampleBadge level={item.share.level} /></small></div>)}</section>
            <section className="oh-panel"><p className="oh-kicker">BETWEEN ROUNDS</p><Figure label="Ends the round with an Op" share={profile.economy.ends_with_operator} href={shareEvidenceHref(profile.economy.ends_with_operator, href)} /><Figure label="Still has it next round" share={profile.economy.has_it_next_round} href={shareEvidenceHref(profile.economy.has_it_next_round, href)} /><h3>ORIGIN · DEDUCTION</h3>{profile.economy.origin_deduction.map((item) => <Figure key={item.name} label={`DEDUCTION · ${item.name}`} share={item.share} href={shareEvidenceHref(item.share, href)} />)}</section>
            {profile.economy.could_afford_not_carried_deduction && <DeductionNote share={profile.economy.could_afford_not_carried_deduction}>Could afford it, skipped it: {profile.economy.could_afford_not_carried_deduction.count}/{profile.economy.could_afford_not_carried_deduction.total}. The usual carrier could afford an Op, by the export's criterion, and the team did not carry one.</DeductionNote>}
          </aside></div>
    </div>;
  }}</ProfileGate>;
}

function groupRowsByMap(rows: RoundRow[]): Array<{ gameId: string; date: string; rows: RoundRow[] }> {
  const groups = new Map<string, RoundRow[]>();
  for (const row of rows) groups.set(row.game_id, [...(groups.get(row.game_id) ?? []), row]);
  return [...groups].map(([gameId, group]) => ({ gameId, date: group[0]?.date ?? "", rows: group })).sort((a, b) => b.date.localeCompare(a.date));
}

function RoundsPage() {
  const { search, demo, updateQuery, updateQueries, openRound } = useDashboard();
  const pattern = search.get("pattern") ?? "";
  const view = search.get("view") ?? "matches";
  const roundKey = search.get("round") ?? "";
  return <ProfileGate>{(selected, map) => {
    const combination = selected.combination;
    const evidence = pattern ? combination.evidence[pattern] : undefined;
    const rowEntries = evidence ? evidence.rounds.flatMap((index) => {
      const row = selected.document.rows[index];
      return row ? [{ row, matched: evidence.matched.includes(index) }] : [];
    }) : selected.document.rows.map((row) => ({ row, matched: true }));
    const matches = rowEntries.filter((item) => item.matched);
    const exceptions = rowEntries.filter((item) => !item.matched);
    const shown = view === "exceptions" ? exceptions : matches;
    const selectedEntry = rowEntries.find((item) => replayRoundKey(item.row.game_id, item.row.number) === roundKey);
    const replayKeys = replayRoundKeys(combination);
    // The rows of the active tab go first, so the shortcuts match the list beside them.
    const withReplay = [...shown, ...(view === "exceptions" ? matches : exceptions)].filter((item) => replayKeys.has(replayRoundKey(item.row.game_id, item.row.number)));
    const partialReplays = withReplay.length < rowEntries.length;
    // Rounds of this map with a replay, offered when none of the listed ones has it.
    const elsewhere = withReplay.length ? [] : selected.document.rows.filter((row) => replayKeys.has(replayRoundKey(row.game_id, row.number))).map((row) => ({ row, matched: true }));
    const share = evidence?.share;
    const operatorOutcome: "operator_kill" | "carrier_dies_first" | "other" | undefined = pattern === "first_kill.operator_kill" ? "operator_kill" : pattern === "first_kill.carrier_dies_first" ? "carrier_dies_first" : pattern === "first_kill.other" ? "other" : undefined;
    const zone = combination.profile.opening[0]?.zones.find((item) => item.share.pattern === pattern);
    const patternMetric: RecencyMetric | undefined = operatorOutcome
      ? { kind: "first-kill" as const, outcome: operatorOutcome, share: combination.profile.first_kill[operatorOutcome] }
      : zone ? { kind: "opening" as const, zone: zone.name, share: zone.share } : undefined;
    return <div className="oh-page"><PageHeader number="05 · EVIDENCE" title="THE ROUNDS BEHIND THE CALL" subtitle={demo && partialReplays && withReplay.length ? "Every pattern is grounded in rounds. The public demo has the replay of a few of them, marked in the list." : "Every pattern is grounded in rounds. Select one to inspect its data and, when it is included, its replay."} /><ProfileSampleLine profile={combination.profile} />
      <div className="oh-evidence-heading"><div><span>Pattern</span><strong>{evidence?.label ?? (pattern ? pattern : "All defensive rounds")}</strong>{share && <b>{share.count}/{share.total}</b>}{patternMetric && <MapByMap compact rows={combinationRows(selected.document.rows, combination.evidence["header.operator_rounds"])} metric={patternMetric} />}</div><SegmentedControl label="Evidence rows" value={view} options={[{ value: "matches", label: `Matches ${matches.length}` }, { value: "exceptions", label: `Exceptions ${exceptions.length}` }]} onChange={(value) => updateQuery("view", value)} /></div>
      {pattern && !evidence && <p className="oh-empty-copy">This pattern is not present in the current export.</p>}
      <div className="oh-rounds-layout"><div className="oh-table-scroll"><table className="oh-table oh-rounds-table"><thead><tr><th>Round</th><th>Buy</th><th>Op opens</th><th>First kill</th><th>Result</th></tr></thead><tbody>{shown.map(({ row, matched }) => { const key = replayRoundKey(row.game_id, row.number); const active = key === roundKey; return <tr key={key} className={`${row.won ? "is-won" : "is-lost"}${active ? " is-selected" : ""}`} onClick={() => openRound(row, pattern || undefined)}><td><button type="button" className="oh-row-button" aria-current={active ? "true" : undefined} onClick={(event) => { event.stopPropagation(); openRound(row, pattern || undefined); }}>R{row.number} · {row.date} · vs {row.rival}</button>{partialReplays && replayKeys.has(key) && <span className="oh-replay-chip">Replay</span>}</td><td>{row.round_type}</td><td><span className={matched ? "oh-pattern-chip is-match" : "oh-pattern-chip"}>{row.opening_zone ?? "—"}</span></td><td>{resultLabels[row.first_kill ?? ""] ?? "—"}</td><td>{row.won ? "Won" : "Lost"}</td></tr>; })}</tbody></table>{shown.length === 0 && <p className="oh-empty-copy">No {view} rounds for this pattern.</p>}</div>
        <RoundReplay selected={selectedEntry} map={map} available={demo || partialReplays ? withReplay : []} complete={!partialReplays} elsewhere={elsewhere} onOpen={(row) => openRound(row, pattern || undefined)} onOpenElsewhere={(row) => updateQueries({ pattern: "", view: "", round: replayRoundKey(row.game_id, row.number) })} hasReplay={Boolean(selectedEntry && replayKeys.has(replayRoundKey(selectedEntry.row.game_id, selectedEntry.row.number)))} /></div>
    </div>;
  }}</ProfileGate>;
}

/** The list marks every round with a replay; the buttons beside it are only a shortcut. */
const MAX_REPLAY_BUTTONS = 6;

function RoundReplay({ selected, map, hasReplay, available, complete, elsewhere, onOpen, onOpenElsewhere }: { selected?: { row: RoundRow; matched: boolean }; map: MapDocument; hasReplay: boolean; available: Array<{ row: RoundRow; matched: boolean }>; complete: boolean; elsewhere: Array<{ row: RoundRow; matched: boolean }>; onOpen(row: RoundRow): void; onOpenElsewhere(row: RoundRow): void }) {
  const { demo, demoReplays, source, teamId, mapName, profileFilters } = useDashboard();
  const [replay, setReplay] = useState<Replay | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "missing" | "error">("idle");
  const roundKey = selected ? replayRoundKey(selected.row.game_id, selected.row.number) : "";
  useEffect(() => {
    if (!selected || !hasReplay) { setReplay(null); setState(roundKey ? "missing" : "idle"); return; }
    let active = true;
    setState("loading");
    source.getRoundReplay(teamId, mapName, profileFilters, selected.row.game_id, selected.row.number).then((value) => {
      if (active) { setReplay(value); setState("idle"); }
    }).catch((error: unknown) => {
      if (active) { setReplay(null); setState(error instanceof Error && error.name === "MissingDataError" ? "missing" : "error"); }
    });
    return () => { active = false; };
  }, [hasReplay, mapName, profileFilters, roundKey, selected, source, teamId]);
  const listed = available.length ? available : elsewhere;
  const open = available.length ? onOpen : onOpenElsewhere;
  // With a replay in every row, a long list needs no shortcuts.
  const examples = listed.length > 0 && !(complete && listed.length > MAX_REPLAY_BUTTONS) && <div className="oh-replay-examples"><p>{listed.length > MAX_REPLAY_BUTTONS ? "Some rounds with a replay:" : available.length ? "Rounds here with a replay:" : "Other rounds on this map with a replay:"}</p>{listed.slice(0, MAX_REPLAY_BUTTONS).map(({ row, matched }) => <button className="oh-button" type="button" key={replayRoundKey(row.game_id, row.number)} onClick={() => open(row)}>R{row.number} vs {row.rival}{available.length > 1 && available.some((item) => item.matched !== matched) ? ` · ${matched ? "fits" : "exception"}` : ""}</button>)}</div>;
  return <aside className="oh-replay-card"><p className="oh-kicker">2D REPLAY</p>{selected ? <><h2>R{selected.row.number} · VS {selected.row.rival}</h2><span className={`oh-pattern-pill${selected.matched ? " is-match" : ""}`}>{selected.matched ? "Fits the pattern" : "Exception"}</span>{state === "loading" && <p role="status">Loading replay…</p>}{state === "missing" && <><p>{demo ? `This replay is not part of the public demo${demoReplays && !listed.length ? `, which has a few on ${demoReplays}` : ""}. The full tool has one for every defensive round.` : "Replay not in this export."}</p>{examples}</>}{state === "error" && <p role="alert">Could not load this replay.</p>}{replay && <DashboardReplayPlayer map={map} replay={replay} />}</> : <><p>{demo && !available.length ? `The public demo has no replays for these rounds${demoReplays && !elsewhere.length ? `; it has a few on ${demoReplays}` : ""}. The full tool has one for every defensive round.` : `Select a round to view its replay.${complete ? "" : " Only the rounds marked “Replay” have one."}`}</p>{examples}</>}</aside>;
}

function IGLSheetPage() {
  const { href, team, mapName, roster, reliability } = useDashboard();
  const notesKey = `${team?.team_id ?? ""}:${mapName}:${roster}`;
  const [notes, setNotes] = useState<CoachNotes>({ signal: "", response: "", drop: "", updated_at: "" });
  const [noteStatus, setNoteStatus] = useState("Loading notes…");
  const [noteError, setNoteError] = useState("");
  const [copied, setCopied] = useState(false);
  const [loadedKey, setLoadedKey] = useState("");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!team) return;
    let active = true;
    setDirty(false);
    setNoteStatus("Loading notes…");
    loadNotes(team.team_id, mapName, roster).then((result) => {
      if (!active) return;
      setNotes(result.notes); setNoteStatus(result.storage === "browser" ? "Saved in this browser only" : `Saved for ${team.team_name} on ${mapName}`); setLoadedKey(notesKey);
    });
    return () => { active = false; };
  }, [mapName, notesKey, roster, team]);
  useEffect(() => {
    if (!team || loadedKey !== notesKey || !dirty) return;
    setNoteStatus("Saving…"); setNoteError("");
    const timer = window.setTimeout(() => {
      saveNotes(team.team_id, mapName, roster, { signal: notes.signal, response: notes.response, drop: notes.drop }).then((result) => {
        setNotes(result.notes); setNoteStatus(result.storage === "browser" ? "Saved in this browser only" : `Saved for ${team.team_name} on ${mapName}`);
      }).catch((error: unknown) => { setNoteError(error instanceof Error ? error.message : "Could not save notes."); setNoteStatus("Not saved"); });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [dirty, loadedKey, mapName, notes.drop, notes.response, notes.signal, notesKey, roster, team]);
  return <ProfileGate>{(selected) => {
    const { profile } = selected.combination;
    const rows = combinationRows(selected.document.rows, selected.combination.evidence["header.operator_rounds"]);
    const opening = profile.opening;
    const carrier = profile.header.main_carrier;
    const full = profile.economy.by_round_type.find((item) => item.name.toLowerCase().includes("full"));
    const deaths = [...profile.first_kill.death_phases].sort((a, b) => b.share.count - a.share.count)[0];
    const statements: Array<{ n: number; color: string; phrase: string; subtitle: string; share: Share; label?: ReliabilityLabel; metric?: RecencyMetric; several?: boolean }> = [];
    const openingPhase = opening.find((item) => item.phase === "0-20s");
    const latePhase = opening.find((item) => item.phase === "40s-plant");
    const firstOpening = openingPhase?.zones[0];
    const openingCall = phaseReading(selected, openingPhase, rows).call;
    const lateCall = phaseReading(selected, latePhase, rows).call;
    const holdOpening = opening.find((item) => item.phase === "20-40s")?.holds_opening_zone;
    const lateZone = latePhase?.zones[0];
    const affordability = profile.economy.could_afford_not_carried_deduction;
    const currentRoster = rosterStatus(selected.document, carrier);
    const call = carrierCall({
      operatorRounds: profile.header.operator_rounds.count,
      minimumTrainingRounds: reliability?.constants.minimum_training_rounds,
      carrier: carrierTies(rows, carrier),
      recent: recentCarrier(rows, currentRosterNames(selected.document)),
      roster: currentRoster,
    });
    if (call.kind !== "none") statements.push({
      n: 1,
      color: "op",
      phrase: carrierPhrase(call),
      subtitle: call.recent ? `Most recent with the Op${call.recent.agents.length ? ` · on ${agentList(call.recent.agents)}` : ""} · overall ${call.names.join(" and ")} ${call.count}/${call.total}`
        : call.names.length > 1 ? "Tied on Op rounds, same figure for each"
          : `${carrier?.agents.length ? `On ${agentList(carrier.agents.map((item) => ({ name: item.name, count: item.share.count })))}` : "Defense rounds with the Op"}${call.standIn ? ` · last ${RECENT_CARRIER_MATCHES} matches with the Op: ${call.standIn.name} ${call.standIn.count}/${call.standIn.total}, not in the current roster` : ""}`,
      share: call.recent ? makeShare(call.recent.count, call.recent.total, profile.header.level, undefined, RECENT_CARRIER_MATCHES) : carrier?.share ?? profile.header.operator_rounds,
      label: call.showTag ? readingReliability(reliability, "carrier", roster).label : undefined,
    });
    const levelNote = (zones: ZoneCall) => zones.tied ? " · tied, same figure for each" : " · within one round, highest figure shown";
    if (firstOpening && openingCall) {
      const several = openingCall.names.length > 1;
      const phrase = openingCall.kind === "always" ? `Always opens at ${openingCall.headline}` : openingCall.kind === "many" ? `No fixed opening spot: ${openingCall.names.length} zones ${openingCall.tied ? "tied" : "nearly tied"}` : `Most often opens at ${openingCall.headline}`;
      statements.push({ n: 2, color: "op", phrase, subtitle: several ? `First 20 s${levelNote(openingCall)}` : `First 20 s · ${firstOpening.outside_site ? "outside the site" : "on site or behind"}`, share: firstOpening.share, label: readingReliability(reliability, "position:0-20s", roster).label, metric: several ? undefined : { kind: "opening", zone: firstOpening.name, share: firstOpening.share }, several });
    }
    if (holdOpening?.total) statements.push({ n: 3, color: "purple", phrase: "Holds its opening spot until 40 s", subtitle: "Opening position held into the next phase", share: holdOpening, label: readingReliability(reliability, "holds-opening", roster).label });
    if (lateZone && lateCall) {
      const several = lateCall.names.length > 1;
      const phrase = lateCall.kind === "always" ? `After 40 s, always at ${lateCall.headline}` : lateCall.kind === "many" ? `After 40 s, no fixed spot: ${lateCall.names.length} zones ${lateCall.tied ? "tied" : "nearly tied"}` : `After 40 s, most often at ${lateCall.headline}`;
      statements.push({ n: 4, color: "blue", phrase, subtitle: `40 s → plant${several ? levelNote(lateCall) : ""}`, share: lateZone.share, label: readingReliability(reliability, "position:40s-plant", roster).label, several });
    }
    if (profile.first_kill.operator_kill.total > 0) statements.push({ n: 5, color: "op", phrase: "Gets the first kill with the Op", subtitle: "Any player of the team, first kill of the round", share: profile.first_kill.operator_kill, label: readingReliability(reliability, "first-kill:operator", roster).label, metric: { kind: "first-kill", outcome: "operator_kill", share: profile.first_kill.operator_kill } });
    if (profile.first_kill.carrier_dies_first.total > 0) statements.push({ n: 6, color: "blue", phrase: "Carrier dies first", subtitle: deaths ? `Most deaths: ${phaseLabels[deaths.name] ?? deaths.name}` : "Carrier death phase not recorded", share: profile.first_kill.carrier_dies_first, label: readingReliability(reliability, "first-kill:carrier", roster).label, metric: { kind: "first-kill", outcome: "carrier_dies_first", share: profile.first_kill.carrier_dies_first } });
    if (full?.share.total) {
      const ratio = full.share.count / full.share.total;
      const phrase = ratio === 1 ? "Op on every full buy" : full.share.count === 0 ? "No Op on full buys" : ratio > .5 ? "Op on most full buys" : "Op on some full buys";
      statements.push({ n: 7, color: "gold", phrase, subtitle: `Still has it next round ${profile.economy.has_it_next_round.count}/${profile.economy.has_it_next_round.total}`, share: full.share, label: readingReliability(reliability, "buy:full", roster).label });
    }
    if (affordability && affordability.count > 0) statements.push({ n: 8, color: "gold", phrase: "Could afford it and skipped it", subtitle: "DEDUCTION · Based on the export's affordability criterion", share: affordability, label: "Not tested" });
    const text = `${team?.team_name ?? profile.header.team_name} · ${profile.header.map_name}\n${statements.map((item) => `${item.n}. ${item.phrase} — ${item.share.count}/${item.share.total} · ${item.share.matches} matches · ${item.subtitle}${item.label ? ` · ${item.label}` : ""}`).join("\n")}\n\nCoach notes\nSignal: ${notes.signal}\nResponse: ${notes.response}\nWhen to drop it: ${notes.drop}`;
    const copyText = async () => {
      try {
        if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser.");
        await navigator.clipboard.writeText(text);
        setNoteError(""); setCopied(true); window.setTimeout(() => setCopied(false), 1800);
      } catch (error) {
        setNoteError(error instanceof Error ? error.message : "Could not copy the IGL sheet.");
      }
    };
    return <div className="oh-page oh-igl-sheet"><PageHeader number="06 · IGL SHEET" title={`${profile.header.team_name.toUpperCase()}’S OP ON ${profile.header.map_name.toUpperCase()}`} subtitle="One screen for the IGL before the match. Figures from the export, notes from the staff." aside={<div className="oh-page-actions"><button className="oh-button" type="button" onClick={() => void copyText()}>{copied ? "Copied" : "Copy as text"}</button><button className="oh-button oh-button-primary" type="button" onClick={() => window.print()}>Export PDF</button></div>} />
      <div className="oh-igl-strip"><EdgeTile label="SAMPLE" value={`${profile.header.level} · ${new Set(rows.map((row) => row.game_id)).size} maps · ${profile.header.operator_rounds.count} Op rounds`} /><EdgeTile label="MAIN CARRIER" value={!call.names.length ? "No carrier" : call.recent ? call.recent.name : call.shared ? "No fixed carrier" : call.names[0]}>{call.recent ? <small>in the last {RECENT_CARRIER_MATCHES} matches</small> : call.names.length === 1 && !call.shared && currentRoster.kind === "not-current" && <small>not in the current roster</small>}</EdgeTile><EdgeTile label="WINDOW" value={`${profile.header.first_date ?? "—"} — ${profile.header.last_date ?? "—"}`} /></div>
      <div className="oh-igl-layout"><section className="oh-what-data oh-panel"><p className="oh-kicker">WHAT THE DATA SAYS</p>{statements.map((item) => <Link className={`oh-igl-statement is-${item.color}`} key={item.n} to={href("/rounds", { pattern: item.several ? undefined : item.share.pattern || undefined, round: undefined })}><span className="oh-igl-number">{item.n}</span><span className="oh-igl-copy"><strong>{item.phrase}</strong><small>{item.subtitle} · {item.share.matches} matches</small>{item.label && <ReliabilityTag label={item.label} />}{"metric" in item && item.metric && <MapByMap compact rows={rows} metric={item.metric} />}</span><b>{item.share.count}<small>/{item.share.total}</small></b></Link>)}</section>
        <CoachNotesPanel notes={notes} onChange={(value) => { setDirty(true); setNotes(value); }} status={noteStatus} error={noteError} />
      </div>
    </div>;
  }}</ProfileGate>;
}

function CoachNotesPanel({ notes, onChange, status, error }: { notes: CoachNotes; onChange(notes: CoachNotes): void; status: string; error: string }) {
  return <section className="oh-coach-notes"><p className="oh-kicker">COACH NOTES</p><h2>Written by the staff, saved per opponent and map.</h2><p>Not from the export.</p>
    <label className="is-signal">SIGNAL<textarea value={notes.signal} placeholder="What tells us the pattern is on this round" onChange={(event) => onChange({ ...notes, signal: event.target.value })} /></label>
    <label className="is-response">RESPONSE<textarea value={notes.response} placeholder="What we do about it" onChange={(event) => onChange({ ...notes, response: event.target.value })} /></label>
    <label className="is-drop">WHEN TO DROP IT<textarea value={notes.drop} placeholder="What tells us they have adapted" onChange={(event) => onChange({ ...notes, drop: event.target.value })} /></label>
    <p className={error ? "oh-notes-status is-error" : "oh-notes-status"} role={error ? "alert" : "status"}><span aria-hidden="true">{error ? "!" : "✓"}</span>{error || status}</p>
  </section>;
}
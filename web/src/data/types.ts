export type SampleLevel = "low" | "medium" | "solid";
export type RosterFilter = "all" | "current";
export type PeriodFilter = "all" | "6m" | "3m";
export type PatchFilter = "all" | "latest";

export interface CoachNotes {
  signal: string;
  response: string;
  drop: string;
  updated_at: string;
}

export interface Share {
  count: number;
  total: number;
  matches: number;
  level: SampleLevel;
  pattern: string;
}

export interface Manifest {
  schema_version: number;
  mode: "full" | "demo";
  /** Public demo only: how many round replays it has on each map. */
  demo_replays?: Record<string, number>;
  maps: Record<string, { path: string; last_date: string }>;
  combinations: string[];
  filters: { roster: RosterFilter[]; period: PeriodFilter[]; patch: PatchFilter[] };
  teams_path: string;
  reliability_path?: string | null;
}

export interface TeamSummary {
  team_id: string;
  team_name: string;
  map_name: string;
  path: string;
  defense_rounds: number;
  matches: number;
  sample_level: SampleLevel;
  /** Defense rounds with an Operator on this map; the sample level counts these rounds. Absent in older exports. */
  operator_rounds?: number;
  /** Date of the team's latest defensive round on this map. Absent in older exports. */
  last_date?: string;
  /** Date of the team's latest map in the corpus, which defines "roster=current". */
  current_roster_date: string | null;
}

export interface MapCallout {
  name: string;
  u: number;
  v: number;
  outside_site: boolean;
}

export interface MapDocument {
  map_name: string;
  callouts: MapCallout[];
  minimap: string | null;
  operator_agents?: OperatorAgent[];
}

export interface OperatorAgent {
  agent: string;
  operator_rounds: number;
  defense_rounds: number;
  rate: number;
}

export interface ReliabilityRow {
  metric: string;
  kind: "choice" | "brier";
  variant: string;
  distinct_teams: number;
  team_map_cases: number;
  rounds_evaluated: number;
  team_value: number | null;
  reference_value: number | null;
  difference: number | null;
  ci95: [number, number] | null;
  verdict: "repeats" | "not_shown" | "insufficient";
  agent_reference_value?: number | null;
  agent_difference?: number | null;
  agent_ci95?: [number, number] | null;
}

export interface ReliabilityDocument {
  schema_version: number;
  maps: string[];
  constants: { minimum_training_rounds?: number; [key: string]: number | undefined };
  results: ReliabilityRow[];
}

export interface RoundRow {
  agent: string | null;
  carrier: string | null;
  date: string;
  first_kill: string | null;
  game_id: string;
  number: number;
  opening_zone: string | null;
  patch: string | null;
  rival: string;
  round_type: string;
  series_id: string;
  won: boolean;
}

export interface ExportHeadline {
  text: string;
  pattern: string | null;
  zone?: string;
  count: number;
  total: number;
  matches: number;
  level: SampleLevel;
}

export interface EvidenceDocument {
  label: string;
  share: Share;
  rounds: number[];
  matched: number[];
}

export interface EvidenceRound {
  row: RoundRow;
  matched: boolean;
}

export interface EvidenceResult {
  label: string;
  share: Share;
  rounds: EvidenceRound[];
}

export interface ReplayReferences {
  matches: string[];
  exceptions: string[];
}

export interface ProfilePosition {
  row: number;
  phase: string;
  zone: string;
  u: number | null;
  v: number | null;
}

export interface FilterValues {
  period: Partial<Record<Exclude<PeriodFilter, "all">, { since: string; until: string }>>;
  patch: { latest: string | null };
}

export interface ProfileHeader {
  team_id: string;
  team_name: string;
  map_name: string;
  side: string;
  matches: number;
  defense_rounds: number;
  operator_rounds: Share;
  first_date: string | null;
  last_date: string | null;
  level: SampleLevel;
  patches: string[];
  warnings: string[];
  roster: NamedShare[];
  main_carrier: Carrier | null;
  filters: ExportFilters;
}

export interface ExportFilters {
  since: string | null;
  until: string | null;
  patch: string | null;
  roster: {
    player_ids: string[];
    names: string[];
    as_of: string;
    min_players: number;
  } | null;
}

export interface NamedShare {
  name: string;
  share: Share;
  outside_site?: boolean | null;
}

export interface Carrier {
  player_id: string;
  name: string;
  share: Share;
  agents: NamedShare[];
}

export interface OpeningZone {
  name: string;
  share: Share;
  outside_site: boolean;
}

export interface OpeningPhase {
  phase: string;
  zones: OpeningZone[];
  outside_site: Share;
  holds_opening_zone: Share | null;
}

export interface FirstKillProfile {
  operator_kill: Share;
  carrier_dies_first: Share;
  other: Share;
  carrier_deaths: number;
  death_zones: NamedShare[];
  death_phases: NamedShare[];
  operator_kills: number;
  rounds_with_operator_kill: Share;
}

export interface EconomyProfile {
  by_round_type: NamedShare[];
  origin_deduction: NamedShare[];
  ends_with_operator: Share;
  has_it_next_round: Share;
  could_afford_not_carried_deduction: Share | null;
}

export interface Profile {
  header: ProfileHeader;
  opening: OpeningPhase[];
  first_kill: FirstKillProfile;
  economy: EconomyProfile;
}

export interface ProfileCombination {
  headline: ExportHeadline;
  profile: Profile;
  evidence: Record<string, EvidenceDocument>;
  replays: Record<string, ReplayReferences>;
  round_replays: Record<string, string>;
  positions: ProfilePosition[];
}

export interface TeamMapDocument {
  team_id: string;
  map_name: string;
  current_roster_date: string | null;
  filter_values: FilterValues;
  rows: RoundRow[];
  combinations: Record<string, ProfileCombination>;
}

export interface ReplayPlayer {
  player_id: string;
  name: string;
  team_id: string;
  team_name: string;
  side: "attacker" | "defender";
  agent: string;
  operator_after_buy: boolean;
}

export interface ReplaySample {
  t: number;
  u: number;
  v: number;
}

export interface ReplayTrack {
  player_id: string;
  samples: ReplaySample[];
  death_t: number | null;
}

export interface ReplayEvent {
  t: number;
  kind: string;
  actor_id: string | null;
  target_id: string | null;
  detail: string | null;
  zone: string | null;
  at: [number, number] | null;
  from_at: [number, number] | null;
}

export interface Replay {
  series_id: string;
  game_id: string;
  map_name: string;
  patch: string;
  number: number;
  duration: number;
  plant_t: number | null;
  winner_team_id: string | null;
  round_types: Record<string, string>;
  players: ReplayPlayer[];
  tracks: ReplayTrack[];
  events: ReplayEvent[];
}

export interface ProfileFilters {
  roster: RosterFilter;
  period?: PeriodFilter;
  patch?: PatchFilter;
}

export interface SelectedProfile {
  document: TeamMapDocument;
  combination: ProfileCombination;
}

export interface DataSource {
  getManifest(): Promise<Manifest>;
  getReliability(): Promise<ReliabilityDocument | null>;
  getTeams(): Promise<TeamSummary[]>;
  getMap(mapName: string): Promise<MapDocument>;
  getProfile(team: string, map: string, filters: ProfileFilters): Promise<SelectedProfile>;
  getEvidence(
    team: string,
    map: string,
    filters: ProfileFilters,
    pattern: string,
  ): Promise<EvidenceResult>;
  getReplay(
    team: string,
    map: string,
    filters: ProfileFilters,
    pattern: string,
    kind: keyof ReplayReferences,
    index: number,
  ): Promise<Replay>;
  getRoundReplay(
    team: string,
    map: string,
    filters: ProfileFilters,
    gameId: string,
    round: number,
  ): Promise<Replay>;
}

export function replayRoundKey(gameId: string, round: number): string {
  return `${gameId}:${round}`;
}

export function combinationKey(filters: ProfileFilters): string {
  return `roster=${filters.roster}&period=${filters.period ?? "all"}&patch=${filters.patch ?? "all"}`;
}

export function replayRoundKeys(combination: ProfileCombination): Set<string> {
  const keys = new Set(Object.keys(combination.round_replays));
  if (keys.size) return keys;
  for (const references of Object.values(combination.replays)) {
    for (const path of [...references.matches, ...references.exceptions]) {
      const file = path.split("/").at(-1);
      const match = file?.match(/^(.+)-(\d+)\.json$/);
      if (match) keys.add(replayRoundKey(match[1], Number(match[2])));
    }
  }
  return keys;
}
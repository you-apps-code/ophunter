import type { SampleLevel, TeamSummary } from "./types";

/** An opponent on the landing page: one team with every map it has a profile on. */
export interface OpponentOption {
  teamId: string;
  teamName: string;
  /** Profiles of this team, best sample first. */
  maps: TeamSummary[];
  /** Latest date the team appears in the export, or null when the export has no dates. */
  lastDate: string | null;
}

/** Data older than this many months is flagged as possibly not the current team. */
export const STALE_MONTHS = 12;

const levelRank: Record<SampleLevel, number> = { solid: 2, medium: 1, low: 0 };
const collator = new Intl.Collator("en", { sensitivity: "base" });

/** Best map first: sample level, then rounds with an Operator, then defense rounds. */
export function sortOpponentMaps(maps: TeamSummary[]): TeamSummary[] {
  return [...maps].sort((a, b) =>
    levelRank[b.sample_level] - levelRank[a.sample_level]
    || (b.operator_rounds ?? -1) - (a.operator_rounds ?? -1)
    || b.defense_rounds - a.defense_rounds
    || collator.compare(a.map_name, b.map_name));
}

function latest(dates: (string | null | undefined)[]): string | null {
  return dates.filter((date): date is string => Boolean(date)).sort().at(-1) ?? null;
}

/** Groups the per-map catalogue into one option per team, ordered by name and, for equal names, newest first. */
export function opponentOptions(teams: TeamSummary[]): OpponentOption[] {
  const byTeam = new Map<string, TeamSummary[]>();
  for (const team of teams) byTeam.set(team.team_id, [...(byTeam.get(team.team_id) ?? []), team]);
  return [...byTeam.entries()].map(([teamId, maps]) => ({
    teamId,
    teamName: maps[0].team_name,
    maps: sortOpponentMaps(maps),
    lastDate: latest(maps.flatMap((map) => [map.last_date, map.current_roster_date])),
  })).sort((a, b) => collator.compare(a.teamName, b.teamName) || (b.lastDate ?? "").localeCompare(a.lastDate ?? ""));
}

function normalise(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

/** Case- and accent-insensitive substring match on the team name. An empty query returns every option. */
export function filterOpponents(options: OpponentOption[], query: string): OpponentOption[] {
  const needle = normalise(query);
  return needle ? options.filter((option) => normalise(option.teamName).includes(needle)) : options;
}

/** Whole calendar months between an ISO date and now (0 in the same month). */
export function monthsSince(date: string, now: Date): number {
  const then = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  return Math.max(0, (now.getUTCFullYear() - then.getUTCFullYear()) * 12 + now.getUTCMonth() - then.getUTCMonth());
}

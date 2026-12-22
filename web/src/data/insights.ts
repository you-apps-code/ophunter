import type { EvidenceDocument, MapCallout, ProfilePosition, RoundRow, Share } from "./types";

export type RecencyMetric =
  | { kind: "opening"; zone: string; share: Share }
  | { kind: "phase"; phase: string; zone: string; share: Share }
  | { kind: "holds"; share: Share }
  | { kind: "first-kill"; outcome: "operator_kill" | "carrier_dies_first" | "other"; share: Share };

export interface PhaseRound {
  index: number;
  row: RoundRow;
  phase: string;
  zone: string;
  u: number | null;
  v: number | null;
  holdsOpening: boolean | null;
}

export interface MapRecency {
  gameId: string;
  date: string;
  count: number;
  total: number;
}

export interface OpeningFilter {
  roundType?: string;
  carrier?: string;
  otherCarriers?: string[];
}

export interface ZoneCount {
  name: string;
  count: number;
  matches?: number;
  outsideSite: boolean | null;
  other?: boolean;
}

export interface KillLine {
  time: number;
  start: [number, number] | null;
  end: [number, number];
  operator: boolean;
}

export interface NormalizedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function combinationRows(rows: RoundRow[], evidence?: EvidenceDocument): RoundRow[] {
  if (!evidence) return [];
  return evidence.rounds.flatMap((index) => rows[index] ? [rows[index]] : []);
}

export function phaseRows(rows: RoundRow[], positions: ProfilePosition[], phase: string): PhaseRound[] {
  const openingByRow = new Map(positions.filter((item) => item.phase === "0-20s").map((item) => [item.row, item.zone]));
  return positions.flatMap((position) => {
    if (position.phase !== phase) return [];
    const row = rows[position.row];
    if (!row) return [];
    const opening = openingByRow.get(position.row);
    return [{
      index: position.row,
      row,
      phase,
      zone: position.zone,
      u: position.u,
      v: position.v,
      holdsOpening: phase === "20-40s" && opening !== undefined ? position.zone === opening : null,
    }];
  });
}

export function recencyByMap(
  rows: RoundRow[],
  metric: RecencyMetric,
  phaseData: PhaseRound[] = [],
): MapRecency[] | null {
  const rowsByKey = new Set(rows.map((row) => `${row.game_id}:${row.number}`));
  const phaseByKey = new Map(phaseData
    .filter((item) => rowsByKey.has(`${item.row.game_id}:${item.row.number}`))
    .map((item) => [`${item.row.game_id}:${item.row.number}`, item]));
  const grouped = new Map<string, RoundRow[]>();
  for (const row of rows) {
    const key = `${row.game_id}:${row.number}`;
    const phase = phaseByKey.get(key);
    const eligible = metric.kind === "opening" ? row.opening_zone !== null
      : metric.kind === "first-kill" ? row.first_kill !== null
        : metric.kind === "phase" ? Boolean(phase)
          : phase?.holdsOpening !== null && phase?.holdsOpening !== undefined;
    if (!eligible) continue;
    const group = grouped.get(row.game_id) ?? [];
    group.push(row);
    grouped.set(row.game_id, group);
  }
  const result = [...grouped].map(([gameId, mapRows]) => ({
    gameId,
    date: mapRows.reduce((latest, row) => row.date > latest ? row.date : latest, ""),
    count: mapRows.filter((row) => {
      if (metric.kind === "opening") return row.opening_zone === metric.zone;
      if (metric.kind === "first-kill") return row.first_kill === metric.outcome;
      const phase = phaseByKey.get(`${row.game_id}:${row.number}`);
      return metric.kind === "holds" ? phase?.holdsOpening === true : phase?.zone === metric.zone;
    }).length,
    total: mapRows.length,
  })).sort((a, b) => b.date.localeCompare(a.date) || b.gameId.localeCompare(a.gameId));
  const count = result.reduce((sum, item) => sum + item.count, 0);
  const total = result.reduce((sum, item) => sum + item.total, 0);
  if (count !== metric.share.count || total !== metric.share.total) {
    console.warn("Map-by-map recency does not match the profile share", { expected: metric.share, count, total });
    return null;
  }
  return result;
}

export function openingCounts(rows: RoundRow[], filter: OpeningFilter = {}): { total: number; zones: ZoneCount[] } {
  const eligible = rows.filter((row) => {
    if (row.opening_zone === null) return false;
    if (filter.roundType && row.round_type !== filter.roundType) return false;
    if (filter.carrier === "others") return Boolean(row.carrier && !filter.otherCarriers?.includes(row.carrier));
    if (filter.carrier && row.carrier !== filter.carrier) return false;
    return true;
  });
  const counts = new Map<string, { count: number; games: Set<string> }>();
  for (const row of eligible) {
    const zone = counts.get(row.opening_zone!) ?? { count: 0, games: new Set<string>() };
    zone.count += 1;
    zone.games.add(row.game_id);
    counts.set(row.opening_zone!, zone);
  }
  return {
    total: eligible.length,
    zones: [...counts].map(([name, zone]) => ({ name, count: zone.count, matches: zone.games.size, outsideSite: null })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

export function zonesWithOther(zones: Array<{ name: string; share: Share; outside_site?: boolean | null }>, total: number): ZoneCount[] {
  const mapped: ZoneCount[] = zones.filter((zone) => zone.name.toLowerCase() !== "unknown").map((zone) => ({
    name: zone.name,
    count: zone.share.count,
    outsideSite: zone.outside_site ?? null,
  }));
  const represented = mapped.reduce((sum, zone) => sum + zone.count, 0);
  if (represented < total) mapped.push({ name: "Other zones", count: total - represented, outsideSite: null, other: true });
  return mapped;
}

export function alphaBounds(data: ArrayLike<number>, width: number, height: number, threshold = 0): NormalizedBounds | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] <= threshold) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX / width, y: minY / height, width: (maxX + 1 - minX) / width, height: (maxY + 1 - minY) / height };
}

export function mapCrop(callouts: MapCallout[], margin = 0.03, imageBounds?: NormalizedBounds): NormalizedBounds {
  if (!callouts.length && !imageBounds) return { x: 0, y: 0, width: 1, height: 1 };
  const us = callouts.map((point) => point.u);
  const vs = callouts.map((point) => point.v);
  if (imageBounds) {
    us.push(imageBounds.x, imageBounds.x + imageBounds.width);
    vs.push(imageBounds.y, imageBounds.y + imageBounds.height);
  }
  const minU = Math.min(...us);
  const maxU = Math.max(...us);
  const minV = Math.min(...vs);
  const maxV = Math.max(...vs);
  const width = Math.max(maxU - minU, 0.1);
  const height = Math.max(maxV - minV, 0.1);
  return { x: minU - width * margin, y: minV - height * margin, width: width * (1 + margin * 2), height: height * (1 + margin * 2) };
}

export function killLines(events: Array<{ t: number; kind: string; detail: string | null; at: [number, number] | null; from_at: [number, number] | null }>, time: number): KillLine[] {
  return events.flatMap((event) => event.kind === "kill" && event.at && event.t <= time
    ? [{ time: event.t, start: event.from_at, end: event.at, operator: event.detail === "operator" }]
    : []);
}
export interface RecentShare {
  count: number;
  total: number;
  recentMatches: number;
  matches: number;
}

/** How much of a pattern comes from the newest half of the matches (rounded up). Null with fewer than two matches or no hits. */
export function recentHalf(maps: MapRecency[] | null): RecentShare | null {
  if (!maps || maps.length < 2) return null;
  const recentMatches = Math.ceil(maps.length / 2);
  const total = maps.reduce((sum, item) => sum + item.count, 0);
  if (!total) return null;
  const count = maps.slice(0, recentMatches).reduce((sum, item) => sum + item.count, 0);
  return { count, total, recentMatches, matches: maps.length };
}

/** Adds up several patterns' map-by-map counts, such as zones tied for first, match by match. Null if any of them is null. */
export function sumRecency(lists: Array<MapRecency[] | null>): MapRecency[] | null {
  if (!lists.length || lists.some((list) => !list)) return null;
  const byGame = new Map<string, MapRecency>();
  for (const list of lists as MapRecency[][]) {
    for (const item of list) {
      const seen = byGame.get(item.gameId);
      byGame.set(item.gameId, seen ? { ...seen, count: seen.count + item.count } : { ...item });
    }
  }
  return [...byGame.values()].sort((a, b) => b.date.localeCompare(a.date) || b.gameId.localeCompare(a.gameId));
}

export interface Spot {
  /** The zone's name, or "tied" for zones tied at the cut that share one row. */
  key: string;
  zones: string[];
  /** Rounds in each of its zones. */
  each: number;
  /** Rounds in all of its zones. */
  count: number;
  group: boolean;
  tiedForFirst: boolean;
}

export interface SpotList {
  total: number;
  spots: Spot[];
  /** Rounds and zones left out of the spots. */
  other: { count: number; zones: number };
  zones: number;
}

export const TIED_SPOT = "tied";

/**
 * The top zones of a set of rounds, never picking among tied zones at random: zones tied at the cut
 * get their own rows when they all fit in `size` rows, and otherwise share one row.
 */
export function spotList(points: Array<{ zone: string }>, size = 3): SpotList {
  const counts = new Map<string, number>();
  for (const point of points) counts.set(point.zone, (counts.get(point.zone) ?? 0) + 1);
  const ranked = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b));
  const cut = ranked.length > size ? counts.get(ranked[size - 1])! : 0;
  const above = ranked.filter((zone) => counts.get(zone)! > cut);
  const atCut = cut ? ranked.filter((zone) => counts.get(zone) === cut) : [];
  const fits = ranked.length <= size || above.length + atCut.length <= size;
  const singles = (ranked.length <= size ? ranked : fits ? [...above, ...atCut] : above);
  const top = singles.length ? counts.get(singles[0])! : 0;
  const leaders = singles.filter((zone) => counts.get(zone) === top).length;
  const spots: Spot[] = singles.map((zone) => ({ key: zone, zones: [zone], each: counts.get(zone)!, count: counts.get(zone)!, group: false, tiedForFirst: leaders > 1 && counts.get(zone) === top }));
  if (!fits) spots.push({ key: TIED_SPOT, zones: atCut, each: cut, count: cut * atCut.length, group: true, tiedForFirst: !singles.length });
  const listed = new Set(spots.flatMap((spot) => spot.zones));
  return {
    total: points.length,
    spots,
    other: { count: points.filter((point) => !listed.has(point.zone)).length, zones: ranked.length - listed.size },
    zones: ranked.length,
  };
}

export interface ZoneCall {
  kind: "always" | "single" | "level" | "many";
  /** The most common zone, and every other within one round of it. */
  names: string[];
  /** Whether those zones have exactly the same rounds. */
  tied: boolean;
  total: number;
  eyebrow: string;
  headline: string;
  note: string | null;
}

export interface ZoneRounds {
  name: string;
  count: number;
}

/** Rounds in every zone, most common first. */
export function zoneRounds(points: Array<{ zone: string }>): ZoneRounds[] {
  const counts = new Map<string, number>();
  for (const point of points) counts.set(point.zone, (counts.get(point.zone) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * How to headline the most common zone of a phase. One round of difference is not a lead, so zones within one
 * round of the first share the headline, and three or more are not a spot. The profile lists only its top
 * zones, so `all` (every recorded round) decides when it is available.
 */
export function zoneCall(zones: Array<{ name: string; share: Share }>, all: ZoneRounds[] | null): ZoneCall | null {
  if (!zones.length) return null;
  const { total } = zones[0].share;
  const ranked = all ?? zones.map((zone) => ({ name: zone.name, count: zone.share.count }));
  const top = ranked[0].count;
  const level = ranked.filter((zone) => zone.count >= top - 1);
  const names = level.map((zone) => zone.name);
  const low = level.at(-1)!.count;
  const tied = low === top;
  const covered = ranked.reduce((sum, zone) => sum + zone.count, 0);
  const partial = all ? null : `Its top ${ranked.length} spots cover ${covered} of ${total} rounds.`;
  const base = { names, tied, total };
  if (level.length > 2) return {
    ...base, kind: "many", headline: "No fixed spot",
    eyebrow: `${level.length} zones ${tied ? `tied · ${top}` : `nearly tied · ${low}–${top}`} of ${total} rounds each`,
    note: partial ?? (ranked.length > level.length ? `${ranked.length} zones in total.` : null),
  };
  if (level.length === 2) return {
    ...base, kind: "level", headline: names.join(" or "),
    eyebrow: tied ? `Most seen at · tied, ${top} of ${total} rounds each` : `Most seen at · ${top} and ${low} of ${total} rounds`,
    note: partial ?? (ranked.length === 2 ? `Splits ${tied ? "evenly" : "almost evenly"} between ${names.join(" and ")}.` : `No fixed spot: ${ranked.length} zones.`),
  };
  if (top === total) return { ...base, kind: "always", eyebrow: `Always seen at · ${top} of ${total} rounds`, headline: names[0], note: null };
  return {
    ...base, kind: "single", eyebrow: `Most seen at · ${top} of ${total} rounds`, headline: names[0],
    note: partial ?? (top * 2 < total ? `No fixed spot: ${ranked.length} zones.` : `Spreads over ${ranked.length} zones.`),
  };
}

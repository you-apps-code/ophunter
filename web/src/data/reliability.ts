import type {
  Carrier,
  ReliabilityDocument,
  ReliabilityRow,
  RosterFilter,
  RoundRow,
  TeamMapDocument,
} from "./types";

export const READING_METRICS = {
  carrier: "carrier",
  "position:0-20s": "opening.0-20s.zone",
  "position:20-40s": null,
  "position:40s-plant": null,
  "position:post-plant": null,
  "outside-site": "opening.0-20s.outside_site",
  "holds-opening": "opening.20-40s.holds",
  "buy:full": "economy.type.full",
  "buy:force": "economy.type.force",
  "first-kill:operator": "first_kill.operator_kill",
  "first-kill:carrier": "first_kill.carrier_dies_first",
  "retains-operator": "economy.next_round",
  "deduction:afforded-not-carried": null,
} as const;

export const AGENT_RULE_READING = {
  metric: "carrier",
  accuracyField: "agent_reference_value",
  comparisonIntervalField: "agent_ci95",
} as const;

export type ReadingKey = keyof typeof READING_METRICS;
export type ReliabilityLabel = "Tends to repeat" | "History only" | "Not enough teams to test" | "Not tested";

export function variantFor(roster: RosterFilter): string {
  return roster === "current" ? "roster" : "base";
}

export function labelForVerdict(verdict: ReliabilityRow["verdict"] | null | undefined): ReliabilityLabel {
  if (verdict === "repeats") return "Tends to repeat";
  if (verdict === "not_shown") return "History only";
  if (verdict === "insufficient") return "Not enough teams to test";
  return "Not tested";
}

export function readingReliability(
  reliability: ReliabilityDocument | null,
  reading: ReadingKey,
  roster: RosterFilter,
): { row: ReliabilityRow | null; label: ReliabilityLabel } {
  const metric = READING_METRICS[reading];
  if (!reliability || !metric) return { row: null, label: "Not tested" };
  const row = reliability.results.find((item) => item.metric === metric && item.variant === variantFor(roster)) ?? null;
  return { row, label: labelForVerdict(row?.verdict) };
}

export function agentRuleLabel(row: ReliabilityRow | null): ReliabilityLabel {
  const accuracy = row?.[AGENT_RULE_READING.accuracyField];
  const interval = row?.[AGENT_RULE_READING.comparisonIntervalField];
  if (!row || accuracy == null || interval == null) return "Not tested";
  if (row.verdict === "insufficient") return "Not enough teams to test";
  return interval[1] < 0 ? "Tends to repeat" : "History only";
}

export function agentRuleReliability(
  reliability: ReliabilityDocument | null,
  roster: RosterFilter,
): { row: ReliabilityRow | null; label: ReliabilityLabel } {
  const row = reliability?.results.find(
    (item) => item.metric === AGENT_RULE_READING.metric && item.variant === variantFor(roster),
  ) ?? null;
  return { row, label: agentRuleLabel(row) };
}

export function formatPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 }).format(value);
}

export interface CarrierLead {
  /** Every player tied for the most Operator rounds. */
  names: string[];
  count: number;
}

/** Leaders by Operator rounds. A player whose name changes only in case is one player, shown as last spelled. */
export function carrierTies(operatorRounds: RoundRow[], mainCarrier: Carrier | null): CarrierLead {
  const players = new Map<string, { name: string; date: string; count: number }>();
  for (const row of operatorRounds) {
    if (!row.carrier) continue;
    const key = row.carrier.toLowerCase();
    const player = players.get(key);
    if (!player) players.set(key, { name: row.carrier, date: row.date, count: 1 });
    else {
      player.count += 1;
      if (row.date >= player.date) Object.assign(player, { name: row.carrier, date: row.date });
    }
  }
  if (!players.size && mainCarrier) return { names: [mainCarrier.name], count: mainCarrier.share.count };
  const count = Math.max(0, ...[...players.values()].map((player) => player.count));
  return {
    names: [...players.values()].filter((player) => player.count === count).map((player) => player.name).sort((a, b) => a.localeCompare(b, "en")),
    count,
  };
}

export const RECENT_CARRIER_MATCHES = 3;

export interface RecentCarrier {
  name: string;
  count: number;
  total: number;
  agents: Array<{ name: string; count: number }>;
  /** Null when the current roster is unknown. */
  inRoster: boolean | null;
}

/**
 * Who carried the Operator in at least half of the rounds of the last three matches with one. Null when nobody
 * did, or when there are not more than three such matches to compare with.
 */
export function recentCarrier(operatorRounds: RoundRow[], rosterNames: string[] | null): RecentCarrier | null {
  const carried = operatorRounds.filter((row) => row.carrier);
  const matches = [...new Map(carried.map((row) => [row.game_id, row.date]))]
    .sort((a, b) => b[1].localeCompare(a[1]) || b[0].localeCompare(a[0]));
  if (matches.length <= RECENT_CARRIER_MATCHES) return null;
  const last = new Set(matches.slice(0, RECENT_CARRIER_MATCHES).map(([gameId]) => gameId));
  const rows = carried.filter((row) => last.has(row.game_id));
  const lead = carrierTies(rows, null);
  if (lead.names.length !== 1 || lead.count * 2 < rows.length) return null;
  const agents = new Map<string, number>();
  for (const row of rows) {
    if (row.agent && row.carrier?.toLowerCase() === lead.names[0].toLowerCase()) agents.set(row.agent, (agents.get(row.agent) ?? 0) + 1);
  }
  return {
    name: lead.names[0], count: lead.count, total: rows.length,
    agents: [...agents].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "en")),
    inRoster: rosterNames && rosterNames.some((name) => name.toLowerCase() === lead.names[0].toLowerCase()),
  };
}

export interface CarrierCall extends CarrierLead {
  kind: "none" | "small-sample" | "changed" | "shared" | "past" | "expect";
  /** No player has at least half of the Operator rounds, or several are tied. */
  shared: boolean;
  total: number;
  /** Set when someone other than the overall leader has carried it lately and may still do so. */
  recent: RecentCarrier | null;
  /** The same, for a player who is no longer in the current roster: worth knowing, not worth expecting. */
  standIn: RecentCarrier | null;
  showTag: boolean;
}

/** The single rule for how far the past carrier can be read, shared by the Briefing and the IGL sheet. */
export function carrierCall(input: {
  operatorRounds: number;
  minimumTrainingRounds?: number;
  carrier: CarrierLead;
  recent?: RecentCarrier | null;
  roster: ReturnType<typeof rosterStatus>;
}): CarrierCall {
  const { operatorRounds, minimumTrainingRounds, carrier, roster } = input;
  const shared = carrier.names.length !== 1 || carrier.count * 2 < operatorRounds;
  const other = input.recent && !carrier.names.some((name) => name.toLowerCase() === input.recent!.name.toLowerCase()) ? input.recent : null;
  const recent = other?.inRoster === false ? null : other;
  const standIn = other?.inRoster === false ? other : null;
  const kind = operatorRounds === 0 ? "none"
    : minimumTrainingRounds !== undefined && operatorRounds < minimumTrainingRounds ? "small-sample"
      : recent ? "changed"
        : shared ? "shared"
          : roster.kind === "not-current" ? "past"
            : "expect";
  return {
    ...carrier, kind, shared, total: operatorRounds, recent: kind === "changed" ? recent : null,
    standIn: kind === "none" || kind === "small-sample" ? null : standIn,
    showTag: kind === "expect" && !standIn && minimumTrainingRounds !== undefined,
  };
}

function joinNames(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function carrierPhrase(call: CarrierCall): string {
  if (call.kind === "none") return "No Operator rounds in this sample";
  if (!call.names.length) return "No carrier identified";
  if (call.recent) return `Op lately on ${call.recent.name}, earlier ${joinNames(call.names)}`;
  const names = joinNames(call.names);
  if (call.shared) return `No fixed carrier: ${names} ${call.names.length > 1 ? "lead" : "leads"}`;
  if (call.kind === "small-sample") return `Op on ${names} so far`;
  if (call.kind === "past") return `Past carrier: ${names}, not in the current roster`;
  return call.standIn ? `Op most often on ${names}` : `Expect ${names} on the Op`;
}

export function currentRosterNames(document: TeamMapDocument): string[] | null {
  return Object.entries(document.combinations)
    .find(([key, combination]) => key.startsWith("roster=current&") && Boolean(combination.profile.header.filters.roster?.names.length))
    ?.[1].profile.header.filters.roster?.names ?? null;
}

export function rosterStatus(
  document: TeamMapDocument,
  carrier: Carrier | null,
): { kind: "current" | "not-current" | "unavailable"; date: string | null } {
  const current = Object.entries(document.combinations).find(([key, combination]) =>
    key.startsWith("roster=current&") && Boolean(combination.profile.header.filters.roster?.player_ids.length),
  );
  const date = document.current_roster_date;
  const roster = current?.[1].profile.header.filters.roster;
  if (!roster || !carrier) return { kind: "unavailable", date };
  return {
    kind: roster.player_ids.includes(carrier.player_id) ? "current" : "not-current",
    date: date ?? roster.as_of,
  };
}
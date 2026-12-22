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

export function carrierTies(operatorRounds: RoundRow[], mainCarrier: Carrier | null): CarrierLead {
  const counts = new Map<string, number>();
  for (const row of operatorRounds) {
    if (row.carrier) counts.set(row.carrier, (counts.get(row.carrier) ?? 0) + 1);
  }
  if (!counts.size && mainCarrier) return { names: [mainCarrier.name], count: mainCarrier.share.count };
  const count = Math.max(0, ...counts.values());
  return {
    names: [...counts].filter(([, value]) => value === count).map(([name]) => name).sort((a, b) => a.localeCompare(b, "en")),
    count,
  };
}

export interface CarrierCall extends CarrierLead {
  kind: "none" | "small-sample" | "shared" | "past" | "expect";
  /** No player has at least half of the Operator rounds, or several are tied. */
  shared: boolean;
  total: number;
  showTag: boolean;
}

/** The single rule for how far the past carrier can be read, shared by the Briefing and the IGL sheet. */
export function carrierCall(input: {
  operatorRounds: number;
  minimumTrainingRounds?: number;
  carrier: CarrierLead;
  roster: ReturnType<typeof rosterStatus>;
}): CarrierCall {
  const { operatorRounds, minimumTrainingRounds, carrier, roster } = input;
  const shared = carrier.names.length !== 1 || carrier.count * 2 < operatorRounds;
  const kind = operatorRounds === 0 ? "none"
    : minimumTrainingRounds !== undefined && operatorRounds < minimumTrainingRounds ? "small-sample"
      : shared ? "shared"
        : roster.kind === "not-current" ? "past"
          : "expect";
  return { ...carrier, kind, shared, total: operatorRounds, showTag: kind === "expect" && minimumTrainingRounds !== undefined };
}

export function carrierPhrase(call: CarrierCall): string {
  if (call.kind === "none") return "No Operator rounds in this sample";
  if (!call.names.length) return "No carrier identified";
  const names = call.names.length < 2 ? call.names[0] : `${call.names.slice(0, -1).join(", ")} and ${call.names.at(-1)}`;
  if (call.shared) return `No fixed carrier: ${names} ${call.names.length > 1 ? "lead" : "leads"}`;
  if (call.kind === "small-sample") return `Op on ${names} so far`;
  if (call.kind === "past") return `Past carrier: ${names}, not in the current roster`;
  return `Expect ${names} on the Op`;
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
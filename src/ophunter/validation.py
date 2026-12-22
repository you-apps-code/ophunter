"""Out-of-sample validation of Operator profile readings across later matches."""

import json
import os
import random
import time
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict, dataclass, field
from itertools import repeat
from pathlib import Path
from typing import Any, NamedTuple

from ophunter.config import Settings
from ophunter.economy import operator_carriers
from ophunter.maps import load_calibration
from ophunter.profile import (
    Filters,
    Profile,
    RoundKey,
    build_profile,
    roster_from_rounds,
    round_key,
)
from ophunter.rounds import Round, iter_rounds_of_side
from ophunter.store import iter_cached_rounds
from ophunter.zones import MapGeometry

MIN_MATCHES = 4
MIN_TRAINING_ROUNDS = 8
MIN_EVALUATION_ROUNDS = 3
MIN_REFERENCE_ROUNDS = 30
SMOOTHING_STRENGTH = 10
TEAM_SIZE = 5
BOOTSTRAP_REPETITIONS = 1_000
BOOTSTRAP_SEED = 20_261_222
DEFAULT_MAX_WORKERS = 4


@dataclass(frozen=True, slots=True)
class Metric:
    name: str
    kind: str
    pattern: str | None = None


METRICS = (
    Metric("carrier", "choice"),
    Metric("opening.0-20s.zone", "choice"),
    Metric("economy.type.full", "brier"),
    Metric("economy.type.force", "brier"),
    Metric("opening.0-20s.outside_site", "brier", "opening.0-20s.outside_site"),
    Metric("opening.20-40s.holds", "brier", "opening.20-40s.holds"),
    Metric("first_kill.operator_kill", "brier", "first_kill.operator_kill"),
    Metric("first_kill.carrier_dies_first", "brier", "first_kill.carrier_dies_first"),
    Metric("economy.next_round", "brier", "economy.next_round"),
)
VARIANTS = ("base", "roster", "patch", "recent")


@dataclass(frozen=True, slots=True)
class Pattern:
    denominator: int
    count: int
    choices: tuple[str, ...] = ()

    @property
    def rate(self) -> float:
        return self.count / self.denominator if self.denominator else 0.0


@dataclass(frozen=True, slots=True)
class CaseScore:
    team_id: str
    map_name: str
    metric: str
    variant: str
    rounds: int
    team_sum: float
    reference_sum: float
    raw_team_sum: float | None = None
    agent_reference_sum: float | None = None
    """Carrier only: hits of the secondary per-agent reference."""


class Score(NamedTuple):
    rounds: int
    team_sum: float
    reference_sum: float
    raw_team_sum: float | None = None
    agent_reference_sum: float | None = None


@dataclass
class ReferenceSummary:
    metric_counts: dict[str, int]
    metric_totals: dict[str, int]
    zone_counts: Counter[str]
    rounds: int
    """Defense rounds of the other teams before the cutoff."""
    agent_carries: Counter[str] = field(default_factory=Counter)
    """Player-rounds in which each agent held the Operator."""
    agent_appearances: Counter[str] = field(default_factory=Counter)
    """Player-rounds in which each agent appeared on defense."""


def agent_counts(defense: Sequence[Round], team_id: str) -> tuple[Counter[str], Counter[str]]:
    """Count defensive player-rounds and Operator carries by agent for one team."""
    carries = Counter(p.agent for r in defense for p in operator_carriers(r, team_id))
    appearances = Counter(p.agent for r in defense for p in r.players_of(team_id))
    return carries, appearances


def split_matches(
    rounds: Iterable[Round], team_id: str
) -> tuple[tuple[Round, ...], tuple[Round, ...]] | None:
    """Split defensive rounds by whole game, using the match unit of ``Share.matches``."""
    matches: dict[str, list[Round]] = defaultdict(list)
    for r in iter_rounds_of_side(rounds, team_id, "defender"):
        matches[r.game_id].append(r)
    ordered = sorted(
        matches.values(),
        key=lambda group: (min(r.action_started_at for r in group), group[0].game_id),
    )
    if len(ordered) < MIN_MATCHES:
        return None
    old_count = len(ordered) // 2
    old = tuple(r for match in ordered[:old_count] for r in match)
    later = tuple(r for match in ordered[old_count:] for r in match)
    return old, later


def _opening_zones(profile: Profile) -> Counter[str]:
    return Counter(
        presence.zone
        for phases in profile.positions.values()
        for presence in phases
        if presence.phase == "0-20s"
    )


def _pattern(profile: Profile, rounds: Sequence[Round], team_id: str, metric: Metric) -> Pattern:
    if metric.name == "carrier":
        # Only the rounds that pass the profile's filters (roster, patch) enter the pattern.
        counts = Counter(
            player.player_id
            for r in rounds
            if round_key(r) in profile.rows
            for player in operator_carriers(r, team_id)
        )
        if not counts:
            return Pattern(0, 0)
        highest = max(counts.values())
        choices = tuple(sorted(player for player, count in counts.items() if count == highest))
        return Pattern(profile.header.operator_rounds.count, highest, choices)
    if metric.name == "opening.0-20s.zone":
        counts = _opening_zones(profile)
        if not counts:
            return Pattern(0, 0)
        highest = max(counts.values())
        choices = tuple(sorted(zone for zone, count in counts.items() if count == highest))
        return Pattern(sum(counts.values()), highest, choices)
    if metric.pattern is None:
        if metric.name == "economy.type.full":
            pattern = "economy.type.full"
        elif metric.name == "economy.type.force":
            pattern = "economy.type.force"
        else:
            raise ValueError(f"No profile pattern for {metric.name}")
    else:
        pattern = metric.pattern
    evidence = profile.evidence.get(pattern)
    if evidence is None:
        return Pattern(0, 0)
    return Pattern(evidence.share.total, evidence.share.count)


def _reference_summary(
    rounds: Sequence[Round],
    target_team: str,
    cutoff: float,
    geometry: MapGeometry,
    patch: str | None = None,
    profile_cache: dict[tuple[str, int, str | None], ReferenceSummary] | None = None,
    defense_by_team: dict[str, tuple[Round, ...]] | None = None,
) -> ReferenceSummary:
    if defense_by_team is None:
        prior = tuple(r for r in rounds if r.action_started_at < cutoff)
        grouped: dict[str, list[Round]] = defaultdict(list)
        for r in prior:
            defender = next((team for team in r.teams if team.side == "defender"), None)
            if defender is not None and defender.team_id != target_team:
                grouped[defender.team_id].append(r)
        defense_by_team = {team_id: tuple(team_rounds) for team_id, team_rounds in grouped.items()}
    filters = Filters(patch=patch)
    teams = sorted(team_id for team_id in defense_by_team if team_id != target_team)
    counts = {metric.name: 0 for metric in METRICS if metric.kind == "brier"}
    totals = {metric.name: 0 for metric in METRICS if metric.kind == "brier"}
    zones: Counter[str] = Counter()
    agent_carries: Counter[str] = Counter()
    agent_appearances: Counter[str] = Counter()
    reference_rounds = 0
    for team_id in teams:
        defense = [
            r
            for r in defense_by_team[team_id]
            if r.action_started_at < cutoff and filters.keeps(r, team_id)
        ]
        cache_key = (team_id, len(defense), patch)
        if profile_cache is not None and cache_key in profile_cache:
            team_summary = profile_cache[cache_key]
        else:
            team_counts = {metric.name: 0 for metric in METRICS if metric.kind == "brier"}
            team_totals = {metric.name: 0 for metric in METRICS if metric.kind == "brier"}
            team_zones: Counter[str] = Counter()
            profile = build_profile(defense, team_id, geometry, filters)
            if profile is not None:
                for metric in METRICS:
                    if metric.kind != "brier":
                        continue
                    evidence = profile.evidence.get(metric.pattern or metric.name)
                    if evidence is not None:
                        team_counts[metric.name] += evidence.share.count
                        team_totals[metric.name] += evidence.share.total
                team_zones.update(_opening_zones(profile))
            team_agent_carries, team_agent_appearances = agent_counts(defense, team_id)
            team_summary = ReferenceSummary(
                team_counts,
                team_totals,
                team_zones,
                len(defense),
                team_agent_carries,
                team_agent_appearances,
            )
            if profile_cache is not None:
                profile_cache[cache_key] = team_summary
        for metric_name, count in team_summary.metric_counts.items():
            counts[metric_name] += count
        for metric_name, total in team_summary.metric_totals.items():
            totals[metric_name] += total
        zones.update(team_summary.zone_counts)
        agent_carries.update(team_summary.agent_carries)
        agent_appearances.update(team_summary.agent_appearances)
        reference_rounds += team_summary.rounds
    return ReferenceSummary(
        counts, totals, zones, reference_rounds, agent_carries, agent_appearances
    )


def _reference_denominator(summary: ReferenceSummary, metric: Metric) -> int:
    """Reference rounds in the denominator of this reading."""
    if metric.name == "carrier":
        return summary.rounds
    if metric.name == "opening.0-20s.zone":
        return sum(summary.zone_counts.values())
    return summary.metric_totals.get(metric.name, 0)


def _reference_rate(summary: ReferenceSummary, metric: Metric) -> float:
    """Reference rate of a percentage reading; callers check its denominator first."""
    denominator = _reference_denominator(summary, metric)
    if denominator <= 0:
        raise ValueError(f"No reference rounds for {metric.name}")
    return summary.metric_counts.get(metric.name, 0) / denominator


def agent_rates(summary: ReferenceSummary) -> dict[str, float]:
    """Per agent: player-rounds holding the Operator / player-rounds on defense."""
    return {
        agent: summary.agent_carries[agent] / appearances
        for agent, appearances in summary.agent_appearances.items()
        if agent and appearances
    }


def agent_pick_hit(r: Round, team_id: str, rates: dict[str, float]) -> float:
    """Share of the round's carriers among the players whose agent has the highest rate.

    Ties split the hit; agents unseen in the reference have no rate, and a round where no
    agent has one splits the hit among the whole team.
    """
    players = r.players_of(team_id)
    held = {p.player_id for p in operator_carriers(r, team_id)}
    known = [(rates[p.agent], p.player_id) for p in players if p.agent in rates]
    if known:
        best = max(rate for rate, _ in known)
        picks = {player_id for rate, player_id in known if rate == best}
    else:
        picks = {p.player_id for p in players}
    return len(held & picks) / len(picks) if picks else 0.0


def _reference_choices(summary: ReferenceSummary) -> tuple[str, ...]:
    if not summary.zone_counts:
        return ()
    highest = max(summary.zone_counts.values())
    return tuple(sorted(zone for zone, count in summary.zone_counts.items() if count == highest))


def _future_binary_outcomes(profile: Profile, metric: Metric) -> dict[RoundKey, float]:
    pattern = metric.name if metric.pattern is None else metric.pattern
    evidence = profile.evidence.get(pattern)
    if evidence is None:
        return {}
    return {key: float(key in evidence.matched) for key in evidence.rounds}


def _score(
    metric: Metric,
    pattern: Pattern,
    profile: Profile,
    rounds: Sequence[Round],
    team_id: str,
    summary: ReferenceSummary,
) -> Score | str:
    if metric.name == "carrier":
        # Only later rounds that pass the filters and where the team bought an Operator.
        eligible = [
            r for r in rounds if round_key(r) in profile.rows and operator_carriers(r, team_id)
        ]
        if pattern.denominator < MIN_TRAINING_ROUNDS or not pattern.choices:
            return "too_few_historical_rounds"
        if len(eligible) < MIN_EVALUATION_ROUNDS:
            return "too_few_later_rounds"
        if _reference_denominator(summary, metric) < MIN_REFERENCE_ROUNDS:
            return "too_few_reference_rounds"
        rates = agent_rates(summary)
        choices = set(pattern.choices)
        team_sum = reference_sum = agent_sum = 0.0
        for r in eligible:
            held = {p.player_id for p in operator_carriers(r, team_id)}
            team_sum += len(held & choices) / len(choices)
            reference_sum += len(held) / TEAM_SIZE
            agent_sum += agent_pick_hit(r, team_id, rates)
        return Score(len(eligible), team_sum, reference_sum, None, agent_sum)
    if metric.name == "opening.0-20s.zone":
        zone_outcomes = {
            key: presence.zone
            for key, phases in profile.positions.items()
            for presence in phases
            if presence.phase == "0-20s"
        }
        if pattern.denominator < MIN_TRAINING_ROUNDS:
            return "too_few_historical_rounds"
        if len(zone_outcomes) < MIN_EVALUATION_ROUNDS:
            return "too_few_later_rounds"
        if _reference_denominator(summary, metric) < MIN_REFERENCE_ROUNDS:
            return "too_few_reference_rounds"
        choices = set(pattern.choices)
        ref_choices = set(_reference_choices(summary))
        values = [float(outcome in choices) / len(choices) for outcome in zone_outcomes.values()]
        ref_values = [
            float(outcome in ref_choices) / len(ref_choices) for outcome in zone_outcomes.values()
        ]
        return Score(len(values), sum(values), sum(ref_values))
    binary_outcomes = _future_binary_outcomes(profile, metric)
    denominator = len(binary_outcomes)
    if pattern.denominator < MIN_TRAINING_ROUNDS:
        return "too_few_historical_rounds"
    if denominator < MIN_EVALUATION_ROUNDS:
        return "too_few_later_rounds"
    if _reference_denominator(summary, metric) < MIN_REFERENCE_ROUNDS:
        return "too_few_reference_rounds"
    reference_rate = _reference_rate(summary, metric)
    predicted = (pattern.count + SMOOTHING_STRENGTH * reference_rate) / (
        pattern.denominator + SMOOTHING_STRENGTH
    )
    raw = pattern.rate
    team_error = sum((predicted - outcome) ** 2 for outcome in binary_outcomes.values())
    reference_error = sum((reference_rate - outcome) ** 2 for outcome in binary_outcomes.values())
    raw_error = sum((raw - outcome) ** 2 for outcome in binary_outcomes.values())
    return Score(len(binary_outcomes), team_error, reference_error, raw_error)


def _major_patch(rounds: Sequence[Round]) -> str | None:
    latest = max(rounds, key=lambda r: (r.action_started_at, r.number), default=None)
    if latest is None or not latest.patch:
        return None
    return latest.patch.split(".", 1)[0]


def _match_groups(rounds: Sequence[Round]) -> list[tuple[str, tuple[Round, ...]]]:
    grouped: dict[str, list[Round]] = defaultdict(list)
    for r in rounds:
        grouped[r.game_id].append(r)
    return [
        (game_id, tuple(grouped[game_id]))
        for game_id in sorted(
            grouped,
            key=lambda game_id: (
                min(r.action_started_at for r in grouped[game_id]),
                game_id,
            ),
        )
    ]


def _evaluate_map(map_name: str, cache_dir: Path, minimaps_dir: Path) -> dict[str, Any]:
    rounds = tuple(iter_cached_rounds(cache_dir, map_name))
    if not rounds:
        return {"map": map_name, "scores": [], "omissions": []}
    geometry = MapGeometry(load_calibration(minimaps_dir / f"{map_name}.json"))
    team_ids = sorted({t.team_id for r in rounds for t in r.teams})
    defensive_rounds: dict[str, list[Round]] = defaultdict(list)
    match_starts: dict[str, float] = {}
    for r in rounds:
        match_starts[r.game_id] = min(
            match_starts.get(r.game_id, r.action_started_at), r.action_started_at
        )
        defender = next((team for team in r.teams if team.side == "defender"), None)
        if defender is not None:
            defensive_rounds[defender.team_id].append(r)
    defense_by_team = {
        team_id: tuple(sorted(team_rounds, key=lambda r: (r.action_started_at, r.number)))
        for team_id, team_rounds in defensive_rounds.items()
    }
    scores: list[CaseScore] = []
    omissions: list[dict[str, str]] = []
    reference_profile_cache: dict[tuple[str, int, str | None], ReferenceSummary] = {}
    split_by_team = {
        team_id: split_matches(defense_by_team.get(team_id, ()), team_id) for team_id in team_ids
    }

    for team_id in team_ids:
        split = split_by_team[team_id]
        if split is None:
            omissions.append(
                {"metric": "all", "variant": "all", "reason": "fewer_than_four_matches"}
            )
            continue
        old_rounds, later_rounds = split
        old_groups, later_groups = _match_groups(old_rounds), _match_groups(later_rounds)
        last_old = old_groups[-1][1]
        later_game_ids = {game_id for game_id, _ in later_groups}
        first_later_start = min(match_starts[game_id] for game_id in later_game_ids)
        base_reference = _reference_summary(
            rounds,
            team_id,
            first_later_start,
            geometry,
            profile_cache=reference_profile_cache,
            defense_by_team=defense_by_team,
        )
        patch_name = _major_patch(last_old)
        patch_reference = (
            _reference_summary(
                rounds,
                team_id,
                first_later_start,
                geometry,
                patch_name,
                reference_profile_cache,
                defense_by_team,
            )
            if patch_name is not None
            else base_reference
        )

        base_profile = build_profile(old_rounds, team_id, geometry)
        later_profile = build_profile(later_rounds, team_id, geometry)
        recent_rounds = tuple(r for _, match in old_groups[-3:] for r in match)
        recent_profile = build_profile(recent_rounds, team_id, geometry)
        roster = roster_from_rounds(old_rounds, team_id)
        roster_filters = Filters(roster=roster) if roster is not None else Filters()
        roster_train = build_profile(old_rounds, team_id, geometry, roster_filters)
        roster_later = build_profile(later_rounds, team_id, geometry, roster_filters)
        patch_filters = Filters(patch=patch_name)
        patch_train = build_profile(old_rounds, team_id, geometry, patch_filters)
        patch_later = build_profile(later_rounds, team_id, geometry, patch_filters)

        profiles = {
            "base": (base_profile, later_profile, base_reference, old_rounds, later_rounds),
            "roster": (roster_train, roster_later, base_reference, old_rounds, later_rounds),
            "patch": (patch_train, patch_later, patch_reference, old_rounds, later_rounds),
            "recent": (recent_profile, later_profile, base_reference, recent_rounds, later_rounds),
        }
        per_variant: dict[str, dict[str, CaseScore]] = {variant: {} for variant in VARIANTS}
        per_variant_reason: dict[str, dict[str, str]] = {variant: {} for variant in VARIANTS}
        for metric in METRICS:
            for variant in VARIANTS:
                train_profile, eval_profile, reference, training_rounds, eval_rounds = profiles[
                    variant
                ]
                if train_profile is None or eval_profile is None:
                    per_variant_reason[variant][metric.name] = "no_profile_rounds"
                    continue
                pattern = _pattern(train_profile, training_rounds, team_id, metric)
                result = _score(metric, pattern, eval_profile, eval_rounds, team_id, reference)
                if isinstance(result, str):
                    per_variant_reason[variant][metric.name] = result
                    continue
                per_variant[variant][metric.name] = CaseScore(
                    team_id,
                    map_name,
                    metric.name,
                    variant,
                    result.rounds,
                    result.team_sum,
                    result.reference_sum,
                    result.raw_team_sum,
                    result.agent_reference_sum,
                )

            # Base and recent share the exact same later sample: retain only their intersection.
            if (metric.name in per_variant["base"]) != (metric.name in per_variant["recent"]):
                for variant in ("base", "recent"):
                    per_variant[variant].pop(metric.name, None)
                    if metric.name not in per_variant_reason[variant]:
                        per_variant_reason[variant][metric.name] = "recent_pair_unavailable"

        for variant in VARIANTS:
            for metric in METRICS:
                score = per_variant[variant].get(metric.name)
                if score is not None:
                    scores.append(score)
                else:
                    omissions.append(
                        {
                            "metric": metric.name,
                            "variant": variant,
                            "reason": per_variant_reason[variant].get(
                                metric.name, "recent_pair_unavailable"
                            ),
                        }
                    )
    return {
        "map": map_name,
        "scores": [asdict(score) for score in scores],
        "omissions": omissions,
    }


def _percentile(values: Sequence[float], quantile: float) -> float:
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    position = (len(ordered) - 1) * quantile
    lower = int(position)
    upper = min(lower + 1, len(ordered) - 1)
    weight = position - lower
    return ordered[lower] * (1 - weight) + ordered[upper] * weight


def bootstrap_ci(
    cases: Sequence[CaseScore],
    seed: int = BOOTSTRAP_SEED,
    repetitions: int = BOOTSTRAP_REPETITIONS,
    kind: str = "brier",
    agent_reference: bool = False,
) -> tuple[float, float] | None:
    """95% percentile interval for the round-weighted difference, clustered by team.

    ``agent_reference`` compares against the secondary per-agent carrier reference.
    """
    by_team: dict[str, list[CaseScore]] = defaultdict(list)
    for case in cases:
        by_team[case.team_id].append(case)
    teams = sorted(by_team)
    if not teams:
        return None
    rng = random.Random(seed)
    samples: list[float] = []
    for _ in range(repetitions):
        selected = [rng.choice(teams) for _ in teams]
        team_sum = reference_sum = total_rounds = 0.0
        for team_id in selected:
            for case in by_team[team_id]:
                team_sum += case.team_sum
                reference_sum += (
                    (case.agent_reference_sum or 0.0) if agent_reference else case.reference_sum
                )
                total_rounds += case.rounds
        if total_rounds:
            difference = team_sum - reference_sum if kind == "choice" else reference_sum - team_sum
            samples.append(difference / total_rounds)
    return (_percentile(samples, 0.025), _percentile(samples, 0.975)) if samples else None


def _aggregate(
    cases: Sequence[CaseScore], metric: Metric, variant: str, map_name: str | None
) -> dict[str, Any]:
    selected = [case for case in cases if map_name is None or case.map_name == map_name]
    rounds = sum(case.rounds for case in selected)
    teams = {case.team_id for case in selected}
    team_value = sum(case.team_sum for case in selected) / rounds if rounds else None
    reference_value = sum(case.reference_sum for case in selected) / rounds if rounds else None
    interval = bootstrap_ci(selected, kind=metric.kind)
    difference = (
        reference_value - team_value
        if metric.kind == "brier" and team_value is not None and reference_value is not None
        else team_value - reference_value
        if team_value is not None and reference_value is not None
        else None
    )
    if map_name is not None:
        verdict = None
    elif len(teams) < 20:
        verdict = "insufficient"
    elif interval is not None and interval[0] > 0:
        verdict = "repeats"
    else:
        verdict = "not_shown"
    raw = (
        sum(case.raw_team_sum or 0.0 for case in selected) / rounds
        if metric.kind == "brier" and rounds
        else None
    )
    agent_value = agent_difference = agent_interval = None
    if metric.name == "carrier" and rounds and team_value is not None:
        agent_value = sum(case.agent_reference_sum or 0.0 for case in selected) / rounds
        agent_difference = team_value - agent_value
        agent_interval = bootstrap_ci(selected, kind="choice", agent_reference=True)
    return {
        "metric": metric.name,
        "kind": metric.kind,
        "variant": variant,
        "map": map_name or "total",
        "distinct_teams": len(teams),
        "team_map_cases": len(selected),
        "rounds_evaluated": rounds,
        "team_value": team_value,
        "reference_value": reference_value,
        "difference": difference,
        "ci95": list(interval) if interval is not None else None,
        "verdict": verdict,
        "raw_team_error": raw,
        "agent_reference_value": agent_value,
        "agent_difference": agent_difference,
        "agent_ci95": list(agent_interval) if agent_interval is not None else None,
    }


def _default_workers(map_count: int) -> int:
    return min(map_count, DEFAULT_MAX_WORKERS, max(1, (os.cpu_count() or 2) - 1))


def run_validation(
    settings: Settings,
    maps: Sequence[str] | None = None,
    workers: int | None = None,
) -> dict[str, Any]:
    """Validate cached maps, write aggregate JSON under ``cache/validation/``, and return it."""
    started = time.perf_counter()
    if maps is None:
        map_names = sorted(
            path.name
            for path in (settings.cache_dir / "rounds").iterdir()
            if path.is_dir() and any(path.glob("*.json"))
        )
    else:
        map_names = list(dict.fromkeys(maps))
    if not map_names:
        raise ValueError("No cached maps found under cache/rounds")
    if workers is not None and workers < 1:
        raise ValueError("--workers must be at least 1")
    missing = [
        map_name
        for map_name in map_names
        if not any((settings.cache_dir / "rounds" / map_name).glob("*.json"))
    ]
    if missing:
        raise ValueError(f"No cached rounds for map(s): {', '.join(missing)}")
    requested_workers = workers if workers is not None else _default_workers(len(map_names))
    worker_count = min(requested_workers, len(map_names))
    jobs = [(name, settings.cache_dir, settings.minimaps_dir) for name in map_names]
    if worker_count == 1:
        map_results = [_evaluate_map(*job) for job in jobs]
    else:
        with ProcessPoolExecutor(max_workers=worker_count) as pool:
            map_results = list(
                pool.map(
                    _evaluate_map,
                    map_names,
                    repeat(settings.cache_dir),
                    repeat(settings.minimaps_dir),
                )
            )
    cases: list[CaseScore] = [
        CaseScore(**raw) for result in map_results for raw in result["scores"]
    ]
    omissions_by: dict[tuple[str, str, str, str], int] = defaultdict(int)
    for map_result in map_results:
        for omission in map_result["omissions"]:
            key = (
                str(omission["metric"]),
                str(omission["variant"]),
                str(map_result["map"]),
                str(omission["reason"]),
            )
            omissions_by[key] += 1
    omissions = [
        {
            "metric": metric,
            "variant": variant,
            "map": map_name,
            "reason": reason,
            "cases": count,
        }
        for (metric, variant, map_name, reason), count in sorted(omissions_by.items())
    ]
    results = []
    for metric in METRICS:
        for variant in VARIANTS:
            subset = [
                case for case in cases if case.metric == metric.name and case.variant == variant
            ]
            results.append(_aggregate(subset, metric, variant, None))
            results.extend(_aggregate(subset, metric, variant, map_name) for map_name in map_names)
    elapsed = time.perf_counter() - started
    payload: dict[str, Any] = {
        "schema_version": 2,
        "maps": map_names,
        "workers": worker_count,
        "elapsed_seconds": round(elapsed, 3),
        "constants": {
            "minimum_matches": MIN_MATCHES,
            "minimum_training_rounds": MIN_TRAINING_ROUNDS,
            "minimum_evaluation_rounds": MIN_EVALUATION_ROUNDS,
            "minimum_reference_rounds": MIN_REFERENCE_ROUNDS,
            "smoothing_strength": SMOOTHING_STRENGTH,
            "bootstrap_repetitions": BOOTSTRAP_REPETITIONS,
            "bootstrap_seed": BOOTSTRAP_SEED,
        },
        "results": results,
        "omissions": omissions,
    }
    output = settings.cache_dir / "validation" / "validation.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    payload["output"] = str(output)
    output.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload

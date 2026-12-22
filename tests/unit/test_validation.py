import json
from collections import Counter
from pathlib import Path

import pytest

from ophunter.cli import main
from ophunter.maps import Callout, MapCalibration, save_calibration
from ophunter.profile import CurrentRoster, Filters, build_profile
from ophunter.rounds import PlayerRound, Round, TeamRound, Track
from ophunter.store import save_rounds
from ophunter.validation import (
    METRICS,
    CaseScore,
    Pattern,
    ReferenceSummary,
    _pattern,
    _reference_summary,
    _score,
    agent_pick_hit,
    agent_rates,
    bootstrap_ci,
    split_matches,
)
from ophunter.zones import MapGeometry

CALIBRATION = MapCalibration(
    "testmap",
    0.0001,
    -0.0001,
    0.5,
    0.5,
    (
        Callout("Attacker Side Spawn", 0.0, 0.0),
        Callout("A Main", 1000.0, 0.0),
        Callout("A Site", 3000.0, 0.0),
        Callout("B Main", 1000.0, 5000.0),
        Callout("B Site", 3000.0, 5000.0),
    ),
)
GEOMETRY = MapGeometry(CALIBRATION)
FULL = 5_000


def make_round(
    game: str,
    number: int,
    started: float,
    *,
    team: str = "target",
    opponent: str = "other",
    carriers: tuple[str, ...] = ("d1",),
    zone: str = "A Main",
    loadout: int = FULL,
    patch: str = "12.01",
    player_ids: tuple[str, ...] = ("d1", "d2", "d3", "d4", "d5"),
    agents: tuple[str, ...] = ("jett",) * 5,
) -> Round:
    defenders = tuple(
        PlayerRound(
            player_id,
            player_id,
            team,
            agent,
            9_000,
            loadout,
            False,
            player_id in carriers,
            False,
        )
        for player_id, agent in zip(player_ids, agents, strict=True)
    )
    attackers = tuple(
        PlayerRound(f"a{i}", f"a{i}", opponent, "sage", 9_000, loadout, False, False, False)
        for i in range(1, 6)
    )
    coordinates = {"A Main": (1000.0, 0.0), "B Main": (1000.0, 5000.0)}
    x, y = coordinates[zone]
    return Round(
        f"series-{game}",
        game,
        "testmap",
        patch,
        number,
        started,
        70.0,
        (TeamRound(team, team, "defender"), TeamRound(opponent, opponent, "attacker")),
        defenders + attackers,
        team,
        None,
        (),
        (),
        (),
        tuple(Track(carrier, ((0.0, x, y),)) for carrier in carriers),
    )


def target_rounds(later_carrier: str | None = "d1") -> tuple[Round, ...]:
    rounds = []
    for game_number in range(1, 5):
        game = f"target-{game_number}"
        carrier = "d1" if game_number < 3 else later_carrier
        for number in range(1, 5):
            rounds.append(
                make_round(
                    game,
                    number,
                    game_number * 1000 + number,
                    carriers=(carrier,) if carrier else (),
                )
            )
    return tuple(rounds)


def reference_rounds(count: int = 32) -> tuple[Round, ...]:
    return tuple(
        make_round(
            f"reference-{index // 2}",
            index % 2 + 1,
            100 + index * 10,
            team="reference",
            opponent="target",
            carriers=(),
        )
        for index in range(count)
    )


def summary_for_full(rounds: int = 32) -> ReferenceSummary:
    return ReferenceSummary(
        {"economy.type.full": 0},
        {"economy.type.full": rounds},
        Counter({"A Main": rounds}),
        rounds,
    )


def test_repeating_full_buy_pattern_beats_reference_and_changed_one_does_not() -> None:
    metric = next(item for item in METRICS if item.name == "economy.type.full")
    for later_carrier, should_improve in (("d1", True), (None, False)):
        rounds = target_rounds(later_carrier)
        split = split_matches(rounds, "target")
        assert split is not None
        old, later = split
        historical = build_profile(old, "target", GEOMETRY)
        future = build_profile(later, "target", GEOMETRY)
        assert historical is not None and future is not None
        pattern = _pattern(historical, old, "target", metric)
        score = _score(metric, pattern, future, later, "target", summary_for_full())
        assert not isinstance(score, str)
        assert score.rounds == 8
        assert (score.reference_sum - score.team_sum > 0) is should_improve


def test_later_round_changes_do_not_change_historical_pattern_or_reference() -> None:
    metric = next(item for item in METRICS if item.name == "economy.type.full")
    old_and_later = target_rounds("d1")
    split = split_matches(old_and_later, "target")
    assert split is not None
    old, later = split
    historical = build_profile(old, "target", GEOMETRY)
    assert historical is not None
    first_later = min(r.action_started_at for r in later)
    reference = _reference_summary(
        (*reference_rounds(), *old, *later), "target", first_later, GEOMETRY
    )
    changed = target_rounds(None)
    changed_split = split_matches(changed, "target")
    assert changed_split is not None
    changed_old, changed_later = changed_split
    changed_profile = build_profile(changed_old, "target", GEOMETRY)
    assert changed_profile is not None
    changed_reference = _reference_summary(
        (*reference_rounds(), *changed_old, *changed_later),
        "target",
        min(r.action_started_at for r in changed_later),
        GEOMETRY,
    )
    assert _pattern(historical, old, "target", metric) == _pattern(
        changed_profile, changed_old, "target", metric
    )
    assert reference == changed_reference


def test_match_split_never_divides_a_game_and_requires_four_matches() -> None:
    rounds = tuple(
        make_round(f"game-{game}", number, game * 100 + number)
        for game in range(1, 6)
        for number in (1, 2)
    )
    split = split_matches(rounds, "target")
    assert split is not None
    old, later = split
    old_games = {r.game_id for r in old}
    later_games = {r.game_id for r in later}
    assert old_games.isdisjoint(later_games)
    assert len(old_games) == 2
    assert len(later_games) == 3
    assert split_matches(rounds[:6], "target") is None


def test_tied_carriers_and_opening_zones_are_all_retained() -> None:
    rounds = tuple(
        make_round(
            f"tie-{index // 4}",
            index % 4 + 1,
            index * 100,
            carriers=("d1", "d2"),
            zone="A Main" if index < 4 else "B Main",
        )
        for index in range(8)
    )
    profile = build_profile(rounds, "target", GEOMETRY)
    assert profile is not None
    carrier = _pattern(profile, rounds, "target", METRICS[0])
    zone = _pattern(profile, rounds, "target", METRICS[1])
    assert carrier.choices == ("d1", "d2")
    assert zone.choices == ("A Main", "B Main")
    later = tuple(
        make_round("tie-later", number, 2000 + number, carriers=("d1",), zone="A Main")
        for number in range(1, 5)
    )
    future = build_profile(later, "target", GEOMETRY)
    assert future is not None
    carrier_score = _score(
        METRICS[0], carrier, future, later, "target", ReferenceSummary({}, {}, Counter(), 30)
    )
    zone_score = _score(
        METRICS[1],
        zone,
        future,
        later,
        "target",
        ReferenceSummary({}, {}, Counter({"A Main": 30}), 30),
    )
    assert not isinstance(carrier_score, str) and carrier_score[1] == 2
    assert not isinstance(zone_score, str) and zone_score[1] == 2


def test_minimum_denominators_and_team_without_operator_are_omitted() -> None:
    full_metric = next(item for item in METRICS if item.name == "economy.type.full")
    rounds = target_rounds(None)
    split = split_matches(rounds, "target")
    assert split is not None
    old, later = split
    profile = build_profile(old, "target", GEOMETRY)
    future = build_profile(later, "target", GEOMETRY)
    assert profile is not None and future is not None
    assert (
        _score(full_metric, Pattern(7, 7), future, later, "target", summary_for_full())
        == "too_few_historical_rounds"
    )
    small_future = build_profile(later[:2], "target", GEOMETRY)
    assert small_future is not None
    assert (
        _score(
            full_metric,
            Pattern(8, 8),
            small_future,
            later[:2],
            "target",
            summary_for_full(),
        )
        == "too_few_later_rounds"
    )
    assert (
        _score(
            full_metric,
            Pattern(8, 8),
            future,
            later,
            "target",
            summary_for_full(29),
        )
        == "too_few_reference_rounds"
    )
    no_operator_rounds = tuple(
        make_round(r.game_id, r.number, r.action_started_at, carriers=()) for r in old
    )
    no_operator = build_profile(no_operator_rounds, "target", GEOMETRY)
    assert no_operator is not None
    carrier_pattern = _pattern(no_operator, no_operator_rounds, "target", METRICS[0])
    assert carrier_pattern.denominator == 0
    assert (
        _score(METRICS[0], carrier_pattern, future, later, "target", summary_for_full())
        == "too_few_historical_rounds"
    )


def test_reference_minimum_applies_to_each_reading_denominator() -> None:
    full_metric = next(item for item in METRICS if item.name == "economy.type.full")
    rounds = target_rounds("d1")
    split = split_matches(rounds, "target")
    assert split is not None
    _old, later = split
    future = build_profile(later, "target", GEOMETRY)
    assert future is not None
    # Plenty of reference defense rounds, but only 29 in this reading's denominator.
    sparse_full = ReferenceSummary(
        {"economy.type.full": 0}, {"economy.type.full": 29}, Counter({"A Main": 100}), 100
    )
    assert (
        _score(full_metric, Pattern(8, 8), future, later, "target", sparse_full)
        == "too_few_reference_rounds"
    )
    no_full_rounds = ReferenceSummary({}, {}, Counter({"A Main": 100}), 100)
    assert (
        _score(full_metric, Pattern(8, 8), future, later, "target", no_full_rounds)
        == "too_few_reference_rounds"
    )
    sparse_zone = ReferenceSummary(
        {"economy.type.full": 0}, {"economy.type.full": 100}, Counter({"A Main": 29}), 100
    )
    zone_pattern = Pattern(8, 8, ("A Main",))
    assert (
        _score(METRICS[1], zone_pattern, future, later, "target", sparse_zone)
        == "too_few_reference_rounds"
    )
    assert not isinstance(
        _score(full_metric, Pattern(8, 8), future, later, "target", sparse_zone), str
    )
    carrier_pattern = Pattern(8, 8, ("d1",))
    assert (
        _score(
            METRICS[0],
            carrier_pattern,
            future,
            later,
            "target",
            ReferenceSummary({}, {}, Counter(), 29),
        )
        == "too_few_reference_rounds"
    )
    assert not isinstance(
        _score(
            METRICS[0],
            carrier_pattern,
            future,
            later,
            "target",
            ReferenceSummary({}, {}, Counter(), 30),
        ),
        str,
    )


def test_later_rounds_without_operator_do_not_count_for_carrier() -> None:
    old = tuple(make_round("old", number, 100 + number) for number in range(1, 9))
    historical = build_profile(old, "target", GEOMETRY)
    assert historical is not None
    pattern = _pattern(historical, old, "target", METRICS[0])
    assert pattern.choices == ("d1",)
    summary = summary_for_full()
    with_operator = tuple(make_round("later", number, 1000 + number) for number in range(1, 4))
    without_operator = tuple(
        make_round("later", number, 1000 + number, carriers=()) for number in range(4, 9)
    )
    mixed = (*with_operator, *without_operator)
    future = build_profile(mixed, "target", GEOMETRY)
    assert future is not None
    score = _score(METRICS[0], pattern, future, mixed, "target", summary)
    assert not isinstance(score, str)
    assert score.rounds == 3
    assert score.team_sum == 3
    assert score.reference_sum == pytest.approx(3 / 5)
    too_few = (*with_operator[:2], *without_operator)
    too_few_future = build_profile(too_few, "target", GEOMETRY)
    assert too_few_future is not None
    assert (
        _score(METRICS[0], pattern, too_few_future, too_few, "target", summary)
        == "too_few_later_rounds"
    )


def test_carrier_reference_uses_the_carriers_of_each_round() -> None:
    old = tuple(make_round("old", number, 100 + number) for number in range(1, 9))
    historical = build_profile(old, "target", GEOMETRY)
    assert historical is not None
    pattern = _pattern(historical, old, "target", METRICS[0])
    later = (
        make_round("later", 1, 1001, carriers=("d1", "d2")),
        make_round("later", 2, 1002, carriers=("d2",)),
        make_round("later", 3, 1003, carriers=("d1",)),
    )
    future = build_profile(later, "target", GEOMETRY)
    assert future is not None
    score = _score(METRICS[0], pattern, future, later, "target", summary_for_full())
    assert not isinstance(score, str)
    assert score.team_sum == 2
    assert score.reference_sum == pytest.approx((2 + 1 + 1) / 5)


def test_filtered_out_historical_carrier_is_not_chosen() -> None:
    other_ids = ("x1", "x2", "x3", "x4", "x5")
    roster_ids = ("d1", "d2", "d3", "d4", "d5")
    # x1 carries most often, but in rounds of another roster and an older patch.
    filtered_out = tuple(
        make_round(
            "old-a",
            number,
            100 + number,
            carriers=("x1",),
            player_ids=other_ids,
            patch="11.05",
        )
        for number in range(1, 13)
    )
    kept = tuple(
        make_round("old-b", number, 1000 + number, carriers=("d2",), player_ids=roster_ids)
        for number in range(1, 9)
    )
    old = (*filtered_out, *kept)
    unfiltered = build_profile(old, "target", GEOMETRY)
    assert unfiltered is not None
    assert _pattern(unfiltered, old, "target", METRICS[0]).choices == ("x1",)
    roster = CurrentRoster(roster_ids, roster_ids, "2026-01-01")
    for filters in (Filters(roster=roster), Filters(patch="12")):
        profile = build_profile(old, "target", GEOMETRY, filters)
        assert profile is not None
        pattern = _pattern(profile, old, "target", METRICS[0])
        assert pattern == Pattern(8, 8, ("d2",))


def test_agent_reference_picks_the_agent_with_highest_operator_rate() -> None:
    agents = ("jett", "sova", "omen", "sage", "kayo")
    summary = ReferenceSummary(
        {},
        {},
        Counter(),
        40,
        Counter({"jett": 30, "sova": 4}),
        Counter({"jett": 40, "sova": 40, "omen": 40, "sage": 40, "kayo": 40}),
    )
    rates = agent_rates(summary)
    assert rates["jett"] == pytest.approx(0.75)
    assert rates["omen"] == 0
    hit = make_round("g", 1, 1, carriers=("d1",), agents=agents)
    miss = make_round("g", 2, 2, carriers=("d2",), agents=agents)
    assert agent_pick_hit(hit, "target", rates) == 1
    assert agent_pick_hit(miss, "target", rates) == 0
    tie_rates = {"jett": 0.5, "sova": 0.5, "omen": 0.1}
    assert agent_pick_hit(hit, "target", tie_rates) == 0.5
    assert agent_pick_hit(miss, "target", tie_rates) == 0.5
    # A missing agent has no rate: the best known agent is chosen.
    assert agent_pick_hit(miss, "target", {"sova": 0.2, "omen": 0.3}) == 0


def test_agent_reference_is_scored_and_ignores_rounds_after_the_cutoff() -> None:
    reference_agents = ("jett", "sova", "omen", "sage", "kayo")
    prior = tuple(
        make_round(
            f"reference-{index // 2}",
            index % 2 + 1,
            100 + index * 10,
            team="reference",
            opponent="target",
            carriers=("d1",),
            agents=reference_agents,
        )
        for index in range(32)
    )
    old_patch = make_round(
        "reference-old-patch",
        1,
        50,
        team="reference",
        opponent="target",
        carriers=("d2",),
        agents=reference_agents,
        patch="11.01",
    )
    after_cutoff = tuple(
        make_round(
            f"reference-late-{index}",
            1,
            10_000 + index,
            team="reference",
            opponent="target",
            carriers=("d2",),
            agents=("sova", "jett", "omen", "sage", "kayo"),
        )
        for index in range(40)
    )
    cutoff = 5_000
    summary = _reference_summary((*prior, old_patch), "target", cutoff, GEOMETRY, "12")
    changed = _reference_summary(
        (*prior, old_patch, *after_cutoff), "target", cutoff, GEOMETRY, "12"
    )
    assert summary == changed
    assert summary.agent_carries == Counter({"jett": 32})
    assert summary.agent_appearances["sova"] == 32
    target_agents = ("sova", "jett", "omen", "sage", "kayo")
    old = tuple(
        make_round("old", number, 6_000 + number, carriers=("d1",), agents=target_agents)
        for number in range(1, 9)
    )
    later = tuple(
        make_round("later", number, 7_000 + number, carriers=("d2",), agents=target_agents)
        for number in range(1, 4)
    )
    historical = build_profile(old, "target", GEOMETRY)
    future = build_profile(later, "target", GEOMETRY)
    assert historical is not None and future is not None
    pattern = _pattern(historical, old, "target", METRICS[0])
    score = _score(METRICS[0], pattern, future, later, "target", summary)
    assert not isinstance(score, str)
    assert score.team_sum == 0
    assert score.agent_reference_sum == 3


def test_carrier_who_leaves_the_team_scores_as_a_miss() -> None:
    rounds = target_rounds("d2")
    split = split_matches(rounds, "target")
    assert split is not None
    old, later = split
    historical = build_profile(old, "target", GEOMETRY)
    future = build_profile(later, "target", GEOMETRY)
    assert historical is not None and future is not None
    pattern = _pattern(historical, old, "target", METRICS[0])
    score = _score(METRICS[0], pattern, future, later, "target", summary_for_full())
    assert not isinstance(score, str)
    assert score[1] == 0


def test_grouped_bootstrap_is_reproducible() -> None:
    cases = [
        CaseScore("team-a", "map-a", "metric", "base", 5, 1.0, 2.0),
        CaseScore("team-a", "map-b", "metric", "base", 3, 0.5, 1.0),
        CaseScore("team-b", "map-a", "metric", "base", 2, 1.5, 2.0),
    ]
    assert bootstrap_ci(cases, seed=7) == bootstrap_ci(cases, seed=7)
    agent_cases = [
        CaseScore("team-a", "map-a", "carrier", "base", 5, 3.0, 1.0, None, 2.0),
        CaseScore("team-b", "map-a", "carrier", "base", 4, 1.0, 1.0, None, 3.0),
    ]
    assert bootstrap_ci(agent_cases, seed=7, kind="choice", agent_reference=True) == (
        bootstrap_ci(agent_cases, seed=7, kind="choice", agent_reference=True)
    )


def test_bootstrap_improvement_sign_matches_choice_and_brier_values() -> None:
    better = [CaseScore("team-a", "map-a", "metric", "base", 10, 8.0, 2.0)]
    worse = [CaseScore("team-a", "map-a", "metric", "base", 10, 2.0, 8.0)]
    choice_interval = bootstrap_ci(better, kind="choice")
    brier_interval = bootstrap_ci(worse, kind="brier")
    assert choice_interval is not None and choice_interval[0] > 0
    assert brier_interval is not None and brier_interval[0] > 0


def test_validate_cli_reads_only_temporary_cache_and_writes_json(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    cache_dir = tmp_path / "cache"
    map_rounds = (*reference_rounds(), *target_rounds())
    save_rounds(cache_dir / "rounds" / "testmap" / "series.json", map_rounds)
    save_calibration(CALIBRATION, cache_dir / "minimaps" / "testmap.json")
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(cache_dir))
    monkeypatch.setenv("STL_DATA_DIR", str(tmp_path / "no-data-directory"))
    assert main(["validate", "--map", "testmap", "--workers", "1", "--json"]) == 0
    output = json.loads(capsys.readouterr().out)
    saved = json.loads((cache_dir / "validation" / "validation.json").read_text())
    assert output["maps"] == ["testmap"]
    assert output["output"] == saved["output"]
    assert output["constants"]["smoothing_strength"] == 10
    carrier_total = next(
        row
        for row in output["results"]
        if row["metric"] == "carrier" and row["variant"] == "base" and row["map"] == "total"
    )
    assert {"agent_reference_value", "agent_difference", "agent_ci95"} <= carrier_total.keys()

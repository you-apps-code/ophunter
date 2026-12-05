import json
from dataclasses import replace
from pathlib import Path

import pytest
from fakes import write_games_csv
from feeds import GAME, FeedBuilder

from ophunter.cli import main
from ophunter.config import Settings
from ophunter.grid_feed import feed_path
from ophunter.maps import Callout, MapCalibration, save_calibration
from ophunter.profile import (
    CurrentRoster,
    Filters,
    SampleLevel,
    Share,
    TeamLookupError,
    build_profile,
    evidence_rows,
    find_evidence,
    profile_lines,
    profile_to_dict,
    resolve_team,
    roster_from_rounds,
    sample_level,
)
from ophunter.queries import NoCachedRounds, NoDefenseRounds, load_profile
from ophunter.rounds import Kill, PlayerRound, Round, TeamRound, Track
from ophunter.store import save_rounds
from ophunter.zones import MapGeometry

# Invented straight map: attackers spawn at x=0, A Main at x=4000, A Site at x=6000.
CALLOUTS = (
    Callout("Attacker Side Spawn", 0.0, 0.0),
    Callout("A Main", 4000.0, 0.0),
    Callout("A Site", 6000.0, 0.0),
    Callout("A Back", 8000.0, 0.0),
)
CALIBRATION = MapCalibration("testmap", 0.0001, -0.0001, 0.5, 0.5, CALLOUTS)
GEOMETRY = MapGeometry(CALIBRATION)
DEF = [f"d{i}" for i in range(1, 6)]
ATT = [f"a{i}" for i in range(1, 6)]
FULL_LOADOUT = 5_000  # per player: 25,000 for the team, a full buy


def player(
    pid: str,
    team: str,
    operator: bool = False,
    money: int = 9_000,
    at_start: bool = False,
    at_end: bool = False,
) -> PlayerRound:
    return PlayerRound(
        pid, pid.upper(), team, "jett", money, FULL_LOADOUT, at_start, operator, at_end
    )


def make_round(
    number: int,
    game: str = "g-1",
    carrier: str | None = "d1",
    samples: tuple[tuple[float, float, float], ...] = ((0.0, 4000.0, 0.0),),
    kills: tuple[Kill, ...] = (),
    ends_with_operator: bool = False,
    starts_with_operator: bool = False,
    pistol: bool = False,
) -> Round:
    defenders = tuple(
        player(
            pid,
            "t-def",
            operator=pid == carrier,
            at_start=pid == carrier and starts_with_operator,
            at_end=pid == carrier and ends_with_operator,
        )
        for pid in DEF
    )
    return Round(
        series_id="1000001",
        game_id=game,
        map_name="testmap",
        patch="99.01",
        number=number,
        action_started_at=1_000.0 * number,
        duration=90.0,
        teams=(TeamRound("t-def", "Defenders", "defender"), TeamRound("t-att", "Att", "attacker")),
        players=defenders + tuple(player(pid, "t-att") for pid in ATT),
        winner_team_id="t-def",
        plant_t=None,
        kills=kills,
        operator_hits=(),
        abilities=(),
        tracks=(Track(carrier, samples),) if carrier else (),
        pistol=pistol,
    )


def test_sample_levels() -> None:
    assert sample_level(9, 9) is SampleLevel.LOW
    assert sample_level(30, 2) is SampleLevel.LOW
    assert sample_level(10, 3) is SampleLevel.MEDIUM
    assert sample_level(20, 4) is SampleLevel.MEDIUM
    assert sample_level(20, 5) is SampleLevel.SOLID


def test_header_counts_operator_rounds_and_main_carrier() -> None:
    rounds = [make_round(1, pistol=True, carrier=None), make_round(2), make_round(3)]
    rounds.append(make_round(4, carrier="d2"))
    p = build_profile(rounds, "t-def", GEOMETRY)
    assert p is not None
    h = p.header
    assert (h.defense_rounds, str(h.operator_rounds), h.matches) == (4, "3/4", 1)
    assert h.main_carrier is not None
    assert (h.main_carrier.name, str(h.main_carrier.share)) == ("D1", "2/3")
    assert h.level is SampleLevel.LOW
    assert any("Low sample" in w for w in h.warnings)


def test_attack_rounds_are_ignored() -> None:
    r = make_round(1)
    swapped = replace(
        r,
        teams=(TeamRound("t-def", "Defenders", "attacker"), TeamRound("t-att", "Att", "defender")),
    )
    assert build_profile([swapped], "t-def", GEOMETRY) is None


def test_opening_zone_and_whether_it_holds() -> None:
    holds = ((0.0, 4000.0, 0.0),)  # A Main the whole round
    falls_back = ((0.0, 4000.0, 0.0), (20.0, 6000.0, 0.0))  # A Main, then A Site from 20 s
    rounds = [make_round(1, samples=holds), make_round(2, samples=falls_back)]
    rounds.append(make_round(3, samples=((0.0, 6000.0, 0.0),)))
    p = build_profile(rounds, "t-def", GEOMETRY)
    assert p is not None
    opening = {o.phase: o for o in p.opening}
    first = opening["0-20s"]
    assert [(z.name, str(z.share), z.outside_site) for z in first.zones] == [
        ("A Main", "2/3", True),
        ("A Site", "1/3", False),
    ]
    assert str(first.outside_site) == "2/3" and first.holds_opening_zone is None
    holds_share = opening["20-40s"].holds_opening_zone
    assert holds_share is not None and str(holds_share) == "2/3"
    positions = p.positions[("g-1", 1)]
    assert [(item.phase, item.zone, item.x, item.y) for item in positions] == [
        ("0-20s", "A Main", 4000.0, 0.0),
        ("20-40s", "A Main", 4000.0, 0.0),
        ("40s-plant", "A Main", 4000.0, 0.0),
    ]


def test_first_kill_outcomes_and_carrier_deaths() -> None:
    op_kill = Kill(5.0, "d1", "a1", "operator", (4000.0, 0.0), (1000.0, 0.0))
    carrier_dies = Kill(8.0, "a1", "d1", "vandal", (1000.0, 0.0), (4000.0, 0.0))
    other = Kill(9.0, "a2", "d3", "vandal", None, None)
    late_death = Kill(30.0, "a2", "d1", "vandal", None, (6000.0, 0.0))
    rounds = [
        make_round(1, kills=(op_kill, late_death)),
        make_round(2, kills=(carrier_dies,)),
        make_round(3, kills=(other,)),
    ]
    p = build_profile(rounds, "t-def", GEOMETRY)
    assert p is not None
    fk = p.first_kill
    assert (str(fk.operator_kill), str(fk.carrier_dies_first), str(fk.other)) == (
        "1/3",
        "1/3",
        "1/3",
    )
    assert fk.carrier_deaths == 2
    assert {z.name: str(z.share) for z in fk.death_zones} == {"A Main": "1/2", "A Site": "1/2"}
    assert {d.name: str(d.share) for d in fk.death_phases} == {"0-20s": "1/2", "20-40s": "1/2"}
    assert (fk.operator_kills, str(fk.rounds_with_operator_kill)) == (1, "1/3")


def test_economy_presence_and_continuity_within_a_side() -> None:
    rounds = [
        make_round(1, carrier=None, pistol=True),
        make_round(2, ends_with_operator=True),
        make_round(3, starts_with_operator=True, ends_with_operator=True),
        make_round(4, carrier=None),
        make_round(12, ends_with_operator=True),  # last round before the sides switch
    ]
    p = build_profile(rounds, "t-def", GEOMETRY)
    assert p is not None
    e = p.economy
    assert {t.name: str(t.share) for t in e.by_round_type} == {"full": "3/4", "pistol": "0/1"}
    assert str(e.ends_with_operator) == "3/3"
    # Round 2 -> 3 keeps it; round 3 -> 4 loses it; round 12 has no next defense round.
    assert str(e.has_it_next_round) == "1/2"
    assert {o.name: o.share.count for o in e.origin_deduction} == {"bought": 2, "kept": 1}
    afford = e.could_afford_not_carried_deduction
    assert afford is not None and str(afford) == "1/4"


def test_team_without_operator_still_has_a_header() -> None:
    p = build_profile([make_round(1, carrier=None)], "t-def", GEOMETRY)
    assert p is not None
    assert str(p.header.operator_rounds) == "0/1" and p.header.main_carrier is None
    assert p.positions == {}
    assert p.opening == ()
    assert any("Economy" in line for line in profile_lines(p))


def test_resolve_team_by_id_exact_and_partial_name() -> None:
    names = {"79": {"Cloud9"}, "3429": {"Cloud9 GC"}, "96": {"G2 Esports", "G2"}}
    assert resolve_team("79", names) == "79"
    assert resolve_team("cloud9", names) == "79"
    assert resolve_team("esports", names) == "96"
    with pytest.raises(TeamLookupError) as ambiguous:
        resolve_team("cloud", names)
    assert [tid for tid, _ in ambiguous.value.candidates] == ["3429", "79"]
    with pytest.raises(TeamLookupError):
        resolve_team("nobody", names)


def test_profile_command_end_to_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    data, cache = tmp_path / "data", tmp_path / "cache"
    write_games_csv(data, [(GAME.series_id, GAME.game_id, GAME.map_name, True)])
    save_calibration(CALIBRATION, cache / "minimaps" / "testmap.json")
    feed = FeedBuilder()
    feed.start_round(0)
    feed.inventory["d1"] = ["classic", "operator"]
    feed.end_buy(30)
    feed.move(31, "d1", 4000.0, 0.0)
    feed.kill(40, "d1", "a1", "operator")
    feed.win(60, "t-def")
    feed.write(feed_path(data, GAME.series_id))
    monkeypatch.setenv("STL_DATA_DIR", str(data))
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(cache))
    assert main(["build", "--map", "testmap", "--workers", "1"]) == 0
    capsys.readouterr()

    assert main(["profile", "--team", "t-def", "--map", "testmap", "--json"]) == 0
    parsed = json.loads(capsys.readouterr().out)
    assert parsed["header"]["operator_rounds"]["count"] == 1
    assert parsed["opening"][0]["zones"][0]["name"] == "A Main"
    assert parsed["first_kill"]["operator_kill"]["count"] == 1

    assert main(["profile", "--team", "T-DEF", "--map", "testmap"]) == 0
    out = capsys.readouterr().out
    assert '"A Main" 1/1*' in out and "Low sample" in out

    assert main(["profile", "--team", "nobody", "--map", "testmap"]) == 1
    assert "No team matching" in capsys.readouterr().out

    # Without rosters.csv the current roster falls back to the latest cached round.
    assert main(["profile", "--team", "t-def", "--map", "testmap", "--roster", "current"]) == 0
    assert "current roster (D1, D2, D3, D4, D5" in capsys.readouterr().out
    assert main(["profile", "--team", "t-def", "--map", "testmap", "--patch", "12"]) == 1
    assert "that pass the filters" in capsys.readouterr().out
    with pytest.raises(SystemExit):
        main(["profile", "--team", "t-def", "--map", "testmap", "--since", "2026-13-01"])

    base = ["rounds", "--team", "t-def", "--map", "testmap"]
    assert main(base) == 0
    assert "opening.0-20s.zone.a-main" in capsys.readouterr().out
    assert main([*base, "--pattern", "opening.0-20s.zone.a-main"]) == 0
    out = capsys.readouterr().out
    assert "1/1 rounds" in out and "matches" in out and "D1 (jett)" in out
    assert main([*base, "--pattern", "first_kill.operator_kill", "--json"]) == 0
    [row] = json.loads(capsys.readouterr().out)["rounds"]
    assert row["matches"] is True and row["first_kill"] == "operator_kill"
    assert main([*base, "--pattern", "nope"]) == 1
    assert "Unknown pattern" in capsys.readouterr().out


DAY = 86_400.0


def dated(r: Round, day: int, patch: str = "99.01") -> Round:
    """The round moved to 2026-01-<day> on the given patch."""
    return replace(r, action_started_at=1_767_225_600.0 + (day - 1) * DAY, patch=patch)


def test_date_and_patch_filters() -> None:
    rounds = [
        dated(make_round(1), 1, "11.10"),
        dated(make_round(2), 10, "12.01"),
        dated(make_round(3), 20, "12.08"),
    ]

    def keep(f: Filters) -> list[int]:
        return [r.number for r in rounds if f.keeps(r, "t-def")]

    assert keep(Filters(since="2026-01-10")) == [2, 3]
    assert keep(Filters(until="2026-01-10")) == [1, 2]
    assert keep(Filters(patch="12")) == [2, 3]
    assert keep(Filters(patch="12.08")) == [3]
    assert keep(Filters(patch="1")) == []  # a prefix is a whole major version, not "1..."
    assert not Filters().active and Filters(patch="12").active


def test_current_roster_keeps_rounds_with_four_of_five() -> None:
    stand_in = make_round(2)
    swapped = tuple(
        replace(p, player_id="sub") if p.player_id == "d5" else p for p in stand_in.players
    )
    two_out = tuple(
        replace(p, player_id=f"x{p.player_id}") if p.player_id in ("d4", "d5") else p
        for p in stand_in.players
    )
    rounds = [
        make_round(1),
        replace(stand_in, players=swapped),
        replace(make_round(3), players=two_out),
    ]
    roster = CurrentRoster(tuple(DEF), tuple(DEF), "2026-01-01")
    p = build_profile(rounds, "t-def", GEOMETRY, Filters(roster=roster))
    assert p is not None
    assert p.header.defense_rounds == 2 and p.header.filters.roster == roster
    assert "current roster" in "\n".join(profile_lines(p))


def test_filters_that_leave_nothing_return_none() -> None:
    assert build_profile([make_round(1)], "t-def", GEOMETRY, Filters(patch="12")) is None


def test_query_errors_are_typed_and_do_not_print(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    settings = Settings(tmp_path / "data", tmp_path / "cache")
    with pytest.raises(NoCachedRounds):
        load_profile(settings, "testmap", "t-def")
    assert capsys.readouterr().out == ""

    save_calibration(CALIBRATION, settings.minimaps_dir / "testmap.json")
    save_rounds(settings.cache_dir / "rounds" / "testmap" / "1000001.json", [make_round(1)])
    with pytest.raises(TeamLookupError):
        load_profile(settings, "testmap", "unknown")
    with pytest.raises(NoDefenseRounds) as no_rounds:
        load_profile(settings, "testmap", "t-def", patch="12")
    assert no_rounds.value.filtered
    assert capsys.readouterr().out == ""


def test_roster_from_rounds_uses_the_latest_round() -> None:
    later = make_round(2)
    renamed = tuple(
        replace(p, player_id="new") if p.player_id == "d1" else p for p in later.players
    )
    roster = roster_from_rounds([make_round(1), replace(later, players=renamed)], "t-def")
    assert roster is not None and "new" in roster.player_ids and "d1" not in roster.player_ids
    assert roster_from_rounds([make_round(1)], "nobody") is None


def _shares(value: object) -> list[Share]:
    """Every Share inside a profile section, however deep."""
    if isinstance(value, Share):
        return [value]
    if isinstance(value, (list, tuple)):
        return [s for item in value for s in _shares(item)]
    if hasattr(value, "__dataclass_fields__"):
        return [s for name in value.__dataclass_fields__ for s in _shares(getattr(value, name))]
    return []


def evidence_rounds() -> list[Round]:
    op_kill = Kill(5.0, "d1", "a1", "operator", (4000.0, 0.0), (1000.0, 0.0))
    return [
        make_round(1, carrier=None, pistol=True),
        make_round(2, kills=(op_kill,)),
        make_round(3, samples=((0.0, 6000.0, 0.0),), ends_with_operator=True),
        make_round(4, starts_with_operator=True),
    ]


def test_every_figure_has_the_rounds_behind_it() -> None:
    p = build_profile(evidence_rounds(), "t-def", GEOMETRY)
    assert p is not None
    sections = (p.header, p.opening, p.first_kill, p.economy)
    shares = [s for section in sections for s in _shares(section)]
    assert shares and all(s.pattern in p.evidence for s in shares)
    for s in shares:
        found = p.evidence[s.pattern]
        assert (found.share, len(found.rounds), len(found.matched)) == (s, s.total, s.count)
        assert found.matched <= set(found.rounds) <= set(p.rows)


def test_zone_evidence_marks_matches_and_exceptions_newest_first() -> None:
    p = build_profile(evidence_rounds(), "t-def", GEOMETRY)
    assert p is not None
    found = find_evidence(p, "opening.0-20s.zone.a-main")
    assert str(found.share) == "2/3" and found.label == 'Carrier in "A Main" in 0-20s'
    rows = evidence_rows(p, found)
    assert [(row.number, ok) for row, ok in rows] == [(4, True), (3, False), (2, True)]
    newest = rows[0][0]
    assert (newest.carrier, newest.opening_zone, newest.round_type) == ("D1", "A Main", "full")
    assert (newest.rival, newest.won, newest.first_kill) == ("Att", True, "other")
    assert p.rows["g-1", 1].carrier is None and p.rows["g-1", 1].first_kill is None
    assert rows[2][0].first_kill == "operator_kill"


def test_unknown_pattern_suggests_close_ids() -> None:
    p = build_profile(evidence_rounds(), "t-def", GEOMETRY)
    assert p is not None
    with pytest.raises(KeyError, match=r"opening\.0-20s\.zone\.a-main"):
        find_evidence(p, "a-main")


def test_profile_json_carries_pattern_ids_but_not_the_rounds() -> None:
    p = build_profile(evidence_rounds(), "t-def", GEOMETRY)
    assert p is not None
    parsed = json.loads(json.dumps(profile_to_dict(p)))
    assert set(parsed) == {"header", "opening", "first_kill", "economy"}
    assert parsed["first_kill"]["operator_kill"]["pattern"] == "first_kill.operator_kill"

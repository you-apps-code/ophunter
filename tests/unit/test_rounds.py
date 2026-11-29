from pathlib import Path

import pytest
from feeds import GAME, FeedBuilder

from ophunter.economy import (
    OperatorOrigin,
    RoundType,
    operator_carriers,
    operator_origin,
    round_type,
)
from ophunter.rounds import Round, parse_rounds, round_from_dict, round_to_dict


def two_rounds(tmp_path: Path) -> list[Round]:
    """Round 1: pistol, defenders win. Round 2: d1 buys an Operator, gets the first kill,
    attackers plant and win; d1 keeps the Operator for round 3, which is rolled back."""
    feed = FeedBuilder()
    feed.start_round(0)
    feed.end_buy(30)
    feed.kill(40, "a1", "d2", "ghost")
    feed.win(60, "t-def")

    feed.money["d1"] = 5000
    feed.start_round(70)
    feed.inventory["d1"] = ["classic", "operator"]
    for pid in feed.loadout:
        feed.loadout[pid] = 4500
    feed.end_buy(100)
    feed.move(102, "d1", 500.0, 600.0)
    feed.hit(104, "d1", "a2", "operator")
    feed.kill(105, "d1", "a2", "operator")
    feed.kill(110, "a3", "d1", "vandal")
    feed.move(111, "d1", 900.0, 900.0)  # d1 is dead: this position must be ignored
    feed.plant(130, "a3")
    feed.win(150, "t-att")

    feed.start_round(160)
    feed.end_buy(190)
    feed.undo_round(195, 3)

    path = tmp_path / "events_1000001_grid.jsonl.zst"
    feed.write(path)
    return parse_rounds(path, [GAME])


def test_rounds_in_order_and_rolled_back_round_dropped(tmp_path: Path) -> None:
    rounds = two_rounds(tmp_path)
    assert [r.number for r in rounds] == [1, 2]
    assert [r.winner_team_id for r in rounds] == ["t-def", "t-att"]
    assert rounds[0].team("defender") is not None
    assert rounds[1].action_started_at - rounds[0].action_started_at == pytest.approx(70)


def test_first_kill_weapon_and_times_since_action_start(tmp_path: Path) -> None:
    r = two_rounds(tmp_path)[1]
    first = r.first_kill
    assert first is not None
    assert (first.killer_id, first.victim_id, first.weapon) == ("d1", "a2", "operator")
    assert first.t == pytest.approx(5)
    assert first.killer_at == (500.0, 600.0)
    assert r.plant_t == pytest.approx(30) and r.planter_id == "a3"
    assert r.duration == pytest.approx(55)


def test_operator_hits_and_carrier(tmp_path: Path) -> None:
    r = two_rounds(tmp_path)[1]
    assert [(h.attacker_id, h.victim_id) for h in r.operator_hits] == [("d1", "a2")]
    carriers = operator_carriers(r, "t-def")
    assert [p.player_id for p in carriers] == ["d1"]
    assert carriers[0].agent == "jett"
    assert operator_origin(carriers[0]) is OperatorOrigin.BOUGHT
    assert carriers[0].operator_at_round_end is True


def test_positions_only_while_alive(tmp_path: Path) -> None:
    r = two_rounds(tmp_path)[1]
    track = next(t for t in r.tracks if t.player_id == "d1")
    assert (500.0, 600.0) in [s[1:] for s in track.samples]
    assert all(s[1:] != (900.0, 900.0) for s in track.samples)
    # Positions are stored only when they change.
    assert len(track.samples) == len({s[1:] for s in track.samples})


def test_round_types(tmp_path: Path) -> None:
    rounds = two_rounds(tmp_path)
    assert round_type(rounds[0], "t-def") is RoundType.PISTOL
    assert round_type(rounds[1], "t-def") is RoundType.FULL


def test_round_survives_json_round_trip(tmp_path: Path) -> None:
    r = two_rounds(tmp_path)[1]
    assert round_from_dict(round_to_dict(r)) == r


def test_ghost_round_without_winner_is_dropped(tmp_path: Path) -> None:
    feed = FeedBuilder()
    feed.start_round(0)
    feed.end_buy(30)
    feed.win(60, "t-def")
    feed.start_round(70)  # ghost: buy ends but nobody wins
    feed.end_buy(100)
    feed.start_round(110)
    feed.end_buy(140)
    feed.win(170, "t-att")
    path = tmp_path / "ghost.jsonl.zst"
    feed.write(path)
    assert [r.number for r in parse_rounds(path, [GAME])] == [1, 3]


def test_pistol_is_first_round_and_first_after_side_switch(tmp_path: Path) -> None:
    feed = FeedBuilder()
    for index in range(3):
        if index == 2:
            feed.sides_swapped = True
        start = index * 100
        feed.start_round(start)
        feed.end_buy(start + 30)
        feed.win(start + 60, "t-def")
    path = tmp_path / "pistols.jsonl.zst"
    feed.write(path)
    assert [r.pistol for r in parse_rounds(path, [GAME])] == [True, False, True]

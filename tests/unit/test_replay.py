import json
from pathlib import Path

import pytest
from fakes import write_games_csv, write_rgba_png
from feeds import GAME, FeedBuilder

from ophunter.cli import main
from ophunter.grid_feed import feed_path
from ophunter.maps import Callout, MapCalibration, save_calibration
from ophunter.replay import build_replay, replay_lines, replay_svg
from ophunter.rounds import AbilityUse, Hit, Kill, PlayerRound, Round, TeamRound, Track
from ophunter.zones import MapGeometry

CALLOUTS = (
    Callout("Attacker Side Spawn", 0.0, 0.0),
    Callout("A Main", 4000.0, 0.0),
    Callout("A Site", 6000.0, 0.0),
)
CALIBRATION = MapCalibration("testmap", 0.0001, -0.0001, 0.5, 0.5, CALLOUTS)
GEOMETRY = MapGeometry(CALIBRATION)


def player(pid: str, team: str, operator: bool = False) -> PlayerRound:
    return PlayerRound(pid, pid.upper(), team, "jett", 9_000, 5_000, False, operator, False)


def a_round() -> Round:
    return Round(
        series_id="1000001",
        game_id="g-1",
        map_name="testmap",
        patch="99.01",
        number=7,
        action_started_at=0.0,
        duration=60.0,
        teams=(TeamRound("t-def", "Def", "defender"), TeamRound("t-att", "Att", "attacker")),
        players=(player("d1", "t-def", operator=True), player("a1", "t-att")),
        winner_team_id="t-att",
        plant_t=40.0,
        kills=(Kill(10.0, "d1", "a2", "operator", (4000.0, 0.0), (1000.0, 0.0)),),
        operator_hits=(Hit(10.0, "d1", "a2", (4000.0, 0.0)),),
        abilities=(AbilityUse(2.0, "a1", "tailwind"),),
        tracks=(
            Track("d1", ((0.0, 6000.0, 0.0), (5.0, 4000.0, 0.0))),
            Track("a1", ((0.0, 0.0, 0.0), (30.0, 6000.0, 0.0))),
        ),
        planter_id="a1",
    )


def test_replay_has_minimap_positions_and_every_event_in_order() -> None:
    replay = build_replay(a_round(), GEOMETRY)
    d1 = next(t for t in replay.tracks if t.player_id == "d1")
    assert (d1.samples[1].x, d1.samples[1].u, d1.samples[1].v) == pytest.approx((4000.0, 0.5, 0.1))
    assert [(e.t, e.kind) for e in replay.events] == [
        (2.0, "ability"),
        (10.0, "kill"),
        (10.0, "operator_hit"),
        (40.0, "plant"),
    ]
    kill = replay.events[1]
    assert (kill.actor_id, kill.target_id, kill.detail) == ("d1", "a2", "operator")
    assert kill.zone == "Attacker Side Spawn" and kill.from_at == pytest.approx((0.5, 0.1))
    plant = replay.events[-1]
    assert (plant.actor_id, plant.zone) == ("a1", "A Site")
    assert replay.round_types == {"t-def": "eco", "t-att": "eco"}


def test_replay_text_and_picture() -> None:
    replay = build_replay(a_round(), GEOMETRY)
    text = "\n".join(replay_lines(replay))
    assert "won by Att (attacker)" in text and "D1 (jett, Operator)" in text
    assert 'D1 kills a2 (operator) in "Attacker Side Spawn"' in text
    assert 'Spike planted by A1 in "A Site"' in text
    svg = replay_svg(replay, b"png", 100)
    assert svg.count("<polyline") == 3 and "stroke-dasharray" in svg and "<rect x=" in svg


def test_replay_command(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    data, cache = tmp_path / "data", tmp_path / "cache"
    write_games_csv(data, [(GAME.series_id, GAME.game_id, GAME.map_name, True)])
    save_calibration(CALIBRATION, cache / "minimaps" / "testmap.json")
    write_rgba_png(cache / "minimaps" / "testmap.png", [[255] * 10] * 10)
    feed = FeedBuilder()
    feed.start_round(0)
    feed.end_buy(30)
    feed.move(35, "a1", 6000.0, 0.0)
    feed.plant(60, "a1")
    feed.win(70, "t-att")
    feed.write(feed_path(data, GAME.series_id))
    monkeypatch.setenv("STL_DATA_DIR", str(data))
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(cache))
    assert main(["build", "--map", "testmap", "--workers", "1"]) == 0
    capsys.readouterr()

    base = ["replay", "--map", "testmap", "--series", GAME.series_id, "--round", "1"]
    assert main([*base, "--json"]) == 0
    parsed = json.loads(capsys.readouterr().out)
    assert len(parsed["players"]) == 10 and parsed["events"][-1]["kind"] == "plant"
    assert parsed["events"][-1]["actor_id"] == "a1"

    assert main(base) == 0
    out = capsys.readouterr().out
    assert 'Spike planted by A1 in "A Site"' in out
    assert (cache / "checks" / "replay-testmap-1000001-1.svg").is_file()

    assert main([*base[:-1], "9"]) == 1
    assert "no round 9" in capsys.readouterr().out

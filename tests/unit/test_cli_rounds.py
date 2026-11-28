import json
from pathlib import Path

import pytest
from fakes import write_games_csv
from feeds import GAME, FeedBuilder

from ophunter.cli import main
from ophunter.grid_feed import feed_path


def test_build_then_list_rounds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    data, cache = tmp_path / "data", tmp_path / "cache"
    write_games_csv(data, [(GAME.series_id, GAME.game_id, GAME.map_name, True)])
    feed = FeedBuilder()
    feed.start_round(0)
    feed.end_buy(30)
    feed.kill(40, "d1", "a1", "vandal")
    feed.win(60, "t-def")
    feed.write(feed_path(data, GAME.series_id))
    monkeypatch.setenv("STL_DATA_DIR", str(data))
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(cache))

    assert main(["build", "--map", "testmap", "--workers", "1"]) == 0
    assert "1 rounds from 1 series" in capsys.readouterr().out

    assert main(["rounds", "--map", "testmap", "--series", GAME.series_id, "--json"]) == 0
    [parsed] = json.loads(capsys.readouterr().out)
    assert parsed["number"] == 1 and parsed["pistol"] is True
    assert parsed["kills"][0]["weapon"] == "vandal"

    assert main(["rounds", "--map", "testmap", "--series", GAME.series_id]) == 0
    assert "1st D1 vandal 10s" in capsys.readouterr().out


def test_rounds_without_cache_explains_what_to_do(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(tmp_path))
    assert main(["rounds", "--map", "testmap", "--series", "1000001"]) == 1
    assert "ophunter build" in capsys.readouterr().out

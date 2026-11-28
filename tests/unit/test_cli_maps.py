import json
from pathlib import Path

import pytest
from fakes import event, player, write_feed, write_games_csv, write_rgba_png
from test_maps import calibration

from ophunter.cli import main
from ophunter.grid_feed import feed_path
from ophunter.maps import save_calibration


def setup_check(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, xs: list[float]) -> None:
    data, cache = tmp_path / "data", tmp_path / "cache"
    write_games_csv(data, [("1000001", "g-1", "testmap", True)])
    write_feed(feed_path(data, "1000001"), [[event("g-1", [player("p1", x, 0.0)])] for x in xs])
    save_calibration(calibration(), cache / "minimaps" / "testmap.json")
    # 10x10 minimap whose top half (rows 0-4) is drawn.
    write_rgba_png(cache / "minimaps" / "testmap.png", [[255] * 10] * 5 + [[0] * 10] * 5)
    monkeypatch.setenv("STL_DATA_DIR", str(data))
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(cache))


def test_check_passes_when_positions_land_on_the_minimap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Positive game x moves up the image (row < 5): on the drawn half.
    setup_check(tmp_path, monkeypatch, [1000.0] * 20)
    assert main(["maps", "check", "--map", "testmap", "--json"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["positions"] == 20 and result["passed"] is True
    assert Path(result["overlay"]).is_file()


def test_check_fails_when_positions_fall_off_the_minimap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup_check(tmp_path, monkeypatch, [1000.0] * 5 + [-1000.0] * 15)
    assert main(["maps", "check", "--map", "testmap", "--json"]) == 1
    assert json.loads(capsys.readouterr().out)["share"] == 0.25

import json
import os
import shutil
from datetime import UTC, datetime
from pathlib import Path

import pytest

from ophunter import cli
from ophunter.cli import main
from ophunter.config import Settings
from ophunter.export import DemoExportNotConfigured, export_demo, export_full
from ophunter.maps import Callout, MapCalibration, save_calibration
from ophunter.rounds import PlayerRound, Round, TeamRound, Track
from ophunter.store import save_rounds

CALIBRATION = MapCalibration(
    "testmap",
    0.0001,
    0.0001,
    0.5,
    0.1,
    (
        Callout("Attacker Side Spawn", 0.0, 0.0),
        Callout("A Main", 4000.0, 0.0),
        Callout("A Site", 6000.0, 0.0),
        Callout("A Back", 8000.0, 0.0),
    ),
)


def _round(number: int, x: float) -> Round:
    defenders = tuple(
        PlayerRound(f"d{i}", f"D{i}", "t-def", "jett", 9000, 5000, False, i == 1, False)
        for i in range(1, 6)
    )
    attackers = tuple(
        PlayerRound(f"a{i}", f"A{i}", "t-att", "sage", 9000, 5000, False, False, False)
        for i in range(1, 6)
    )
    return Round(
        series_id="series-1",
        game_id="game-1",
        map_name="testmap",
        patch="1.0",
        number=number,
        action_started_at=datetime(2026, 1, number, tzinfo=UTC).timestamp(),
        duration=60.0,
        teams=(
            TeamRound("t-def", "Invented Defenders", "defender"),
            TeamRound("t-att", "Invented Attackers", "attacker"),
        ),
        players=defenders + attackers,
        winner_team_id="t-def",
        plant_t=None,
        kills=(),
        operator_hits=(),
        abilities=(),
        tracks=(Track("d1", ((0.0, x, 0.0),)),),
    )


def _fixture_data(tmp_path: Path) -> Settings:
    settings = Settings(tmp_path / "invented-data", tmp_path / "cache")
    save_calibration(CALIBRATION, settings.minimaps_dir / "testmap.json")
    save_rounds(
        settings.cache_dir / "rounds" / "testmap" / "series-1.json",
        [_round(1, 4000.0), _round(2, 6000.0)],
    )
    return settings


def _file_map(path: Path) -> dict[str, bytes]:
    return {
        file.relative_to(path).as_posix(): file.read_bytes()
        for file in sorted(path.rglob("*"))
        if file.is_file()
    }


def test_full_export_normalizes_rows_and_writes_only_referenced_replays(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    output = export_full(settings, ["testmap"], ["t-def"])
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["mode"] == "full"
    assert manifest["schema_version"] == 1
    assert manifest["combinations"] == ["roster=all", "roster=current"]
    assert "roster_reference_date" not in manifest["maps"]["testmap"]

    [team] = json.loads((output / "teams.json").read_text(encoding="utf-8"))
    profile_file = output / team["path"]
    payload = json.loads(profile_file.read_text(encoding="utf-8"))
    # No corpus meta in the invented data: the roster falls back to the latest cached round.
    assert team["current_roster_date"] == payload["current_roster_date"] == "2026-01-02"
    assert len(payload["rows"]) == 2
    assert payload["rows"][0]["number"] == 1
    combination = payload["combinations"]["roster=all"]
    pattern = combination["headline"]["pattern"]
    assert pattern == "opening.0-20s.zone.a-main"
    evidence = combination["evidence"][pattern]
    assert len(evidence["rounds"]) == 2
    assert len(set(evidence["rounds"])) == 2
    assert len(evidence["matched"]) == 1
    replay_refs = combination["replays"][pattern]
    assert len(replay_refs["matches"]) == 1
    assert len(replay_refs["exceptions"]) == 1
    replay = json.loads((output / replay_refs["matches"][0]).read_text(encoding="utf-8"))
    assert all(
        set(sample) == {"t", "u", "v"} and 0 <= sample["u"] <= 1 and 0 <= sample["v"] <= 1
        for track in replay["tracks"]
        for sample in track["samples"]
    )


def test_demo_export_fails_closed_and_full_export_stays_in_cache(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    with pytest.raises(DemoExportNotConfigured):
        export_demo()
    assert main(["export", "--demo"]) == 2
    with pytest.raises(ValueError, match="inside the ignored cache"):
        export_full(settings, ["testmap"], ["t-def"], tmp_path / "public")


def test_export_cli_demo_never_writes_the_full_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _fixture_data(tmp_path)
    monkeypatch.setenv("STL_DATA_DIR", str(settings.data_dir))
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(settings.cache_dir))
    demo_calls: list[None] = []

    def fake_full(*_args: object, **_kwargs: object) -> Path:
        raise AssertionError("--demo must not run the full export")

    monkeypatch.setattr(cli, "export_demo", lambda: demo_calls.append(None))
    monkeypatch.setattr(cli, "export_full", fake_full)
    assert main(["export", "--demo", "--map", "testmap"]) == 0
    assert demo_calls == [None]
    assert not (settings.cache_dir / "export").exists()


def test_export_cli_writes_full_static_data(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _fixture_data(tmp_path)
    monkeypatch.setenv("STL_DATA_DIR", str(settings.data_dir))
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(settings.cache_dir))
    assert main(["export", "--full", "--map", "testmap", "--team", "t-def"]) == 0
    assert (settings.cache_dir / "export" / "full" / "manifest.json").is_file()


def test_invented_export_fixture_is_reproducible(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    generated = export_full(settings, ["testmap"], ["t-def"])
    fixture = Path(__file__).parents[2] / "web" / "fixtures" / "export"
    if os.environ.get("OPHUNTER_UPDATE_FIXTURE") == "1":
        fixture.mkdir(parents=True, exist_ok=True)
        shutil.copytree(generated, fixture, dirs_exist_ok=True)
    assert _file_map(generated) == _file_map(fixture)

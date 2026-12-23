import json
import os
import shutil
from argparse import Namespace
from dataclasses import replace
from datetime import UTC, date, datetime
from pathlib import Path

import pytest

from ophunter import cli
from ophunter.cli import main
from ophunter.config import Settings
from ophunter.export import (
    COMBINATIONS,
    DemoExportNotConfigured,
    _subtract_months,
    export_demo,
    export_full,
    validation_path,
)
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


def _round(
    number: int,
    x: float,
    *,
    game_id: str = "game-1",
    day: str | None = None,
    patch: str = "1.0",
    agent: str = "jett",
    operator_carrier: bool = True,
) -> Round:
    defenders = tuple(
        PlayerRound(
            f"d{i}", f"D{i}", "t-def", agent, 9000, 5000, False, operator_carrier and i == 1, False
        )
        for i in range(1, 6)
    )
    attackers = tuple(
        PlayerRound(f"a{i}", f"A{i}", "t-att", "sage", 9000, 5000, False, False, False)
        for i in range(1, 6)
    )
    return Round(
        series_id="series-1",
        game_id=game_id,
        map_name="testmap",
        patch=patch,
        number=number,
        action_started_at=(
            datetime.fromisoformat(day).replace(tzinfo=UTC).timestamp()
            if day
            else datetime(2026, 1, number, tzinfo=UTC).timestamp()
        ),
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


def test_full_export_normalizes_rows_and_writes_every_defense_replay(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    output = export_full(settings, ["testmap"], ["t-def"])
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["mode"] == "full"
    assert "demo_replays" not in manifest
    assert manifest["schema_version"] == 2
    assert manifest["combinations"] == list(COMBINATIONS)
    assert len(manifest["combinations"]) == 12
    assert manifest["filters"] == {
        "roster": ["all", "current"],
        "period": ["all", "6m", "3m"],
        "patch": ["all", "latest"],
    }
    assert "roster_reference_date" not in manifest["maps"]["testmap"]
    assert manifest["reliability_path"] is None
    assert not (output / "reliability.json").exists()
    assert (
        json.loads((output / "maps" / "testmap.json").read_text(encoding="utf-8"))[
            "operator_agents"
        ]
        == []
    )

    [team] = json.loads((output / "teams.json").read_text(encoding="utf-8"))
    profile_file = output / team["path"]
    payload = json.loads(profile_file.read_text(encoding="utf-8"))
    # No corpus meta in the invented data: the roster falls back to the latest cached round.
    assert team["current_roster_date"] == payload["current_roster_date"] == "2026-01-02"
    header = payload["combinations"]["roster=all&period=all&patch=all"]["profile"]["header"]
    assert team["operator_rounds"] == header["operator_rounds"]["count"]
    assert team["last_date"] == header["last_date"] == "2026-01-02"
    assert len(payload["rows"]) == 2
    assert payload["rows"][0]["number"] == 1
    combination = payload["combinations"]["roster=all&period=all&patch=all"]
    pattern = combination["headline"]["pattern"]
    assert pattern == "opening.0-20s.zone.a-main"
    evidence = combination["evidence"][pattern]
    assert len(evidence["rounds"]) == 2
    assert len(set(evidence["rounds"])) == 2
    assert len(evidence["matched"]) == 1
    replay_refs = combination["replays"][pattern]
    assert len(replay_refs["matches"]) == 1
    assert len(replay_refs["exceptions"]) == 1
    assert len(combination["round_replays"]) == 2
    assert set(combination["round_replays"]) == {"game-1:1", "game-1:2"}
    assert len(combination["positions"]) == 6
    assert all(
        0 <= position[axis] <= 1 for position in combination["positions"] for axis in ("u", "v")
    )
    assert payload["filter_values"] == {
        "period": {
            "6m": {"since": "2025-07-02", "until": "2026-01-02"},
            "3m": {"since": "2025-10-02", "until": "2026-01-02"},
        },
        "patch": {"latest": "1"},
    }
    replay = json.loads((output / replay_refs["matches"][0]).read_text(encoding="utf-8"))
    assert all(
        set(sample) == {"t", "u", "v"} and 0 <= sample["u"] <= 1 and 0 <= sample["v"] <= 1
        for track in replay["tracks"]
        for sample in track["samples"]
    )


def test_export_precomputes_period_and_patch_combinations_and_omits_empty_ones(
    tmp_path: Path,
) -> None:
    settings = _fixture_data(tmp_path)
    save_rounds(
        settings.cache_dir / "rounds" / "testmap" / "series-1.json",
        [
            _round(1, 4000.0, game_id="old", day="2025-01-02", patch="12.03"),
            _round(1, 6000.0, game_id="mid", day="2026-05-01", patch="11.02"),
            _round(1, 20000.0, game_id="latest", day="2026-06-20", patch="11.08"),
        ],
    )
    output = export_full(settings, ["testmap"], ["t-def"])
    [team] = json.loads((output / "teams.json").read_text(encoding="utf-8"))
    payload = json.loads((output / team["path"]).read_text(encoding="utf-8"))
    combinations = payload["combinations"]
    all_key = "roster=all&period=all&patch=all"
    recent_key = "roster=all&period=3m&patch=all"
    patch_key = "roster=all&period=all&patch=latest"
    empty_key = "roster=all&period=3m&patch=latest"
    assert len(combinations) == 8
    recent_indices = combinations[recent_key]["evidence"]["header.operator_rounds"]["rounds"]
    recent_games = [payload["rows"][index]["game_id"] for index in recent_indices]
    assert recent_games == ["mid", "latest"]
    patch_indices = combinations[patch_key]["evidence"]["header.operator_rounds"]["rounds"]
    patch_games = [payload["rows"][index]["game_id"] for index in patch_indices]
    assert patch_games == ["old"]
    assert empty_key not in combinations
    assert "roster=all&period=6m&patch=latest" not in combinations
    assert all_key in combinations
    assert payload["filter_values"] == {
        "period": {
            "6m": {"since": "2025-12-20", "until": "2026-06-20"},
            "3m": {"since": "2026-03-20", "until": "2026-06-20"},
        },
        "patch": {"latest": "12"},
    }
    assert set(combinations[all_key]["round_replays"]) == {"old:1", "mid:1", "latest:1"}
    latest_points = [item for item in combinations[all_key]["positions"] if item["row"] == 2]
    assert latest_points and all(item["u"] is None and item["v"] is None for item in latest_points)


def test_period_windows_subtract_calendar_months_and_clamp_month_ends() -> None:
    assert _subtract_months(date(2024, 8, 31), 6) == date(2024, 2, 29)
    assert _subtract_months(date(2026, 6, 20), 3) == date(2026, 3, 20)


def test_demo_export_fails_closed_and_full_export_stays_in_cache(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    with pytest.raises(DemoExportNotConfigured):
        export_demo(settings, None)
    with pytest.raises(DemoExportNotConfigured):
        export_demo(settings, tmp_path / "missing.json")
    assert main(["export", "--demo"]) == 2
    assert not (settings.cache_dir / "export").exists()
    with pytest.raises(ValueError, match="inside the ignored cache"):
        export_full(settings, ["testmap"], ["t-def"], tmp_path / "public")


def test_export_includes_only_total_reliability_rows_without_local_paths(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    validation_path(settings).parent.mkdir(parents=True)
    validation_path(settings).write_text(
        json.dumps(
            {
                "schema_version": 2,
                "maps": ["testmap"],
                "output": "/private/cache/validation.json",
                "workers": 4,
                "constants": {"minimum_training_rounds": 8, "bootstrap_seed": 20261222},
                "results": [
                    {
                        "metric": "carrier",
                        "kind": "choice",
                        "variant": "base",
                        "map": "total",
                        "distinct_teams": 20,
                        "team_map_cases": 35,
                        "rounds_evaluated": 80,
                        "team_value": 0.6,
                        "reference_value": 0.2,
                        "difference": 0.4,
                        "ci95": [0.2, 0.5],
                        "verdict": "repeats",
                        "agent_reference_value": 0.8,
                        "agent_difference": -0.2,
                        "agent_ci95": [-0.3, -0.1],
                        "source_path": "/private/input.json",
                    },
                    {
                        "metric": "carrier",
                        "kind": "choice",
                        "variant": "base",
                        "map": "testmap",
                        "distinct_teams": 2,
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    output = export_full(settings, ["testmap"], ["t-def"])
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    reliability = json.loads((output / manifest["reliability_path"]).read_text(encoding="utf-8"))

    assert manifest["reliability_path"] == "reliability.json"
    assert reliability["constants"] == {"minimum_training_rounds": 8, "bootstrap_seed": 20261222}
    assert len(reliability["results"]) == 1
    assert reliability["results"][0] == {
        "metric": "carrier",
        "kind": "choice",
        "variant": "base",
        "distinct_teams": 20,
        "team_map_cases": 35,
        "rounds_evaluated": 80,
        "team_value": 0.6,
        "reference_value": 0.2,
        "difference": 0.4,
        "ci95": [0.2, 0.5],
        "verdict": "repeats",
        "agent_reference_value": 0.8,
        "agent_difference": -0.2,
        "agent_ci95": [-0.3, -0.1],
    }
    assert "/private" not in json.dumps(reliability)


def test_operator_agents_use_minimum_appearances_and_sort_by_rate(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    rounds = [
        *(_round(number, 4000, day="2026-01-02", agent="jett") for number in range(1, 41)),
        *(
            _round(number, 4000, day="2026-01-02", agent="raze", operator_carrier=number == 41)
            for number in range(41, 61)
        ),
        *(_round(number, 4000, day="2026-01-02", agent="sage") for number in range(61, 80)),
    ]
    save_rounds(settings.cache_dir / "rounds" / "testmap" / "series-1.json", rounds)

    output = export_full(settings, ["testmap"], ["t-def"])
    map_document = json.loads((output / "maps" / "testmap.json").read_text(encoding="utf-8"))

    assert map_document["operator_agents"] == [
        {"agent": "jett", "operator_rounds": 40, "defense_rounds": 200, "rate": 0.2},
        {"agent": "raze", "operator_rounds": 1, "defense_rounds": 100, "rate": 0.01},
    ]


def test_export_cli_warns_when_validation_is_missing(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    settings = _fixture_data(tmp_path)

    assert (
        cli.export(
            settings,
            Namespace(demo=False, map=["testmap"], team=["t-def"], out=None, allowlist=None),
        )
        == 0
    )

    assert "Warning: validation.json not found" in capsys.readouterr().out


def test_export_cli_demo_never_writes_the_full_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _fixture_data(tmp_path)
    monkeypatch.setenv("STL_DATA_DIR", str(settings.data_dir))
    monkeypatch.setenv("OPHUNTER_CACHE_DIR", str(settings.cache_dir))
    demo_calls: list[Path | None] = []

    def fake_demo(_settings: Settings, allowlist: Path | None) -> Path:
        demo_calls.append(allowlist)
        return tmp_path / "demo-output"

    def fake_full(*_args: object, **_kwargs: object) -> Path:
        raise AssertionError("--demo must not run the full export")

    monkeypatch.setattr(cli, "export_demo", fake_demo)
    monkeypatch.setattr(cli, "export_full", fake_full)
    assert main(["export", "--demo", "--allowlist", "list.json"]) == 0
    assert demo_calls == [Path("list.json")]
    for option in ("--map", "--team", "--out"):
        assert main(["export", "--demo", "--allowlist", "list.json", option, "x"]) == 2
    assert main(["export", "--full", "--map", "testmap", "--allowlist", "list.json"]) == 2
    assert demo_calls == [Path("list.json")]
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


def _allowlist(tmp_path: Path, teams: object, replays: object) -> Path:
    path = tmp_path / "allowlist.json"
    path.write_text(json.dumps({"teams": teams, "replays": replays}), encoding="utf-8")
    return path


APPROVED_TEAM = [{"team_id": "t-def", "maps": ["testmap"]}]
APPROVED_REPLAY = [{"map": "testmap", "game_id": "game-1", "round": 2}]


def test_demo_export_writes_only_the_allowlisted_teams_maps_and_replays(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    save_calibration(
        MapCalibration("othermap", 0.0001, 0.0001, 0.5, 0.1, CALIBRATION.callouts),
        settings.minimaps_dir / "othermap.json",
    )
    attackers_defend = replace(
        _round(3, 4000.0),
        teams=(
            TeamRound("t-att", "Invented Attackers", "defender"),
            TeamRound("t-def", "Invented Defenders", "attacker"),
        ),
    )
    save_rounds(
        settings.cache_dir / "rounds" / "testmap" / "series-1.json",
        [_round(1, 4000.0), _round(2, 6000.0), attackers_defend],
    )
    save_rounds(settings.cache_dir / "rounds" / "othermap" / "series-1.json", [_round(1, 4000.0)])

    output = export_demo(settings, _allowlist(tmp_path, APPROVED_TEAM, APPROVED_REPLAY))

    assert output == settings.cache_dir / "export" / "demo"
    assert set(_file_map(output)) == {
        "manifest.json",
        "maps/testmap.json",
        "replays/testmap/game-1-2.json",
        "teams.json",
        "teams/t-def/testmap.json",
    }
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["mode"] == "demo"
    assert manifest["demo_replays"] == {"testmap": 1}
    assert list(manifest["maps"]) == ["testmap"]
    [team] = json.loads((output / "teams.json").read_text(encoding="utf-8"))
    assert team["team_id"] == "t-def"
    payload = json.loads((output / team["path"]).read_text(encoding="utf-8"))
    for combination in payload["combinations"].values():
        listed = set(combination["round_replays"].values())
        for references in combination["replays"].values():
            listed.update(references["matches"], references["exceptions"])
        assert listed <= {"replays/testmap/game-1-2.json"}


def test_demo_export_replaces_the_previous_one_only_when_it_succeeds(tmp_path: Path) -> None:
    settings = _fixture_data(tmp_path)
    output = export_demo(settings, _allowlist(tmp_path, APPROVED_TEAM, APPROVED_REPLAY))
    before = _file_map(output)

    unknown = [{"map": "testmap", "game_id": "game-1", "round": 9}]
    with pytest.raises(ValueError, match="game-1:9"):
        export_demo(settings, _allowlist(tmp_path, APPROVED_TEAM, unknown))
    assert _file_map(output) == before
    assert not output.with_name("demo.partial").exists()

    export_demo(settings, _allowlist(tmp_path, APPROVED_TEAM, []))
    assert set(before) - set(_file_map(output)) == {"replays/testmap/game-1-2.json"}


@pytest.mark.parametrize(
    ("teams", "replays"),
    [
        ([], []),
        ("t-def", []),
        ([{"team_id": "t-def"}], []),
        ([{"team_id": "t-def", "maps": []}], []),
        ([{"team_id": "t-def", "maps": ["testmap"], "all": True}], []),
        ([{"team_id": "Invented Defenders", "maps": ["testmap"]}], []),
        (APPROVED_TEAM, [{"map": "testmap", "game_id": "game-1", "round": "2"}]),
        (APPROVED_TEAM, [{"map": "othermap", "game_id": "game-1", "round": 2}]),
    ],
)
def test_demo_export_rejects_doubtful_allowlists(
    tmp_path: Path, teams: object, replays: object
) -> None:
    settings = _fixture_data(tmp_path)
    with pytest.raises((DemoExportNotConfigured, ValueError)):
        export_demo(settings, _allowlist(tmp_path, teams, replays))
    assert not (settings.cache_dir / "export" / "demo").exists()

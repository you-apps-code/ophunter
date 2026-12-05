"""Deterministic, static JSON exports for the web application."""

import json
import shutil
from collections.abc import Mapping, Sequence
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

from ophunter.config import Settings
from ophunter.grid_feed import LatestRoster, read_latest_rosters
from ophunter.profile import Evidence, Profile, profile_to_dict, round_key
from ophunter.queries import MapData, NoDefenseRounds, find_team, load_map, profile_for_team
from ophunter.replay import build_replay, replay_to_dict
from ophunter.rounds import Round

SCHEMA_VERSION = 1
COMBINATIONS = ("roster=all", "roster=current")
HEADLINE_REPLAY_LIMIT = 3


class DemoExportNotConfigured(RuntimeError):
    """The public demo must not export data until its approved allowlist exists."""


def _component(value: str) -> str:
    return quote(value, safe="")


def _write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    contents = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    path.write_text(contents + "\n", encoding="utf-8")


def _profile_headline(profile: Profile) -> dict[str, Any]:
    operator_rounds = profile.header.operator_rounds
    if operator_rounds.count == 0:
        return {
            "text": "No Operator rounds in this sample",
            "pattern": None,
            "count": 0,
            "total": operator_rounds.total,
            "matches": operator_rounds.matches,
            "level": operator_rounds.level.value,
        }
    top = profile.opening[0].zones[0] if profile.opening and profile.opening[0].zones else None
    if top is None:
        return {
            "text": "No opening position pattern in this sample",
            "pattern": None,
            "count": operator_rounds.count,
            "total": operator_rounds.total,
            "matches": operator_rounds.matches,
            "level": operator_rounds.level.value,
        }
    return {
        "text": f"Operator opens from {top.name} most often",
        "pattern": top.share.pattern,
        "zone": top.name,
        "count": top.share.count,
        "total": top.share.total,
        "matches": top.share.matches,
        "level": top.share.level.value,
    }


def _unit_point(point: Sequence[float] | None) -> list[float] | None:
    if point is None or len(point) != 2 or any(not 0.0 <= value <= 1.0 for value in point):
        return None
    return [round(point[0], 5), round(point[1], 5)]


def _replay_json(round_data: Round, map_data: MapData) -> dict[str, Any]:
    """Keep only normalized positions in exported replay JSON."""
    replay = replay_to_dict(build_replay(round_data, map_data.geometry))
    for track in replay["tracks"]:
        track["samples"] = [
            {"t": sample["t"], "u": sample["u"], "v": sample["v"]}
            for sample in track["samples"]
            if _unit_point((sample["u"], sample["v"])) is not None
        ]
    for event in replay["events"]:
        event["at"] = _unit_point(event["at"])
        event["from_at"] = _unit_point(event["from_at"])
    return replay


def _map_document(map_data: MapData, settings: Settings, output: Path) -> dict[str, Any]:
    map_component = _component(map_data.map_name)
    image = settings.minimaps_dir / f"{map_data.map_name}.png"
    image_path: str | None = None
    if image.is_file():
        image_path = f"maps/{map_component}.png"
        destination = output / image_path
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(image, destination)
    callouts = []
    for callout in map_data.geometry.calibration.callouts:
        u, v = map_data.geometry.calibration.to_unit(callout.x, callout.y)
        point = _unit_point((u, v))
        if point is None:
            continue
        zone = map_data.geometry.zone(callout.x, callout.y)
        callouts.append(
            {
                "name": callout.name,
                "u": point[0],
                "v": point[1],
                "outside_site": map_data.geometry.is_outside_site(zone),
            }
        )
    return {"map_name": map_data.map_name, "callouts": callouts, "minimap": image_path}


def _evidence_document(
    profile: Profile, row_indexes: dict[tuple[str, int], int]
) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for pattern, evidence in profile.evidence.items():
        result[pattern] = {
            "label": evidence.label,
            "share": asdict(evidence.share),
            "rounds": [row_indexes[key] for key in evidence.rounds],
            "matched": [row_indexes[key] for key in evidence.rounds if key in evidence.matched],
        }
    return result


def _headline_replays(
    profile: Profile,
    round_paths: dict[tuple[str, int], str],
) -> tuple[dict[str, Any], dict[str, dict[str, list[str]]]]:
    headline = _profile_headline(profile)
    pattern = headline["pattern"]
    if pattern is None:
        return headline, {}
    evidence: Evidence | None = profile.evidence.get(pattern)
    if evidence is None:
        return headline, {}
    ordered = list(reversed(evidence.rounds))
    matching = [key for key in ordered if key in evidence.matched][:HEADLINE_REPLAY_LIMIT]
    exceptions = [key for key in ordered if key not in evidence.matched][:HEADLINE_REPLAY_LIMIT]
    return headline, {
        pattern: {
            "matches": [round_paths[key] for key in matching if key in round_paths],
            "exceptions": [round_paths[key] for key in exceptions if key in round_paths],
        }
    }


def _profile_file(
    settings: Settings,
    map_data: MapData,
    team_id: str,
    output: Path,
    rosters: Mapping[str, LatestRoster],
) -> dict[str, Any] | None:
    profiles: dict[str, Profile] = {}
    for combination in COMBINATIONS:
        roster = combination.split("=", 1)[1]
        try:
            profiles[combination] = profile_for_team(
                settings, map_data, team_id, roster=roster, rosters=rosters
            )
        except NoDefenseRounds:
            continue
    if not profiles:
        return None
    current_roster_date = next(
        (
            profile.header.filters.roster.as_of
            for profile in profiles.values()
            if profile.header.filters.roster is not None
        ),
        None,
    )

    row_by_key = dict(profiles[COMBINATIONS[0]].rows)
    for profile in profiles.values():
        for key, row in profile.rows.items():
            row_by_key.setdefault(key, row)
    sorted_keys = sorted(
        row_by_key,
        key=lambda key: (
            row_by_key[key].date,
            row_by_key[key].series_id,
            key[0],
            key[1],
        ),
    )
    row_indexes = {key: index for index, key in enumerate(sorted_keys)}
    rows = [asdict(row_by_key[key]) for key in sorted_keys]
    rounds_by_key = {round_key(r): r for r in map_data.rounds}
    round_paths = {
        key: f"replays/{_component(map_data.map_name)}/{_component(key[0])}-{key[1]}.json"
        for key in sorted_keys
        if key in rounds_by_key
    }
    combinations: dict[str, Any] = {}
    required_replays: set[tuple[str, int]] = set()
    replay_keys = {path: key for key, path in round_paths.items()}
    team_name = ""
    for combination, profile in profiles.items():
        team_name = profile.header.team_name
        headline, replay_refs = _headline_replays(profile, round_paths)
        for refs in replay_refs.values():
            for path in (*refs["matches"], *refs["exceptions"]):
                required_replays.add(replay_keys[path])
        combinations[combination] = {
            "headline": headline,
            "profile": profile_to_dict(profile),
            "evidence": _evidence_document(profile, row_indexes),
            "replays": replay_refs,
        }

    team_file = f"teams/{_component(team_id)}/{_component(map_data.map_name)}.json"
    _write_json(
        output / team_file,
        {
            "team_id": team_id,
            "map_name": map_data.map_name,
            "current_roster_date": current_roster_date,
            "rows": rows,
            "combinations": combinations,
        },
    )
    for key in sorted(required_replays):
        replay_path = round_paths[key]
        _write_json(output / replay_path, _replay_json(rounds_by_key[key], map_data))

    representative = profiles[COMBINATIONS[0]]
    team_summary = {
        "team_id": team_id,
        "team_name": team_name,
        "map_name": map_data.map_name,
        "path": team_file,
        "defense_rounds": representative.header.defense_rounds,
        "matches": representative.header.matches,
        "sample_level": representative.header.level.value,
        "current_roster_date": current_roster_date,
    }
    return team_summary


def export_full(
    settings: Settings,
    map_names: Sequence[str],
    team_queries: Sequence[str] = (),
    output_dir: Path | None = None,
) -> Path:
    """Export local full data below the ignored cache directory, never into the web bundle."""
    if not map_names:
        raise ValueError("choose at least one map with --map")
    output = output_dir or settings.cache_dir / "export" / "full"
    cache_root = settings.cache_dir.resolve()
    if not output.resolve().is_relative_to(cache_root):
        raise ValueError(f"full export must stay inside the ignored cache directory: {cache_root}")
    output.mkdir(parents=True, exist_ok=True)

    rosters = read_latest_rosters(settings.data_dir)
    team_summaries: list[dict[str, Any]] = []
    map_manifest: dict[str, Any] = {}
    for map_name in sorted(set(map_names)):
        map_data = load_map(settings, map_name)
        map_file = f"maps/{_component(map_name)}.json"
        _write_json(output / map_file, _map_document(map_data, settings, output))
        last_date = (
            datetime.fromtimestamp(max(r.action_started_at for r in map_data.rounds), UTC)
            .date()
            .isoformat()
        )
        map_manifest[map_name] = {"path": map_file, "last_date": last_date}
        selected = (
            [find_team(map_data, query) for query in team_queries]
            if team_queries
            else sorted(map_data.names)
        )
        for team_id in sorted(set(selected)):
            summary = _profile_file(settings, map_data, team_id, output, rosters)
            if summary is not None:
                team_summaries.append(summary)

    _write_json(output / "teams.json", team_summaries)
    _write_json(
        output / "manifest.json",
        {
            "schema_version": SCHEMA_VERSION,
            "mode": "full",
            "maps": map_manifest,
            "combinations": list(COMBINATIONS),
            "teams_path": "teams.json",
        },
    )
    return output


def export_demo(*_args: Any, **_kwargs: Any) -> None:
    """Fail closed until TASK-003's public allowlist has been approved and configured."""
    raise DemoExportNotConfigured(
        "demo export is disabled: configure the approved teams, maps and rounds allowlist first"
    )

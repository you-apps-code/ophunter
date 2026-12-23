"""Deterministic, static JSON exports for the web application."""

import calendar
import json
import re
import shutil
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

from ophunter.config import Settings
from ophunter.grid_feed import LatestRoster, read_latest_rosters
from ophunter.profile import Evidence, Profile, profile_to_dict, round_key
from ophunter.queries import MapData, NoDefenseRounds, find_team, load_map, profile_for_team
from ophunter.replay import build_replay, replay_to_dict
from ophunter.rounds import Round
from ophunter.validation import (
    ReferenceSummary,
    agent_counts,
    agent_rates,
)

SCHEMA_VERSION = 2
ROSTERS = ("all", "current")
PERIODS = ("all", "6m", "3m")
PATCHES = ("all", "latest")
COMBINATIONS = tuple(
    f"roster={roster}&period={period}&patch={patch}"
    for roster in ROSTERS
    for period in PERIODS
    for patch in PATCHES
)
HEADLINE_REPLAY_LIMIT = 3
MIN_AGENT_APPEARANCES = 100


DEMO_ALLOWLIST_FORMAT = (
    '{"teams": [{"team_id": "...", "maps": ["..."]}], '
    '"replays": [{"map": "...", "game_id": "...", "round": 1}]}'
)


class DemoExportNotConfigured(RuntimeError):
    """The public demo must not export anything without its approved allowlist."""


@dataclass(frozen=True, slots=True)
class DemoAllowlist:
    """Everything the public demo may contain. Nothing outside it is ever written."""

    teams: Mapping[str, frozenset[str]]
    """Map name to the team IDs whose profile on that map is published."""
    replays: Mapping[str, frozenset[tuple[str, int]]]
    """Map name to the (game ID, round number) pairs whose replay is published."""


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


def _subtract_months(day: date, months: int) -> date:
    month_index = day.year * 12 + day.month - 1 - months
    year, month = divmod(month_index, 12)
    month += 1
    last_day = calendar.monthrange(year, month)[1]
    return day.replace(year=year, month=month, day=min(day.day, last_day))


def _latest_major_patch(patches: Sequence[str]) -> str | None:
    majors = [
        int(match.group(1)) for patch in patches if (match := re.match(r"^(\d+)(?:\.|$)", patch))
    ]
    return str(max(majors)) if majors else None


def _filter_values(last_date: str, latest_patch: str | None) -> dict[str, Any]:
    last_day = date.fromisoformat(last_date)
    return {
        "period": {
            period: {
                "since": _subtract_months(last_day, months).isoformat(),
                "until": last_day.isoformat(),
            }
            for period, months in (("6m", 6), ("3m", 3))
        },
        "patch": {"latest": latest_patch},
    }


def validation_path(settings: Settings) -> Path:
    return settings.cache_dir / "validation" / "validation.json"


def _reliability_document(payload: Mapping[str, Any]) -> dict[str, Any]:
    fields = (
        "metric",
        "kind",
        "variant",
        "distinct_teams",
        "team_map_cases",
        "rounds_evaluated",
        "team_value",
        "reference_value",
        "difference",
        "ci95",
        "verdict",
    )
    rows = []
    for row in payload.get("results", []):
        if not isinstance(row, dict) or row.get("map") != "total":
            continue
        result = {field: row.get(field) for field in fields}
        if row.get("metric") == "carrier":
            result.update(
                {
                    "agent_reference_value": row.get("agent_reference_value"),
                    "agent_difference": row.get("agent_difference"),
                    "agent_ci95": row.get("agent_ci95"),
                }
            )
        rows.append(result)
    constant_names = (
        "minimum_matches",
        "minimum_training_rounds",
        "minimum_evaluation_rounds",
        "minimum_reference_rounds",
        "smoothing_strength",
        "bootstrap_repetitions",
        "bootstrap_seed",
    )
    constants = {
        name: payload["constants"][name]
        for name in constant_names
        if name in payload.get("constants", {})
    }
    return {
        "schema_version": 2,
        "maps": payload.get("maps", []),
        "constants": constants,
        "results": rows,
    }


def _combination_positions(
    profile: Profile,
    row_indexes: Mapping[tuple[str, int], int],
    map_data: MapData,
) -> list[dict[str, Any]]:
    result = []
    for key, presences in profile.positions.items():
        row = row_indexes.get(key)
        if row is None:
            continue
        for item in presences:
            u, v = map_data.geometry.calibration.to_unit(item.x, item.y)
            point = _unit_point((u, v))
            result.append(
                {
                    "row": row,
                    "phase": item.phase,
                    "zone": item.zone,
                    "u": point[0] if point else None,
                    "v": point[1] if point else None,
                }
            )
    return result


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


def _operator_agents(map_data: MapData) -> list[dict[str, Any]]:
    defense_by_team: dict[str, list[Round]] = defaultdict(list)
    for round_data in map_data.rounds:
        defender = round_data.team("defender")
        if defender is not None:
            defense_by_team[defender.team_id].append(round_data)
    counts: Counter[str] = Counter()
    appearances: Counter[str] = Counter()
    for team_id, rounds in defense_by_team.items():
        team_carries, team_appearances = agent_counts(rounds, team_id)
        counts.update(team_carries)
        appearances.update(team_appearances)
    rates = agent_rates(
        ReferenceSummary(
            {},
            {},
            Counter(),
            sum(len(rounds) for rounds in defense_by_team.values()),
            counts,
            appearances,
        )
    )
    agents = [
        {
            "agent": agent,
            "operator_rounds": counts[agent],
            "defense_rounds": appearances[agent],
            "rate": rate,
        }
        for agent, rate in rates.items()
        if appearances[agent] >= MIN_AGENT_APPEARANCES and counts[agent] > 0
    ]
    return sorted(
        agents, key=lambda item: (-item["rate"], -item["defense_rounds"], item["agent"].casefold())
    )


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
    return {
        "map_name": map_data.map_name,
        "callouts": callouts,
        "minimap": image_path,
        "operator_agents": _operator_agents(map_data),
    }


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
    allowed_replays: frozenset[tuple[str, int]] | None = None,
) -> dict[str, Any] | None:
    """Write one team and map. ``allowed_replays`` limits the replays; ``None`` means all."""
    profiles: dict[str, Profile] = {}
    try:
        base_profile = profile_for_team(settings, map_data, team_id, roster="all", rosters=rosters)
    except NoDefenseRounds:
        return None

    last_date = base_profile.header.last_date
    if last_date is None:
        return None
    filter_values = _filter_values(last_date, _latest_major_patch(base_profile.header.patches))
    for combination in COMBINATIONS:
        parts = dict(component.split("=", 1) for component in combination.split("&"))
        if combination == "roster=all&period=all&patch=all":
            profiles[combination] = base_profile
            continue
        roster = parts["roster"]
        period = parts["period"]
        patch = parts["patch"]
        period_dates = filter_values["period"].get(period, {})
        try:
            profiles[combination] = profile_for_team(
                settings,
                map_data,
                team_id,
                since=period_dates.get("since"),
                until=period_dates.get("until"),
                patch=filter_values["patch"].get("latest") if patch == "latest" else None,
                roster=roster,
                rosters=rosters,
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
        if key in rounds_by_key and (allowed_replays is None or key in allowed_replays)
    }
    combinations: dict[str, Any] = {}
    team_name = ""
    for combination, profile in profiles.items():
        team_name = profile.header.team_name
        headline, replay_refs = _headline_replays(profile, round_paths)
        round_replays = {
            f"{key[0]}:{key[1]}": round_paths[key] for key in profile.rows if key in round_paths
        }
        combinations[combination] = {
            "headline": headline,
            "profile": profile_to_dict(profile),
            "evidence": _evidence_document(profile, row_indexes),
            "replays": replay_refs,
            "round_replays": round_replays,
            "positions": _combination_positions(profile, row_indexes, map_data),
        }

    team_file = f"teams/{_component(team_id)}/{_component(map_data.map_name)}.json"
    _write_json(
        output / team_file,
        {
            "team_id": team_id,
            "map_name": map_data.map_name,
            "current_roster_date": current_roster_date,
            "filter_values": filter_values,
            "rows": rows,
            "combinations": combinations,
        },
    )
    for key, replay_path in round_paths.items():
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
        "operator_rounds": representative.header.operator_rounds.count,
        "last_date": representative.header.last_date,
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
    _write_export(settings, output, "full", map_names, team_queries)
    return output


def _write_export(
    settings: Settings,
    output: Path,
    mode: str,
    map_names: Sequence[str],
    team_queries: Sequence[str] = (),
    allowlist: DemoAllowlist | None = None,
) -> None:
    output.mkdir(parents=True, exist_ok=True)
    rosters = read_latest_rosters(settings.data_dir)
    team_summaries: list[dict[str, Any]] = []
    map_manifest: dict[str, Any] = {}
    for map_name in sorted(set(map_names)):
        map_data = load_map(settings, map_name)
        allowed_replays: frozenset[tuple[str, int]] | None = None
        if allowlist is not None:
            allowed_replays = allowlist.replays.get(map_name, frozenset())
            _check_demo_replays(map_data, allowlist.teams[map_name], allowed_replays)
        map_file = f"maps/{_component(map_name)}.json"
        _write_json(output / map_file, _map_document(map_data, settings, output))
        last_date = (
            datetime.fromtimestamp(max(r.action_started_at for r in map_data.rounds), UTC)
            .date()
            .isoformat()
        )
        map_manifest[map_name] = {"path": map_file, "last_date": last_date}
        if allowlist is not None:
            selected = sorted(allowlist.teams[map_name])
        elif team_queries:
            selected = [find_team(map_data, query) for query in team_queries]
        else:
            selected = sorted(map_data.names)
        for team_id in sorted(set(selected)):
            summary = _profile_file(settings, map_data, team_id, output, rosters, allowed_replays)
            if summary is not None:
                team_summaries.append(summary)
            elif allowlist is not None:
                raise ValueError(f"allowlist: team {team_id} has no defense rounds on {map_name}")

    validation_file = validation_path(settings)
    reliability_file = output / "reliability.json"
    reliability_path: str | None = None
    if validation_file.is_file():
        validation_payload = json.loads(validation_file.read_text(encoding="utf-8"))
        _write_json(reliability_file, _reliability_document(validation_payload))
        reliability_path = "reliability.json"
    else:
        reliability_file.unlink(missing_ok=True)

    _write_json(output / "teams.json", team_summaries)
    demo_fields: dict[str, Any] = {}
    if allowlist is not None:
        demo_fields["demo_replays"] = {
            name: len(keys) for name, keys in sorted(allowlist.replays.items())
        }
    _write_json(
        output / "manifest.json",
        {
            **demo_fields,
            "schema_version": SCHEMA_VERSION,
            "mode": mode,
            "maps": map_manifest,
            "combinations": list(COMBINATIONS),
            "filters": {"roster": list(ROSTERS), "period": list(PERIODS), "patch": list(PATCHES)},
            "teams_path": "teams.json",
            "reliability_path": reliability_path,
        },
    )


def _entry(value: Any, keys: set[str], section: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != keys:
        raise ValueError(f"allowlist: each entry of {section} needs exactly {sorted(keys)}")
    return value


def _name(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"allowlist: {field} must be a non-empty string")
    return value


def read_demo_allowlist(path: Path | None) -> DemoAllowlist:
    """Read the approved teams, maps and replay rounds. Any doubt is an error, never a default."""
    if path is None or not path.is_file():
        raise DemoExportNotConfigured(
            "demo export needs the approved allowlist: pass --allowlist FILE with "
            + DEMO_ALLOWLIST_FORMAT
        )
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise ValueError(f"allowlist: {path} is not valid JSON ({error})") from error
    document = _entry(payload, {"teams", "replays"}, "the file")
    if not isinstance(document["teams"], list) or not isinstance(document["replays"], list):
        raise ValueError("allowlist: teams and replays must be lists")
    teams: dict[str, set[str]] = defaultdict(set)
    for item in document["teams"]:
        entry = _entry(item, {"team_id", "maps"}, "teams")
        team_id = _name(entry["team_id"], "team_id")
        if not isinstance(entry["maps"], list) or not entry["maps"]:
            raise ValueError(f"allowlist: team {team_id} needs at least one map")
        for map_name in entry["maps"]:
            teams[_name(map_name, "map")].add(team_id)
    if not teams:
        raise DemoExportNotConfigured("allowlist: no teams are approved, so nothing is exported")
    replays: dict[str, set[tuple[str, int]]] = defaultdict(set)
    for item in document["replays"]:
        entry = _entry(item, {"map", "game_id", "round"}, "replays")
        map_name = _name(entry["map"], "map")
        number = entry["round"]
        if not isinstance(number, int) or isinstance(number, bool) or number < 1:
            raise ValueError("allowlist: round must be a positive whole number")
        if map_name not in teams:
            raise ValueError(f"allowlist: replay on {map_name}, but no team is approved there")
        replays[map_name].add((_name(entry["game_id"], "game_id"), number))
    return DemoAllowlist(
        {name: frozenset(ids) for name, ids in teams.items()},
        {name: frozenset(keys) for name, keys in replays.items()},
    )


def _check_demo_replays(
    map_data: MapData, team_ids: frozenset[str], replays: frozenset[tuple[str, int]]
) -> None:
    """Fail when an approved replay is not a defense round of an approved team."""
    available = set()
    for round_data in map_data.rounds:
        defender = round_data.team("defender")
        if defender is not None and defender.team_id in team_ids:
            available.add(round_key(round_data))
    missing = sorted(replays - available)
    if missing:
        raise ValueError(
            f"allowlist: replays on {map_data.map_name} that are not defense rounds of an "
            "approved team: " + ", ".join(f"{game}:{number}" for game, number in missing)
        )


def export_demo(settings: Settings, allowlist_path: Path | None) -> Path:
    """Export only what the allowlist names, for a public static site.

    The folder is replaced as a whole, so nothing from an earlier list is left behind, and a
    failed export keeps the previous one.
    """
    allowlist = read_demo_allowlist(allowlist_path)
    output = settings.cache_dir / "export" / "demo"
    staging = output.with_name("demo.partial")
    if staging.exists():
        shutil.rmtree(staging)
    try:
        _write_export(settings, staging, "demo", sorted(allowlist.teams), allowlist=allowlist)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    if output.exists():
        shutil.rmtree(output)
    staging.rename(output)
    return output

"""Read-only queries over the local map cache, shared by CLI and exports."""

from collections.abc import Mapping
from dataclasses import dataclass

from ophunter.config import Settings
from ophunter.grid_feed import LatestRoster, read_latest_roster, read_team_names
from ophunter.maps import load_calibration
from ophunter.profile import (
    CurrentRoster,
    Filters,
    Profile,
    build_profile,
    resolve_team,
    roster_from_rounds,
    team_names,
)
from ophunter.rounds import Round
from ophunter.store import iter_cached_rounds
from ophunter.zones import MapGeometry


class NoCachedRounds(LookupError):
    def __init__(self, map_name: str) -> None:
        super().__init__(map_name)
        self.map_name = map_name


class NoDefenseRounds(LookupError):
    def __init__(self, team_id: str, map_name: str, filtered: bool) -> None:
        super().__init__(team_id, map_name, filtered)
        self.team_id = team_id
        self.map_name = map_name
        self.filtered = filtered


@dataclass(frozen=True, slots=True)
class MapData:
    map_name: str
    rounds: tuple[Round, ...]
    names: dict[str, set[str]]
    geometry: MapGeometry


def load_map(settings: Settings, map_name: str) -> MapData:
    """Load a map's cached rounds, known team names and calibration once."""
    rounds = tuple(iter_cached_rounds(settings.cache_dir, map_name))
    if not rounds:
        raise NoCachedRounds(map_name)
    names = team_names(rounds)
    known_names = read_team_names(settings.data_dir)
    for team_id in names:
        names[team_id].update(known_names.get(team_id, set()))
    geometry = MapGeometry(load_calibration(settings.minimaps_dir / f"{map_name}.json"))
    return MapData(map_name, rounds, names, geometry)


def find_team(map_data: MapData, query: str) -> str:
    return resolve_team(query, map_data.names)


def current_roster(
    settings: Settings,
    map_data: MapData,
    team_id: str,
    rosters: Mapping[str, LatestRoster] | None = None,
) -> CurrentRoster | None:
    """The latest corpus roster, falling back to this map's latest cached round.

    ``rosters`` (from ``read_latest_rosters``) avoids rereading the corpus CSVs per team.
    """
    if rosters is None:
        latest = read_latest_roster(settings.data_dir, team_id)
    else:
        latest = rosters.get(team_id)
    if latest is None:
        return roster_from_rounds(map_data.rounds, team_id)
    return CurrentRoster(
        tuple(latest.players),
        tuple(latest.players.values()),
        latest.started_at[:10],
    )


def profile_for_team(
    settings: Settings,
    map_data: MapData,
    team_id: str,
    *,
    since: str | None = None,
    until: str | None = None,
    patch: str | None = None,
    roster: str = "all",
    rosters: Mapping[str, LatestRoster] | None = None,
) -> Profile:
    """Build a team's profile from already-loaded map data, without terminal output."""
    current = current_roster(settings, map_data, team_id, rosters) if roster == "current" else None
    filters = Filters(since, until, patch, current)
    result = build_profile(map_data.rounds, team_id, map_data.geometry, filters)
    if result is None:
        raise NoDefenseRounds(team_id, map_data.map_name, filters.active)
    return result


def load_profile(
    settings: Settings,
    map_name: str,
    team: str,
    *,
    since: str | None = None,
    until: str | None = None,
    patch: str | None = None,
    roster: str = "all",
) -> Profile:
    """Resolve a team and build its profile, raising typed errors instead of printing."""
    map_data = load_map(settings, map_name)
    team_id = find_team(map_data, team)
    return profile_for_team(
        settings,
        map_data,
        team_id,
        since=since,
        until=until,
        patch=patch,
        roster=roster,
    )

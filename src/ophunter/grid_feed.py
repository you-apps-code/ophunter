"""Streaming reader for GRID series feeds (zstd-compressed JSON Lines)."""

import csv
import json
from collections.abc import Iterator
from compression import zstd
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

type JsonObject = dict[str, Any]


@dataclass(frozen=True, slots=True)
class GameRef:
    """One map of a series, from ``meta/games.csv``."""

    series_id: str
    game_id: str
    map_name: str
    valid: bool
    patch: str = ""
    started_at: str = ""


def feed_path(data_dir: Path, series_id: str) -> Path:
    return data_dir / "val" / f"events_{series_id}_grid.jsonl.zst"


def read_games(data_dir: Path) -> list[GameRef]:
    """VALORANT maps listed in ``meta/games.csv``."""
    with (data_dir / "meta" / "games.csv").open(newline="", encoding="utf-8") as handle:
        return [
            GameRef(
                series_id=row["series_id"],
                game_id=row["game_id"],
                map_name=row["map"],
                valid=row["session_valid"] == "True",
                patch=row.get("patch") or "",
                started_at=row.get("started_at") or "",
            )
            for row in csv.DictReader(handle)
            if row["title"] == "val"
        ]


def iter_envelopes(path: Path) -> Iterator[JsonObject]:
    """Envelopes of a feed, one per line, without loading the file into memory."""
    with zstd.open(path, "rt", encoding="utf-8") as handle:
        for line in handle:
            envelope: JsonObject = json.loads(line)
            yield envelope


def timestamp(value: str) -> float:
    """GRID ``occurredAt`` (ISO 8601, UTC) to seconds since the epoch."""
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def current_game(event: JsonObject) -> JsonObject | None:
    """The game (map) an event belongs to: the last game in its series state."""
    games = (event.get("seriesState") or {}).get("games") or []
    return games[-1] if games else None


def iter_positions(path: Path, game_ids: set[str]) -> Iterator[tuple[float, float]]:
    """Positions of every player at every event of the given games (for map calibration)."""
    for envelope in iter_envelopes(path):
        for event in envelope["events"]:
            game = current_game(event)
            if game is None or game.get("id") not in game_ids:
                continue
            for team in game.get("teams", []):
                for player in team.get("players", []):
                    position = player.get("position")
                    if isinstance(position, dict) and player.get("alive", True):
                        yield float(position["x"]), float(position["y"])


def read_team_names(data_dir: Path) -> dict[str, set[str]]:
    """Current and former names of each VALORANT team, from ``meta/teams.csv`` (empty if absent)."""
    path = data_dir / "meta" / "teams.csv"
    if not path.is_file():
        return {}
    names: dict[str, set[str]] = {}
    with path.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if row["title"] != "val":
                continue
            others = [n.strip() for n in (row.get("other_names") or "").split(";")]
            names[row["team_id"]] = {row["name"], *(n for n in others if n)}
    return names


@dataclass(frozen=True, slots=True)
class LatestRoster:
    """Players a team fielded in its latest valid map of the whole corpus."""

    game_id: str
    started_at: str
    players: dict[str, str]
    """Player ID -> name."""


def read_latest_rosters(data_dir: Path) -> dict[str, LatestRoster]:
    """Latest roster of every team, reading ``meta/games.csv`` and ``meta/rosters.csv`` once.

    Empty if either file is absent; teams whose latest map lists no active players are left out.
    """
    games_csv, rosters_csv = data_dir / "meta" / "games.csv", data_dir / "meta" / "rosters.csv"
    if not games_csv.is_file() or not rosters_csv.is_file():
        return {}
    latest: dict[str, dict[str, str]] = {}
    with games_csv.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if row["title"] != "val" or row["session_valid"] != "True":
                continue
            for team_id in {row.get("team1_id"), row.get("team2_id")}:
                if not team_id:
                    continue
                known = latest.get(team_id)
                # Strictly later only, so ties keep the first row like ``max`` does.
                if known is None or (row.get("started_at") or "") > (known.get("started_at") or ""):
                    latest[team_id] = row
    players: dict[str, dict[str, str]] = {}
    with rosters_csv.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            team_id = row["team_id"]
            game = latest.get(team_id)
            if (
                row["title"] == "val"
                and game is not None
                and row["game_id"] == game["game_id"]
                and row.get("participation_status", "active") == "active"
            ):
                players.setdefault(team_id, {})[row["player_id"]] = row["player_name"]
    return {
        team_id: LatestRoster(game["game_id"], game.get("started_at") or "", players[team_id])
        for team_id, game in latest.items()
        if players.get(team_id)
    }


def read_latest_roster(data_dir: Path, team_id: str) -> LatestRoster | None:
    """From ``meta/games.csv`` and ``meta/rosters.csv``; ``None`` if absent or unknown team."""
    return read_latest_rosters(data_dir).get(team_id)

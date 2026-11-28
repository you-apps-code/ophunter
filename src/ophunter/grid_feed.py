"""Streaming reader for GRID series feeds (zstd-compressed JSON Lines)."""

import csv
import json
from collections.abc import Iterator
from compression import zstd
from dataclasses import dataclass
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


def feed_path(data_dir: Path, series_id: str) -> Path:
    return data_dir / "val" / f"events_{series_id}_grid.jsonl.zst"


def read_games(data_dir: Path) -> list[GameRef]:
    """VALORANT maps listed in ``meta/games.csv``."""
    with (data_dir / "meta" / "games.csv").open(newline="", encoding="utf-8") as handle:
        return [
            GameRef(row["series_id"], row["game_id"], row["map"], row["session_valid"] == "True")
            for row in csv.DictReader(handle)
            if row["title"] == "val"
        ]


def iter_envelopes(path: Path) -> Iterator[JsonObject]:
    """Envelopes of a feed, one per line, without loading the file into memory."""
    with zstd.open(path, "rt", encoding="utf-8") as handle:
        for line in handle:
            envelope: JsonObject = json.loads(line)
            yield envelope


def current_game(event: JsonObject) -> JsonObject | None:
    """The game (map) an event belongs to: the last game in its series state."""
    games = (event.get("seriesState") or {}).get("games") or []
    return games[-1] if games else None


def iter_positions(path: Path, game_ids: set[str]) -> Iterator[tuple[float, float]]:
    """Positions of every living player at every event of the given games."""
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

"""Round cache: parsed rounds saved as JSON under ``cache/rounds/<map>/<series>.json``.

The cache holds data derived from GRID, so it lives in the ignored cache folder and is never
committed.
"""

import json
import os
from collections.abc import Iterable, Iterator
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from ophunter.grid_feed import GameRef, feed_path
from ophunter.rounds import Round, parse_rounds, round_from_dict, round_to_dict


def rounds_dir(cache_dir: Path, map_name: str) -> Path:
    return cache_dir / "rounds" / map_name


def series_cache_path(cache_dir: Path, map_name: str, series_id: str) -> Path:
    return rounds_dir(cache_dir, map_name) / f"{series_id}.json"


def save_rounds(path: Path, rounds: Iterable[Round]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps([round_to_dict(r) for r in rounds]), encoding="utf-8")


def load_rounds(path: Path) -> list[Round]:
    return [round_from_dict(d) for d in json.loads(path.read_text(encoding="utf-8"))]


def iter_cached_rounds(cache_dir: Path, map_name: str) -> Iterator[Round]:
    for path in sorted(rounds_dir(cache_dir, map_name).glob("*.json")):
        yield from load_rounds(path)


def _build_one(job: tuple[Path, Path, str, list[GameRef]]) -> tuple[str, int]:
    data_dir, cache_dir, series_id, games = job
    rounds = parse_rounds(feed_path(data_dir, series_id), games)
    save_rounds(series_cache_path(cache_dir, games[0].map_name, series_id), rounds)
    return series_id, len(rounds)


def build_map(
    data_dir: Path, cache_dir: Path, games: list[GameRef], workers: int | None = None
) -> Iterator[tuple[str, int]]:
    """Parse every series with valid games of one map, in parallel; yields (series, rounds)."""
    by_series: dict[str, list[GameRef]] = {}
    for game in games:
        if game.valid:
            by_series.setdefault(game.series_id, []).append(game)
    jobs = [(data_dir, cache_dir, sid, refs) for sid, refs in sorted(by_series.items())]
    count = workers or max(1, (os.cpu_count() or 2) - 1)
    if count == 1:
        yield from map(_build_one, jobs)
        return
    with ProcessPoolExecutor(max_workers=count) as pool:
        yield from pool.map(_build_one, jobs)

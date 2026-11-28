"""Invented test data: tiny PNGs and GRID-shaped feeds. Never real GRID data."""

import json
import struct
import zlib
from compression import zstd
from pathlib import Path
from typing import Any


def _chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    return b if pb <= pc else c


def _filter_row(kind: int, row: bytes, prev: bytes, bpp: int) -> bytes:
    out = bytearray()
    for i, value in enumerate(row):
        left = row[i - bpp] if i >= bpp else 0
        up = prev[i]
        up_left = prev[i - bpp] if i >= bpp else 0
        predictor = [0, left, up, (left + up) // 2, _paeth(left, up, up_left)][kind]
        out.append((value - predictor) & 0xFF)
    return bytes(out)


def write_rgba_png(path: Path, alpha_rows: list[list[int]]) -> None:
    """Write a grey RGBA PNG with the given alpha values, cycling through all five filters."""
    height, width = len(alpha_rows), len(alpha_rows[0])
    raw = bytearray()
    prev = bytes(width * 4)
    for index, alphas in enumerate(alpha_rows):
        row = bytes(v for a in alphas for v in (120, 120, 120, a))
        kind = index % 5
        raw += bytes([kind]) + _filter_row(kind, row, prev, 4)
        prev = row
    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header)
    png += _chunk(b"IDAT", zlib.compress(bytes(raw))) + _chunk(b"IEND", b"")
    path.write_bytes(png)


def player(pid: str, x: float, y: float, alive: bool = True) -> dict[str, Any]:
    return {"id": pid, "position": {"x": x, "y": y}, "alive": alive}


def event(
    game_id: str, players: list[dict[str, Any]], kind: str = "player-used-ability"
) -> dict[str, Any]:
    return {
        "id": f"evt-{game_id}-{len(players)}",
        "type": kind,
        "seriesState": {
            "games": [{"id": game_id, "teams": [{"id": "team-1", "players": players}]}]
        },
    }


def write_feed(path: Path, envelopes: list[list[dict[str, Any]]]) -> None:
    """Write an invented feed: one envelope per list of events."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zstd.open(path, "wt", encoding="utf-8") as handle:
        for number, events in enumerate(envelopes, 1):
            handle.write(json.dumps({"sequenceNumber": number, "events": events}) + "\n")


GAMES_HEADER = "title,series_id,game_id,game_number,map,session_valid\n"


def write_games_csv(data_dir: Path, rows: list[tuple[str, str, str, bool]]) -> None:
    """Write ``meta/games.csv`` with (series_id, game_id, map, valid) rows."""
    meta = data_dir / "meta"
    meta.mkdir(parents=True, exist_ok=True)
    lines = [f"val,{s},{g},1,{m},{v}\n" for s, g, m, v in rows]
    (meta / "games.csv").write_text(GAMES_HEADER + "".join(lines), encoding="utf-8")

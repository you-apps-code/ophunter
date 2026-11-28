"""Command-line interface: ``ophunter <command>``."""

import argparse
import base64
import json
import sys
from collections.abc import Sequence
from itertools import islice
from pathlib import Path

from ophunter import minimap_api
from ophunter.config import Settings, load_settings
from ophunter.economy import operator_carriers, operator_origin, round_type
from ophunter.grid_feed import feed_path, iter_positions, read_games
from ophunter.maps import (
    MIN_ON_MAP_SHARE,
    MapCalibration,
    calibration_from_api,
    load_calibration,
    on_map_share,
    save_calibration,
)
from ophunter.png import read_alpha
from ophunter.rounds import Round, round_to_dict
from ophunter.store import build_map, load_rounds, series_cache_path

DEFAULT_CHECK_SERIES = 5
MAX_CHECK_POSITIONS = 200_000
OVERLAY_POINTS = 6_000


def _calibration_path(settings: Settings, map_name: str) -> Path:
    return settings.minimaps_dir / f"{map_name}.json"


def _minimap_path(settings: Settings, map_name: str) -> Path:
    return settings.minimaps_dir / f"{map_name}.png"


def maps_fetch(settings: Settings, map_name: str) -> int:
    entry = minimap_api.find_map(minimap_api.fetch_map_entries(), map_name)
    calibration = calibration_from_api(map_name, entry)
    save_calibration(calibration, _calibration_path(settings, map_name))
    size = minimap_api.download_minimap(entry, _minimap_path(settings, map_name))
    print(
        f"{map_name}: minimap {size // 1024} KB and {len(calibration.callouts)} callouts "
        f"saved in {settings.minimaps_dir}"
    )
    return 0


def _overlay_svg(
    calibration: MapCalibration, minimap: Path, positions: list[tuple[float, float]], size: int
) -> str:
    image = base64.b64encode(minimap.read_bytes()).decode()
    step = max(1, len(positions) // OVERLAY_POINTS)
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 {size} {size}">',
        '<rect width="100%" height="100%" fill="#111"/>',
        f'<image href="data:image/png;base64,{image}" width="{size}" height="{size}"/>',
    ]
    for x, y in positions[::step]:
        u, v = calibration.to_pixel(x, y, size)
        parts.append(f'<circle cx="{u}" cy="{v}" r="1.5" fill="#2f8cff" fill-opacity="0.4"/>')
    for callout in calibration.callouts:
        u, v = calibration.to_pixel(callout.x, callout.y, size)
        parts.append(f'<circle cx="{u}" cy="{v}" r="4" fill="#ffd60a"/>')
        parts.append(
            f'<text x="{u + 6}" y="{v + 4}" font-size="13" font-family="Helvetica" '
            f'fill="#ffd60a">{callout.name}</text>'
        )
    parts.append("</svg>")
    return "\n".join(parts)


def maps_check(settings: Settings, map_name: str, series: int, as_json: bool) -> int:
    calibration = load_calibration(_calibration_path(settings, map_name))
    minimap = _minimap_path(settings, map_name)
    mask = read_alpha(minimap)
    games = [g for g in read_games(settings.data_dir) if g.map_name == map_name and g.valid]
    series_ids = sorted({g.series_id for g in games})[:series]
    game_ids = {g.game_id for g in games}
    positions: list[tuple[float, float]] = []
    for series_id in series_ids:
        path = feed_path(settings.data_dir, series_id)
        remaining = MAX_CHECK_POSITIONS - len(positions)
        positions.extend(islice(iter_positions(path, game_ids), remaining))
    on_map, total = on_map_share(calibration, mask, positions)
    share = on_map / total if total else 0.0
    passed = total > 0 and share >= MIN_ON_MAP_SHARE
    overlay = settings.checks_dir / f"{map_name}-calibration.svg"
    overlay.parent.mkdir(parents=True, exist_ok=True)
    overlay.write_text(_overlay_svg(calibration, minimap, positions, mask.width), encoding="utf-8")
    result = {
        "map": map_name,
        "series": len(series_ids),
        "positions": total,
        "on_map": on_map,
        "share": round(share, 4),
        "threshold": MIN_ON_MAP_SHARE,
        "passed": passed,
        "overlay": str(overlay),
    }
    if as_json:
        print(json.dumps(result))
    else:
        verdict = "OK" if passed else "FAILED"
        print(
            f"{map_name}: {on_map}/{total} positions on the minimap ({share:.1%}) from "
            f"{len(series_ids)} series; threshold {MIN_ON_MAP_SHARE:.0%} -> {verdict}\n"
            f"Overlay: {overlay}"
        )
    return 0 if passed else 1


def build(settings: Settings, map_name: str, limit: int | None, workers: int | None) -> int:
    games = [g for g in read_games(settings.data_dir) if g.map_name == map_name and g.valid]
    if limit is not None:
        keep = sorted({g.series_id for g in games})[:limit]
        games = [g for g in games if g.series_id in keep]
    series = total = 0
    for _series_id, count in build_map(settings.data_dir, settings.cache_dir, games, workers):
        series += 1
        total += count
    print(f"{map_name}: {total} rounds from {series} series cached in {settings.cache_dir}")
    return 0


def _round_line(r: Round) -> str:
    defender, attacker = r.team("defender"), r.team("attacker")
    names = {p.player_id: p.name for p in r.players}
    ops = []
    for team in (defender, attacker):
        if team is None:
            continue
        for p in operator_carriers(r, team.team_id):
            ops.append(f"{team.side[:3]}:{p.name}({p.agent},{operator_origin(p)})")
    first = r.first_kill
    fk = f"{names.get(first.killer_id, '?')} {first.weapon} {first.t:.0f}s" if first else "-"
    plant = f"{r.plant_t:.0f}s" if r.plant_t is not None else "-"
    winner = next((t.side for t in r.teams if t.team_id == r.winner_team_id), "?")
    def_type = round_type(r, defender.team_id) if defender else "?"
    return (
        f"{r.number:>3}  def {defender.name if defender else '?':<22} {def_type:<6} "
        f"op [{', '.join(ops) or '-'}]  1st {fk}  plant {plant}  won {winner}"
    )


def rounds(settings: Settings, map_name: str, series_id: str, as_json: bool) -> int:
    path = series_cache_path(settings.cache_dir, map_name, series_id)
    if not path.is_file():
        print(f"No cached rounds for series {series_id} on {map_name}: run 'ophunter build' first")
        return 1
    loaded = load_rounds(path)
    if as_json:
        print(json.dumps([round_to_dict(r) for r in loaded]))
        return 0
    for r in loaded:
        print(_round_line(r))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ophunter", description="Operator scouting for coaches.")
    commands = parser.add_subparsers(dest="command", required=True)
    maps = commands.add_parser("maps", help="minimaps and their calibration")
    maps_commands = maps.add_subparsers(dest="maps_command", required=True)
    fetch = maps_commands.add_parser("fetch", help="download a minimap and its calibration")
    fetch.add_argument("--map", required=True, help="GRID map name, for example lotus")
    check = maps_commands.add_parser("check", help="check a calibration against real positions")
    check.add_argument("--map", required=True, help="GRID map name, for example lotus")
    check.add_argument("--series", type=int, default=DEFAULT_CHECK_SERIES)
    check.add_argument("--json", action="store_true", help="machine-readable output")
    build_cmd = commands.add_parser("build", help="parse the GRID feeds of a map into the cache")
    build_cmd.add_argument("--map", required=True, help="GRID map name, for example lotus")
    build_cmd.add_argument("--limit", type=int, help="only the first N series (for quick runs)")
    build_cmd.add_argument("--workers", type=int, help="parallel processes")
    rounds_cmd = commands.add_parser("rounds", help="rounds of one series, from the cache")
    rounds_cmd.add_argument("--map", required=True)
    rounds_cmd.add_argument("--series", required=True)
    rounds_cmd.add_argument("--json", action="store_true", help="machine-readable output")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    settings = load_settings()
    if args.command == "maps" and args.maps_command == "fetch":
        return maps_fetch(settings, args.map)
    if args.command == "maps" and args.maps_command == "check":
        return maps_check(settings, args.map, args.series, args.json)
    if args.command == "build":
        return build(settings, args.map, args.limit, args.workers)
    if args.command == "rounds":
        return rounds(settings, args.map, args.series, args.json)
    return 2


if __name__ == "__main__":
    sys.exit(main())

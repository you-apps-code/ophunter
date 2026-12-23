"""Command-line interface: ``ophunter <command>``."""

import argparse
import base64
import json
import random
import sys
from collections.abc import Sequence
from dataclasses import asdict
from datetime import date
from itertools import islice
from pathlib import Path

from ophunter import minimap_api
from ophunter.config import Settings, load_settings
from ophunter.economy import operator_carriers, operator_origin, round_type
from ophunter.export import DemoExportNotConfigured, export_demo, export_full, validation_path
from ophunter.grid_feed import (
    feed_path,
    iter_positions,
    read_games,
)
from ophunter.maps import (
    MIN_ON_MAP_SHARE,
    MapCalibration,
    calibration_from_api,
    load_calibration,
    on_map_share,
    save_calibration,
)
from ophunter.png import read_alpha
from ophunter.profile import (
    Profile,
    RoundRow,
    TeamLookupError,
    evidence_rows,
    evidence_to_dict,
    find_evidence,
    profile_lines,
    profile_to_dict,
)
from ophunter.queries import NoCachedRounds, NoDefenseRounds, load_profile
from ophunter.replay import build_replay, replay_lines, replay_svg, replay_to_dict
from ophunter.rounds import Round, round_to_dict
from ophunter.store import build_map, iter_cached_rounds, load_rounds, series_cache_path
from ophunter.validation import run_validation
from ophunter.zones import MapGeometry, position_at, presence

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


def audit(settings: Settings, map_name: str, count: int, seed: int) -> int:
    """Sample defensive Operator rounds and draw where the carrier opens (0-20 s) for review."""
    calibration = load_calibration(_calibration_path(settings, map_name))
    geometry = MapGeometry(calibration)
    candidates = []
    for r in iter_cached_rounds(settings.cache_dir, map_name):
        defender = r.team("defender")
        carriers = operator_carriers(r, defender.team_id) if defender else ()
        if carriers:
            candidates.append((r, carriers[0]))
    picked = random.Random(seed).sample(candidates, min(count, len(candidates)))
    minimap = _minimap_path(settings, map_name)
    size = read_alpha(minimap).width
    image = base64.b64encode(minimap.read_bytes()).decode()
    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}">',
        '<rect width="100%" height="100%" fill="#111"/>',
        f'<image href="data:image/png;base64,{image}" width="{size}" height="{size}"/>',
    ]
    print(f"{'#':>2}  {'series':<8} {'rnd':>3}  {'carrier':<22} {'zone (0-20 s)':<16} pos   secs")
    for index, (r, carrier) in enumerate(picked, 1):
        opening = next(
            (p for p in presence(r, carrier.player_id, geometry) if p.phase == "0-20s"), None
        )
        if opening is None:
            continue
        point = None
        for t in (x / 2 for x in range(40)):
            spot = position_at(r, carrier.player_id, t)
            if spot and geometry.zone(*spot) == opening.zone:
                point = spot
                break
        label = "out" if opening.outside_site else "site"
        who = f"{carrier.name} ({carrier.agent})"
        secs = f"{opening.zone_seconds:>4.0f}/{opening.alive_seconds:.0f}"
        print(
            f"{index:>2}  {r.series_id:<8} {r.number:>3}  {who:<22} "
            f"{opening.zone:<16} {label:<5} {secs}"
        )
        if point:
            u, v = calibration.to_pixel(*point, size)
            colour = "#ff9f0a" if opening.outside_site else "#64d2ff"
            svg.append(f'<circle cx="{u}" cy="{v}" r="7" fill="{colour}" stroke="#000"/>')
            svg.append(
                f'<text x="{u + 9}" y="{v + 5}" font-size="15" font-family="Helvetica" '
                f'fill="{colour}" stroke="#000" stroke-width="0.5">{index} {opening.zone}</text>'
            )
    svg.append("</svg>")
    out = settings.checks_dir / f"{map_name}-audit.svg"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(svg), encoding="utf-8")
    print(f"{len(candidates)} defensive Operator rounds; audit image: {out}")
    return 0


def _load_profile(settings: Settings, args: argparse.Namespace) -> Profile | None:
    """The profile asked for by ``--team``, ``--map`` and the filters; print errors for CLI."""
    try:
        return load_profile(
            settings,
            args.map,
            args.team,
            since=args.since,
            until=args.until,
            patch=args.patch,
            roster=args.roster,
        )
    except NoCachedRounds:
        print(f"No cached rounds for {args.map}: run 'ophunter build --map {args.map}' first")
        return None
    except TeamLookupError as error:
        print(f"{error} on {args.map}.")
        for candidate_id, candidate in error.candidates:
            print(f"  {candidate_id:>6}  {candidate}")
        return None
    except NoDefenseRounds as error:
        extra = " that pass the filters" if error.filtered else ""
        print(f"Team {error.team_id} has no defense rounds on {error.map_name}{extra}.")
        return None


def profile(settings: Settings, args: argparse.Namespace) -> int:
    """Operator profile of one team on one map, on defense, from the cache."""
    result = _load_profile(settings, args)
    if result is None:
        return 1
    if args.json:
        print(json.dumps(profile_to_dict(result)))
    else:
        print("\n".join(profile_lines(result)))
    return 0


def _evidence_line(row: RoundRow, matches: bool) -> str:
    carrier = f"{row.carrier} ({row.agent})" if row.carrier else "-"
    return (
        f"{row.date}  {row.series_id:<8} {row.number:>3}  {row.rival:<22.22} "
        f"{row.round_type:<6} {carrier:<22.22} {row.opening_zone or '-':<16.16} "
        f"{row.first_kill or '-':<18} {'won' if row.won else 'lost':<4}  "
        f"{'matches' if matches else 'exception'}"
    )


def evidence(settings: Settings, args: argparse.Namespace) -> int:
    """Without a pattern: every figure of the profile and its pattern ID. With one: its rounds."""
    result = _load_profile(settings, args)
    if result is None:
        return 1
    if args.pattern is None:
        if args.json:
            print(
                json.dumps(
                    [
                        {"pattern": e.pattern, "label": e.label, "share": asdict(e.share)}
                        for e in result.evidence.values()
                    ]
                )
            )
            return 0
        width = max(len(pid) for pid in result.evidence)
        for e in result.evidence.values():
            print(f"{e.pattern:<{width}} {e.share!s:>8}  {e.label}")
        return 0
    try:
        found = find_evidence(result, args.pattern)
    except KeyError as error:
        print(error.args[0])
        return 1
    if args.json:
        print(json.dumps(evidence_to_dict(result, found)))
        return 0
    print(f"{found.label}: {found.share} rounds ({found.share.matches} matches)")
    print(
        f"{'date':<10}  {'series':<8} {'rnd':>3}  {'rival':<22} {'type':<6} {'carrier':<22} "
        f"{'zone 0-20s':<16} {'first kill':<18} {'res':<4}  pattern"
    )
    for row, matches in evidence_rows(result, found):
        print(_evidence_line(row, matches))
    print(f"Replay a round: ophunter replay --map {args.map} --series SERIES --round RND")
    return 0


def replay(
    settings: Settings,
    map_name: str,
    series_id: str,
    number: int,
    game_id: str | None,
    as_json: bool,
) -> int:
    """One round: its timeline as text plus a picture, or the full replay as JSON."""
    path = series_cache_path(settings.cache_dir, map_name, series_id)
    if not path.is_file():
        print(f"No cached rounds for series {series_id} on {map_name}: run 'ophunter build' first")
        return 1
    found = [
        r
        for r in load_rounds(path)
        if r.number == number and (game_id is None or r.game_id == game_id)
    ]
    if not found:
        print(f"Series {series_id} has no round {number} on {map_name}.")
        return 1
    if len(found) > 1:
        print(f"Series {series_id} played {map_name} more than once; pick one with --game:")
        for r in found:
            print(f"  {r.game_id}")
        return 1
    geometry = MapGeometry(load_calibration(_calibration_path(settings, map_name)))
    result = build_replay(found[0], geometry)
    if as_json:
        print(json.dumps(replay_to_dict(result)))
        return 0
    print("\n".join(replay_lines(result)))
    minimap = _minimap_path(settings, map_name)
    out = settings.checks_dir / f"replay-{map_name}-{series_id}-{number}.svg"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        replay_svg(result, minimap.read_bytes(), read_alpha(minimap).width), encoding="utf-8"
    )
    print(f"Picture: {out}")
    return 0


def export(settings: Settings, args: argparse.Namespace) -> int:
    """Export local JSON, or the public demo limited to its approved allowlist."""
    if args.demo:
        if args.map or args.team or args.out:
            print("Export failed: --demo takes its teams and maps only from --allowlist")
            return 2
        try:
            output = export_demo(settings, args.allowlist)
        except (DemoExportNotConfigured, NoCachedRounds, TeamLookupError, ValueError) as error:
            print(f"Export failed: {error}")
            return 2
        files = sorted(path for path in output.rglob("*") if path.is_file())
        size = sum(path.stat().st_size for path in files)
        print(f"Demo export written to {output}: {len(files)} files, {size / 1_000_000:.1f} MB")
        for path in files:
            print(f"  {path.relative_to(output)}  {path.stat().st_size / 1000:.0f} KB")
        return 0
    if args.allowlist:
        print("Export failed: --allowlist only applies to --demo")
        return 2
    try:
        output = export_full(settings, args.map or (), args.team or (), args.out)
    except (NoCachedRounds, TeamLookupError, ValueError) as error:
        print(f"Export failed: {error}")
        return 2
    print(f"Full export written to {output}")
    if not validation_path(settings).is_file():
        print("Warning: validation.json not found; reliability data was not included.")
    return 0


def validate(settings: Settings, args: argparse.Namespace) -> int:
    """Measure whether Operator profile readings repeat in later cached matches."""
    try:
        result = run_validation(settings, args.map, args.workers)
    except (FileNotFoundError, ValueError) as error:
        print(f"Validation failed: {error}")
        return 2
    if args.json:
        print(json.dumps(result, indent=2))
        return 0
    print(
        f"Validated {len(result['maps'])} maps in {result['elapsed_seconds']:.1f}s; "
        f"JSON: {result['output']}"
    )
    print(
        "Metric                         Variant  Teams  Cases  Rounds  Team     Reference  "
        "Difference  Verdict"
    )
    for row in result["results"]:
        if row["map"] != "total":
            continue
        team_value = "-" if row["team_value"] is None else f"{row['team_value']:.3f}"
        reference = "-" if row["reference_value"] is None else f"{row['reference_value']:.3f}"
        difference = "-" if row["difference"] is None else f"{row['difference']:+.3f}"
        print(
            f"{row['metric']:<30} {row['variant']:<7} "
            f"{row['distinct_teams']:>5} {row['team_map_cases']:>6} "
            f"{row['rounds_evaluated']:>7} {team_value:>7} {reference:>10} "
            f"{difference:>11} {row['verdict']}"
        )
    print()
    print("Carrier, secondary per-agent reference (agent known only once the map starts)")
    print("Variant  Teams  Rounds  Team     Agent ref  Difference  CI95")
    for row in result["results"]:
        if row["map"] != "total" or row["metric"] != "carrier":
            continue
        team_value = "-" if row["team_value"] is None else f"{row['team_value']:.3f}"
        agent = (
            "-" if row["agent_reference_value"] is None else f"{row['agent_reference_value']:.3f}"
        )
        difference = "-" if row["agent_difference"] is None else f"{row['agent_difference']:+.3f}"
        interval = (
            "-"
            if row["agent_ci95"] is None
            else f"[{row['agent_ci95'][0]:+.3f}, {row['agent_ci95'][1]:+.3f}]"
        )
        print(
            f"{row['variant']:<7} {row['distinct_teams']:>6} {row['rounds_evaluated']:>7} "
            f"{team_value:>7} {agent:>10} {difference:>11}  {interval}"
        )
    omitted = sum(item["cases"] for item in result["omissions"])
    print(f"Omitted metric cases: {omitted}")
    return 0


def _iso_date(value: str) -> str:
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError as error:
        raise argparse.ArgumentTypeError(f"not a YYYY-MM-DD date: {value}") from error


def _add_filters(command: argparse.ArgumentParser) -> None:
    command.add_argument("--since", type=_iso_date, help="first day, YYYY-MM-DD (inclusive)")
    command.add_argument("--until", type=_iso_date, help="last day, YYYY-MM-DD (inclusive)")
    command.add_argument("--patch", help="patch (12.08) or major version prefix (12)")
    command.add_argument(
        "--roster",
        choices=("current", "all"),
        default="all",
        help="current: rounds with at least 4 of the five players of the team's latest map",
    )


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
    rounds_cmd = commands.add_parser(
        "rounds",
        help="rounds of one series (--series), or the rounds behind a profile figure (--team)",
    )
    rounds_cmd.add_argument("--map", required=True)
    rounds_target = rounds_cmd.add_mutually_exclusive_group(required=True)
    rounds_target.add_argument("--series", help="every round of one series")
    rounds_target.add_argument("--team", help="team name (current or former) or ID")
    rounds_cmd.add_argument(
        "--pattern", help="pattern ID of a profile figure; without it, list the IDs"
    )
    rounds_cmd.add_argument("--json", action="store_true", help="machine-readable output")
    _add_filters(rounds_cmd)
    audit_cmd = commands.add_parser("audit", help="draw sampled Operator openings for review")
    audit_cmd.add_argument("--map", required=True)
    audit_cmd.add_argument("--rounds", type=int, default=20)
    audit_cmd.add_argument("--seed", type=int, default=1)
    replay_cmd = commands.add_parser("replay", help="2D replay of one round, from the cache")
    replay_cmd.add_argument("--map", required=True)
    replay_cmd.add_argument("--series", required=True)
    replay_cmd.add_argument("--round", type=int, required=True, help="round number in the map")
    replay_cmd.add_argument("--game", help="game ID, if the series played the map twice")
    replay_cmd.add_argument("--json", action="store_true", help="the full replay for a player")
    profile_cmd = commands.add_parser("profile", help="Operator profile of a team on a map")
    profile_cmd.add_argument("--team", required=True, help="team name (current or former) or ID")
    profile_cmd.add_argument("--map", required=True)
    profile_cmd.add_argument("--json", action="store_true", help="machine-readable output")
    _add_filters(profile_cmd)
    export_cmd = commands.add_parser("export", help="write static JSON exports for the web app")
    export_mode = export_cmd.add_mutually_exclusive_group(required=True)
    export_mode.add_argument("--full", action="store_true", help="local full export into cache")
    export_mode.add_argument("--demo", action="store_true", help="public, allowlisted export")
    export_cmd.add_argument("--map", action="append", help="map to export; repeat to select more")
    export_cmd.add_argument(
        "--team", action="append", help="team name or ID; repeat to select more"
    )
    export_cmd.add_argument("--out", type=Path, help="output directory below OPHUNTER_CACHE_DIR")
    export_cmd.add_argument(
        "--allowlist", type=Path, help="JSON file with the teams, maps and replays of the demo"
    )
    validate_cmd = commands.add_parser(
        "validate", help="validate profile readings against later cached matches"
    )
    validate_cmd.add_argument("--map", action="append", help="cached map; repeat to select more")
    validate_cmd.add_argument("--workers", type=int, help="parallel map processes")
    validate_cmd.add_argument("--json", action="store_true", help="machine-readable output")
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
    if args.command == "rounds" and args.team is not None:
        return evidence(settings, args)
    if args.command == "rounds":
        return rounds(settings, args.map, args.series, args.json)
    if args.command == "audit":
        return audit(settings, args.map, args.rounds, args.seed)
    if args.command == "replay":
        return replay(settings, args.map, args.series, args.round, args.game, args.json)
    if args.command == "profile":
        return profile(settings, args)
    if args.command == "export":
        return export(settings, args)
    if args.command == "validate":
        return validate(settings, args)
    return 2


if __name__ == "__main__":
    sys.exit(main())

"""2D replay of one round: who was where, and every kill, Operator hit, ability and plant.

The JSON is the contract for the web replay player. Positions are given both in game units
(``x``, ``y``) and as a 0-1 position on the minimap (``u`` is the column, ``v`` the row), so a
player only scales ``u``/``v`` by the image size. Abilities are events with time and caster;
GRID gives no aim direction outside ability casts, so no view angles are shown.
"""

import base64
from dataclasses import asdict, dataclass
from html import escape
from typing import Any

from ophunter.economy import round_type
from ophunter.rounds import OPERATOR, Round
from ophunter.zones import MapGeometry

DEFENDER_COLOUR = "#64d2ff"
ATTACKER_COLOUR = "#ff9f0a"
OPERATOR_COLOUR = "#ffd60a"


@dataclass(frozen=True, slots=True)
class ReplayPlayer:
    player_id: str
    name: str
    team_id: str
    team_name: str
    side: str
    agent: str
    operator_after_buy: bool
    """Holds the Operator when the action starts."""


@dataclass(frozen=True, slots=True)
class Sample:
    t: float
    x: float
    y: float
    u: float
    v: float


@dataclass(frozen=True, slots=True)
class ReplayTrack:
    player_id: str
    samples: tuple[Sample, ...]
    death_t: float | None


@dataclass(frozen=True, slots=True)
class ReplayEvent:
    t: float
    kind: str
    """``kill``, ``operator_hit``, ``ability`` or ``plant``."""
    actor_id: str | None
    target_id: str | None = None
    detail: str | None = None
    """Weapon of a kill or ability ID."""
    zone: str | None = None
    """Zone of the target (kills), the attacker (Operator hits) or the planter."""
    at: tuple[float, float] | None = None
    """(u, v) on the minimap of that same position."""
    from_at: tuple[float, float] | None = None
    """(u, v) of the killer, for kills."""


@dataclass(frozen=True, slots=True)
class Replay:
    series_id: str
    game_id: str
    map_name: str
    patch: str
    number: int
    duration: float
    plant_t: float | None
    winner_team_id: str | None
    round_types: dict[str, str]
    """Team ID -> economic type of the round for that team."""
    players: tuple[ReplayPlayer, ...]
    tracks: tuple[ReplayTrack, ...]
    events: tuple[ReplayEvent, ...]


def replay_to_dict(replay: Replay) -> dict[str, Any]:
    return asdict(replay)


def _unit(geometry: MapGeometry, point: tuple[float, float] | None) -> tuple[float, float] | None:
    if point is None:
        return None
    u, v = geometry.calibration.to_unit(*point)
    return round(u, 5), round(v, 5)


def _zone(geometry: MapGeometry, point: tuple[float, float] | None) -> str | None:
    return geometry.zone(*point) if point else None


def _position_at(replay_track: ReplayTrack | None, t: float) -> tuple[float, float] | None:
    if replay_track is None:
        return None
    last = None
    for s in replay_track.samples:
        if s.t > t:
            break
        last = (s.x, s.y)
    return last


def build_replay(r: Round, geometry: MapGeometry) -> Replay:
    sides = {t.team_id: t for t in r.teams}
    players = tuple(
        ReplayPlayer(
            p.player_id,
            p.name,
            p.team_id,
            sides[p.team_id].name if p.team_id in sides else "",
            sides[p.team_id].side if p.team_id in sides else "",
            p.agent,
            p.operator_after_buy,
        )
        for p in sorted(r.players, key=lambda p: (p.team_id, p.name.casefold()))
    )
    deaths = {k.victim_id: k.t for k in r.kills}
    tracks = tuple(
        ReplayTrack(
            tr.player_id,
            tuple(
                Sample(t, x, y, *(_unit(geometry, (x, y)) or (0.0, 0.0))) for t, x, y in tr.samples
            ),
            deaths.get(tr.player_id),
        )
        for tr in r.tracks
    )
    by_player = {tr.player_id: tr for tr in tracks}
    events = [
        ReplayEvent(
            k.t,
            "kill",
            k.killer_id,
            k.victim_id,
            k.weapon,
            _zone(geometry, k.victim_at),
            _unit(geometry, k.victim_at),
            _unit(geometry, k.killer_at),
        )
        for k in r.kills
    ]
    events += [
        ReplayEvent(
            h.t,
            "operator_hit",
            h.attacker_id,
            h.victim_id,
            OPERATOR,
            _zone(geometry, h.attacker_at),
            _unit(geometry, h.attacker_at),
        )
        for h in r.operator_hits
    ]
    events += [ReplayEvent(a.t, "ability", a.player_id, detail=a.ability) for a in r.abilities]
    if r.plant_t is not None:
        spot = _position_at(by_player.get(r.planter_id or ""), r.plant_t)
        events.append(
            ReplayEvent(
                r.plant_t,
                "plant",
                r.planter_id,
                zone=_zone(geometry, spot),
                at=_unit(geometry, spot),
            )
        )
    return Replay(
        series_id=r.series_id,
        game_id=r.game_id,
        map_name=r.map_name,
        patch=r.patch,
        number=r.number,
        duration=r.duration,
        plant_t=r.plant_t,
        winner_team_id=r.winner_team_id,
        round_types={t.team_id: round_type(r, t.team_id).value for t in r.teams},
        players=players,
        tracks=tracks,
        events=tuple(sorted(events, key=lambda e: (e.t, e.kind))),
    )


# --- Text --------------------------------------------------------------------------------------


def replay_lines(replay: Replay) -> list[str]:
    names = {p.player_id: p.name for p in replay.players}
    teams: dict[str, tuple[str, str]] = {}
    for p in replay.players:
        teams.setdefault(p.team_id, (p.team_name, p.side))
    winner = teams.get(replay.winner_team_id or "", ("?", "?"))
    plant = f"{replay.plant_t:.0f}s" if replay.plant_t is not None else "-"
    lines = [
        f"{replay.map_name} · series {replay.series_id} · round {replay.number} · "
        f"patch {replay.patch} · {replay.duration:.0f}s · plant {plant} · "
        f"won by {winner[0]} ({winner[1]})",
    ]
    for team_id, (name, side) in sorted(teams.items(), key=lambda item: item[1][1], reverse=True):
        roster = ", ".join(
            f"{p.name} ({p.agent}{', Operator' if p.operator_after_buy else ''})"
            for p in replay.players
            if p.team_id == team_id
        )
        lines.append(f"{side:<9} {name} [{replay.round_types.get(team_id, '?')}]: {roster}")
    for e in replay.events:
        who = names.get(e.actor_id or "", e.actor_id or "?")
        target = names.get(e.target_id or "", e.target_id or "?")
        where = f' in "{e.zone}"' if e.zone else ""
        if e.kind == "kill":
            text = f"{who} kills {target} ({e.detail}){where}"
        elif e.kind == "operator_hit":
            source = f' from "{e.zone}"' if e.zone else ""
            text = f"{who} hits {target} with the Operator{source}"
        elif e.kind == "ability":
            text = f"{who} uses {e.detail}"
        else:
            text = f"Spike planted{f' by {who}' if e.actor_id else ''}{where}"
        lines.append(f"{e.t:>6.1f}s  {e.kind:<12} {text}")
    return lines


# --- Picture -----------------------------------------------------------------------------------


def replay_svg(replay: Replay, minimap_png: bytes, size: int) -> str:
    """The whole round on the minimap: each path, deaths (x), Operator kills and the plant."""
    sides = {p.player_id: p for p in replay.players}
    image = base64.b64encode(minimap_png).decode()
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 {size} {size}" font-family="Helvetica">',
        '<rect width="100%" height="100%" fill="#111"/>',
        f'<image href="data:image/png;base64,{image}" width="{size}" height="{size}"/>',
    ]

    def px(u: float, v: float) -> str:
        return f"{u * size:.1f},{v * size:.1f}"

    for track in replay.tracks:
        player = sides.get(track.player_id)
        if player is None or not track.samples:
            continue
        colour = DEFENDER_COLOUR if player.side == "defender" else ATTACKER_COLOUR
        points = " ".join(px(s.u, s.v) for s in track.samples)
        first, last = track.samples[0], track.samples[-1]
        if player.operator_after_buy:
            parts.append(
                f'<polyline points="{points}" fill="none" stroke="{OPERATOR_COLOUR}" '
                'stroke-width="7" stroke-linejoin="round"/>'
            )
        parts.append(
            f'<polyline points="{points}" fill="none" stroke="{colour}" '
            f'stroke-width="{3.0 if player.operator_after_buy else 2.0}" '
            'stroke-opacity="0.9" stroke-linejoin="round"/>'
        )
        parts.append(
            f'<circle cx="{first.u * size:.1f}" cy="{first.v * size:.1f}" r="4" fill="{colour}"/>'
        )
        parts.append(
            f'<text x="{last.u * size + 6:.1f}" y="{last.v * size - 6:.1f}" font-size="13" '
            f'fill="{colour}" stroke="#000" stroke-width="0.4">{escape(player.name)}</text>'
        )
    for e in replay.events:
        if e.kind == "kill" and e.at:
            x, y = e.at[0] * size, e.at[1] * size
            parts.append(
                f'<path d="M{x - 6:.1f},{y - 6:.1f} L{x + 6:.1f},{y + 6:.1f} '
                f'M{x - 6:.1f},{y + 6:.1f} L{x + 6:.1f},{y - 6:.1f}" stroke="#ff453a" '
                'stroke-width="3"/>'
            )
            if e.detail == OPERATOR and e.from_at:
                parts.append(
                    f'<line x1="{e.from_at[0] * size:.1f}" y1="{e.from_at[1] * size:.1f}" '
                    f'x2="{x:.1f}" y2="{y:.1f}" stroke="{OPERATOR_COLOUR}" stroke-width="1.5" '
                    'stroke-dasharray="6 4"/>'
                )
        elif e.kind == "plant" and e.at:
            x, y = e.at[0] * size, e.at[1] * size
            parts.append(
                f'<rect x="{x - 7:.1f}" y="{y - 7:.1f}" width="14" height="14" fill="#ff453a" '
                'stroke="#fff" stroke-width="2"/>'
            )
    parts.append(
        f'<text x="12" y="{size - 14}" font-size="15" fill="#fff">'
        f"{escape(replay.map_name)} · series {replay.series_id} · round {replay.number} · "
        "defenders blue, attackers orange, Operator yellow outline, x death, square plant</text>"
    )
    parts.append("</svg>")
    return "\n".join(parts)

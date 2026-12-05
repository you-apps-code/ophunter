"""Where a player is during each phase of a round: named zone and whether it is outside the site.

- **Zone:** the nearest named callout of the map (for example "A Main").
- **Phase zone:** the zone where the player spends most of the phase, weighting each position by
  how long it lasts (positions arrive about once per second, only when they change).
- **Outside the site, toward the attackers:** a property of the zone, not of each position, so a
  zone always reads the same. A zone is outside the site if its callout is closer to the attackers'
  spawn than the nearest site, by more than a margin; otherwise it is "on site or behind". This is
  what is measured, so the product says exactly that rather than "aggressive" or "forward".
  Borderline zones can be overridden per map once a coach reviews them.
"""

import math
from collections.abc import Iterator, Mapping
from dataclasses import dataclass

from ophunter.maps import Callout, MapCalibration, nearest_callout
from ophunter.rounds import Round

OUTSIDE_SITE_MARGIN_CM = 500.0
ATTACKER_SPAWN = "Attacker Side Spawn"
SITE_SUFFIX = " Site"


@dataclass(frozen=True, slots=True)
class Phase:
    name: str
    start: float
    end: float


@dataclass(frozen=True, slots=True)
class Presence:
    """Where a player spent a phase of a round."""

    phase: str
    zone: str
    zone_seconds: float
    alive_seconds: float
    outside_site: bool
    """Whether the phase zone is outside the site, toward the attackers."""
    x: float
    y: float


class MapGeometry:
    """Named zones, sites and the attackers' spawn of one calibrated map."""

    def __init__(
        self, calibration: MapCalibration, overrides: Mapping[str, bool] | None = None
    ) -> None:
        self.calibration = calibration
        self.sites = tuple(c for c in calibration.callouts if c.name.endswith(SITE_SUFFIX))
        spawn = next((c for c in calibration.callouts if c.name == ATTACKER_SPAWN), None)
        if spawn is None or not self.sites:
            raise ValueError(f"{calibration.map_name}: callouts lack sites or attacker spawn")
        self.attacker_spawn: Callout = spawn
        self.outside_site_zones = {c.name: self._in_front(c) for c in calibration.callouts}
        self.outside_site_zones.update(overrides or {})

    def _in_front(self, callout: Callout) -> bool:
        here = (callout.x, callout.y)
        site = min(self.sites, key=lambda s: math.dist((s.x, s.y), here))
        spawn = (self.attacker_spawn.x, self.attacker_spawn.y)
        return math.dist(here, spawn) < math.dist((site.x, site.y), spawn) - OUTSIDE_SITE_MARGIN_CM

    def zone(self, x: float, y: float) -> str:
        found = nearest_callout(self.calibration, x, y)
        return found.name if found else "unknown"

    def is_outside_site(self, zone: str) -> bool:
        return self.outside_site_zones.get(zone, False)


def phases(r: Round) -> tuple[Phase, ...]:
    """0-20 s, 20-40 s, 40 s to the plant and after the plant; early phases stop at the plant."""
    end = r.duration
    plant = r.plant_t if r.plant_t is not None else end
    return (
        Phase("0-20s", 0.0, min(20.0, plant)),
        Phase("20-40s", 20.0, min(40.0, plant)),
        Phase("40s-plant", 40.0, plant),
        Phase("post-plant", plant, end),
    )


def death_time(r: Round, player_id: str) -> float:
    return next((k.t for k in r.kills if k.victim_id == player_id), r.duration)


def _segments(r: Round, player_id: str) -> Iterator[tuple[float, float, float, float]]:
    """(start, end, x, y): each known position held until the next one, death or round end."""
    track = next((t for t in r.tracks if t.player_id == player_id), None)
    if track is None:
        return
    stop = death_time(r, player_id)
    samples = track.samples
    for index, (t, x, y) in enumerate(samples):
        nxt = samples[index + 1][0] if index + 1 < len(samples) else stop
        end = min(nxt, stop)
        if end > t:
            yield t, end, x, y


def presence(r: Round, player_id: str, geometry: MapGeometry) -> list[Presence]:
    """The player's zone, and whether it is outside the site, for each phase they were alive."""
    result: list[Presence] = []
    segments = list(_segments(r, player_id))
    for phase in phases(r):
        if phase.end <= phase.start:
            continue
        by_zone: dict[str, float] = {}
        by_zone_position: dict[str, dict[tuple[float, float], float]] = {}
        alive = 0.0
        for start, end, x, y in segments:
            overlap = min(end, phase.end) - max(start, phase.start)
            if overlap <= 0:
                continue
            zone = geometry.zone(x, y)
            by_zone[zone] = by_zone.get(zone, 0.0) + overlap
            positions = by_zone_position.setdefault(zone, {})
            positions[(x, y)] = positions.get((x, y), 0.0) + overlap
            alive += overlap
        if alive > 0:
            zone, seconds = max(by_zone.items(), key=lambda item: item[1])
            (x, y), _ = max(by_zone_position[zone].items(), key=lambda item: item[1])
            result.append(
                Presence(
                    phase.name,
                    zone,
                    round(seconds, 2),
                    round(alive, 2),
                    geometry.is_outside_site(zone),
                    x,
                    y,
                )
            )
    return result


def position_at(r: Round, player_id: str, t: float) -> tuple[float, float] | None:
    """The player's last known position at time ``t`` (``None`` if dead or unknown)."""
    for start, end, x, y in _segments(r, player_id):
        if start <= t < end:
            return x, y
    return None

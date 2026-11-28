"""Minimap calibration: from GRID game coordinates to minimap pixels, plus named callouts."""

import json
from collections.abc import Iterable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from ophunter.png import AlphaMask

MIN_ON_MAP_SHARE = 0.95
"""Share of real player positions that must fall on the drawn minimap for a calibration to pass."""


@dataclass(frozen=True, slots=True)
class Callout:
    """A named area of a map, as players and coaches call it (for example "A Main")."""

    name: str
    x: float
    y: float


@dataclass(frozen=True, slots=True)
class MapCalibration:
    """Linear transform from game coordinates (cm) to a 0-1 position on the minimap image.

    The game's ``y`` drives the image column and ``x`` the image row, as in the community API.
    """

    map_name: str
    x_multiplier: float
    y_multiplier: float
    x_scalar_to_add: float
    y_scalar_to_add: float
    callouts: tuple[Callout, ...]

    def to_unit(self, x: float, y: float) -> tuple[float, float]:
        """Game position to (column, row) on the image, both from 0 to 1."""
        return (
            y * self.x_multiplier + self.x_scalar_to_add,
            x * self.y_multiplier + self.y_scalar_to_add,
        )

    def to_pixel(self, x: float, y: float, size: int) -> tuple[int, int]:
        """Game position to integer pixel (column, row) on a square image of ``size`` pixels."""
        u, v = self.to_unit(x, y)
        return int(u * size), int(v * size)


def calibration_from_api(map_name: str, entry: Mapping[str, Any]) -> MapCalibration:
    """Build a calibration from one map entry of the community VALORANT API."""
    callouts = tuple(
        Callout(
            name=f"{c['superRegionName']} {c['regionName']}",
            x=float(c["location"]["x"]),
            y=float(c["location"]["y"]),
        )
        for c in entry.get("callouts") or []
    )
    return MapCalibration(
        map_name=map_name,
        x_multiplier=float(entry["xMultiplier"]),
        y_multiplier=float(entry["yMultiplier"]),
        x_scalar_to_add=float(entry["xScalarToAdd"]),
        y_scalar_to_add=float(entry["yScalarToAdd"]),
        callouts=callouts,
    )


def save_calibration(calibration: MapCalibration, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(asdict(calibration), indent=2), encoding="utf-8")


def load_calibration(path: Path) -> MapCalibration:
    data = json.loads(path.read_text(encoding="utf-8"))
    callouts = tuple(Callout(**c) for c in data.pop("callouts"))
    return MapCalibration(callouts=callouts, **data)


def on_map_share(
    calibration: MapCalibration, mask: AlphaMask, positions: Iterable[tuple[float, float]]
) -> tuple[int, int]:
    """Count positions that land on a drawn (non-transparent) minimap pixel.

    Returns (on_map, total). A good calibration puts almost every real position on the map.
    """
    on_map = total = 0
    for x, y in positions:
        u, v = calibration.to_pixel(x, y, mask.width)
        total += 1
        if mask.at(u, v) > 0:
            on_map += 1
    return on_map, total


def nearest_callout(calibration: MapCalibration, x: float, y: float) -> Callout | None:
    """The named area closest to a game position, or ``None`` if the map has no callouts."""
    if not calibration.callouts:
        return None
    return min(calibration.callouts, key=lambda c: (c.x - x) ** 2 + (c.y - y) ** 2)

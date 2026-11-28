from pathlib import Path

import pytest

from ophunter.maps import (
    Callout,
    MapCalibration,
    calibration_from_api,
    load_calibration,
    nearest_callout,
    on_map_share,
    save_calibration,
)
from ophunter.minimap_api import MapNotFoundError, find_map
from ophunter.png import AlphaMask

# Invented map entry with the same shape as the community API.
FAKE_ENTRY = {
    "displayName": "Testmap",
    "displayIcon": "https://example.invalid/testmap.png",
    "xMultiplier": 0.0001,
    "yMultiplier": -0.0001,
    "xScalarToAdd": 0.5,
    "yScalarToAdd": 0.5,
    "callouts": [
        {"regionName": "Main", "superRegionName": "A", "location": {"x": 1000.0, "y": 0.0}},
        {"regionName": "Site", "superRegionName": "B", "location": {"x": -1000.0, "y": 0.0}},
    ],
}


def calibration() -> MapCalibration:
    return calibration_from_api("testmap", FAKE_ENTRY)


def test_parses_api_entry() -> None:
    cal = calibration()
    assert cal.map_name == "testmap"
    assert cal.callouts == (Callout("A Main", 1000.0, 0.0), Callout("B Site", -1000.0, 0.0))


def test_game_y_drives_column_and_x_drives_row() -> None:
    cal = calibration()
    assert cal.to_unit(0.0, 0.0) == pytest.approx((0.5, 0.5))
    assert cal.to_unit(0.0, 1000.0) == pytest.approx((0.6, 0.5))
    assert cal.to_unit(1000.0, 0.0) == pytest.approx((0.5, 0.4))
    assert cal.to_pixel(1000.0, 1000.0, 100) == (60, 40)


def test_counts_positions_on_drawn_pixels() -> None:
    # 10x10 mask: only the left half is drawn.
    mask = AlphaMask(10, 10, bytes(([255] * 5 + [0] * 5) * 10))
    cal = calibration()
    left, right = (0.0, -2000.0), (0.0, 3000.0)
    assert on_map_share(cal, mask, [left, left, left, right]) == (3, 4)


def test_nearest_callout() -> None:
    cal = calibration()
    found = nearest_callout(cal, 800.0, 50.0)
    assert found is not None and found.name == "A Main"
    empty = MapCalibration("empty", 1.0, 1.0, 0.0, 0.0, ())
    assert nearest_callout(empty, 0.0, 0.0) is None


def test_calibration_round_trip(tmp_path: Path) -> None:
    path = tmp_path / "minimaps" / "testmap.json"
    save_calibration(calibration(), path)
    assert load_calibration(path) == calibration()


def test_find_map_matches_grid_name() -> None:
    entries = [{"displayName": "The Range", "xMultiplier": 0}, FAKE_ENTRY]
    assert find_map(entries, "testmap") is FAKE_ENTRY
    with pytest.raises(MapNotFoundError):
        find_map(entries, "nowhere")

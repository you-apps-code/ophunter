import pytest

from ophunter.maps import Callout, MapCalibration
from ophunter.rounds import Kill, Round, Track
from ophunter.zones import MapGeometry, phases, position_at, presence

# Invented straight map: attackers spawn at x=0, A Main at x=4000, A Site at x=6000,
# A Back behind the site at x=8000.
CALLOUTS = (
    Callout("Attacker Side Spawn", 0.0, 0.0),
    Callout("A Main", 4000.0, 0.0),
    Callout("A Site", 6000.0, 0.0),
    Callout("A Back", 8000.0, 0.0),
    Callout("A Edge", 5700.0, 0.0),  # only 3 m in front of the site: counts as on site
)
CALIBRATION = MapCalibration("testmap", 0.0001, -0.0001, 0.5, 0.5, CALLOUTS)


def make_round(
    samples: tuple[tuple[float, float, float], ...],
    duration: float = 90.0,
    plant_t: float | None = None,
    kills: tuple[Kill, ...] = (),
) -> Round:
    return Round(
        series_id="1000001",
        game_id="g-1",
        map_name="testmap",
        patch="99.01",
        number=5,
        action_started_at=0.0,
        duration=duration,
        teams=(),
        players=(),
        winner_team_id="t-def",
        plant_t=plant_t,
        kills=kills,
        operator_hits=(),
        abilities=(),
        tracks=(Track("p1", samples),),
    )


def test_outside_site_is_a_zone_property() -> None:
    geometry = MapGeometry(CALIBRATION)
    assert geometry.is_outside_site("A Main")
    assert not geometry.is_outside_site("A Site")
    assert not geometry.is_outside_site("A Back")
    assert not geometry.is_outside_site("A Edge")
    assert geometry.zone(4100.0, 50.0) == "A Main"


def test_overrides_win_over_the_rule() -> None:
    geometry = MapGeometry(CALIBRATION, overrides={"A Edge": True})
    assert geometry.is_outside_site("A Edge")


def test_map_without_sites_is_rejected() -> None:
    bare = MapCalibration("bare", 1.0, 1.0, 0.0, 0.0, (Callout("Mid", 0.0, 0.0),))
    with pytest.raises(ValueError):
        MapGeometry(bare)


def test_phases_stop_at_the_plant() -> None:
    names = {p.name: (p.start, p.end) for p in phases(make_round((), duration=80.0, plant_t=30.0))}
    assert names == {
        "0-20s": (0.0, 20.0),
        "20-40s": (20.0, 30.0),
        "40s-plant": (40.0, 30.0),
        "post-plant": (30.0, 80.0),
    }


def test_phase_zone_is_where_most_time_is_spent() -> None:
    # 0-5 s in A Main, 5-20 s on A Site, then back to A Main until 45 s.
    r = make_round(((0.0, 4000.0, 0.0), (5.0, 6000.0, 0.0), (20.0, 4000.0, 0.0)), duration=45.0)
    by_phase = {p.phase: p for p in presence(r, "p1", MapGeometry(CALIBRATION))}
    assert (by_phase["0-20s"].zone, by_phase["0-20s"].zone_seconds) == ("A Site", 15.0)
    assert (by_phase["0-20s"].x, by_phase["0-20s"].y) == (6000.0, 0.0)
    assert by_phase["0-20s"].outside_site is False
    assert by_phase["20-40s"].zone == "A Main" and by_phase["20-40s"].outside_site is True
    assert by_phase["40s-plant"].alive_seconds == pytest.approx(5.0)
    assert (by_phase["40s-plant"].x, by_phase["40s-plant"].y) == (4000.0, 0.0)


def test_dead_players_have_no_later_presence() -> None:
    death = Kill(12.0, "a1", "p1", "vandal", None, None)
    r = make_round(((0.0, 4000.0, 0.0),), kills=(death,))
    found = presence(r, "p1", MapGeometry(CALIBRATION))
    assert [p.phase for p in found] == ["0-20s"]
    assert found[0].alive_seconds == pytest.approx(12.0)
    assert position_at(r, "p1", 11.0) == (4000.0, 0.0)
    assert position_at(r, "p1", 13.0) is None

from pathlib import Path

from fakes import event, player, write_feed, write_games_csv

from ophunter.grid_feed import GameRef, feed_path, iter_positions, read_games


def test_reads_valorant_games(tmp_path: Path) -> None:
    write_games_csv(
        tmp_path, [("1000001", "g-1", "testmap", True), ("1000001", "g-2", "other", False)]
    )
    assert read_games(tmp_path) == [
        GameRef("1000001", "g-1", "testmap", True),
        GameRef("1000001", "g-2", "other", False),
    ]


def test_positions_of_living_players_in_selected_games(tmp_path: Path) -> None:
    path = feed_path(tmp_path, "1000001")
    write_feed(
        path,
        [
            [event("g-1", [player("p1", 1.0, 2.0), player("p2", 3.0, 4.0, alive=False)])],
            [event("g-2", [player("p3", 9.0, 9.0)])],
            [{"id": "no-state", "type": "grid-started-feed"}],
        ],
    )
    assert list(iter_positions(path, {"g-1"})) == [(1.0, 2.0)]

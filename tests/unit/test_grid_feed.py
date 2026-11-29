from pathlib import Path

from fakes import event, player, write_feed, write_games_csv

from ophunter.grid_feed import GameRef, feed_path, iter_positions, read_games, read_latest_roster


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


def test_latest_roster_comes_from_the_teams_latest_valid_map(tmp_path: Path) -> None:
    meta = tmp_path / "meta"
    meta.mkdir()
    (meta / "games.csv").write_text(
        "title,series_id,game_id,map,started_at,team1_id,team2_id,session_valid\n"
        "val,1,g-old,lotus,2026-01-01T10:00:00Z,7,8,True\n"
        "val,2,g-new,ascent,2026-03-01T10:00:00Z,9,7,True\n"
        "val,3,g-bad,pearl,2026-04-01T10:00:00Z,7,8,False\n",
        encoding="utf-8",
    )
    (meta / "rosters.csv").write_text(
        "title,game_id,team_id,player_id,player_name,participation_status\n"
        "val,g-old,7,p1,Old,active\n"
        "val,g-new,7,p2,New,active\n"
        "val,g-new,7,p3,Benched,inactive\n"
        "val,g-new,9,p9,Rival,active\n",
        encoding="utf-8",
    )
    latest = read_latest_roster(tmp_path, "7")
    assert latest is not None
    assert (latest.game_id, latest.started_at[:10], latest.players) == (
        "g-new",
        "2026-03-01",
        {"p2": "New"},
    )
    assert read_latest_roster(tmp_path, "404") is None
    assert read_latest_roster(tmp_path / "missing", "7") is None

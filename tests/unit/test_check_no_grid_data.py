import subprocess
from pathlib import Path

import pytest
from check_no_grid_data import (
    MAX_DATA_FILE_BYTES,
    CandidateFile,
    find_violations,
    load_series_ids,
    main,
)

# Invented series IDs: they only need the same shape as GRID's seven-digit IDs.
FAKE_SERIES_IDS = frozenset({"1000001", "1000002"})


def candidate(path: str, content: bytes = b"", size: int | None = None) -> CandidateFile:
    return CandidateFile(path=path, size=len(content) if size is None else size, content=content)


@pytest.mark.parametrize(
    "path",
    [
        "val/events_1000001_grid.jsonl.zst",
        "cache/rounds.jsonl",
        "out/positions.parquet",
        "local.duckdb",
        "notebooks/explore.ipynb",
        "series.csv",
        "fixtures/meta/players.csv",
        "../ophunter-stl-hackathon-2026-grid-starter/README.md",
    ],
)
def test_blocks_data_files_by_path(path: str) -> None:
    assert find_violations([candidate(path)], frozenset()) != []


def test_blocks_large_json_and_csv() -> None:
    big = candidate("web/public/positions.json", size=MAX_DATA_FILE_BYTES + 1)
    assert find_violations([big], frozenset()) != []


def test_blocks_content_with_real_series_ids() -> None:
    leaked = candidate("web/public/summary.json", b'{"series": "1000002", "rounds": 24}')
    [message] = find_violations([leaked], FAKE_SERIES_IDS)
    assert "1000002" in message


def test_allows_code_and_small_config() -> None:
    files = [
        candidate("src/ophunter/config.py", b"TIMEOUT_MS = 1234567\n"),
        candidate("package.json", b'{"name": "ophunter-web"}'),
        candidate("teams.csv", b"team,colour\nAlpha,blue\n"),
    ]
    assert find_violations(files, FAKE_SERIES_IDS) == []


def test_loads_series_ids_from_index(tmp_path: Path) -> None:
    index = tmp_path / "val" / "series.csv"
    index.parent.mkdir()
    index.write_text("series_id,event\n1000001,Invented Cup\n", encoding="utf-8")
    assert load_series_ids(tmp_path) == frozenset({"1000001"})


def test_missing_index_gives_no_ids(tmp_path: Path) -> None:
    assert load_series_ids(tmp_path) == frozenset()


def test_main_rejects_staged_data_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "events.jsonl").write_text('{"seriesId": "1000001"}\n', encoding="utf-8")
    subprocess.run(["git", "-C", str(tmp_path), "add", "events.jsonl"], check=True)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("STL_DATA_DIR", str(tmp_path / "no-data"))
    assert main([]) == 1


def test_main_accepts_clean_staged_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "notes.md").write_text("# Notes\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(tmp_path), "add", "notes.md"], check=True)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("STL_DATA_DIR", str(tmp_path / "no-data"))
    assert main([]) == 0

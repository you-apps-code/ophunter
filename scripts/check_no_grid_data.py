"""Block commits that would add GRID hackathon data, or files derived from it, to the repository.

The GRID data is licensed only for the hackathon and must never be committed. This check runs
from the pre-commit hook (``scripts/hooks/pre-commit``) on the staged files, or on every tracked
file with ``--all`` (for example before making the repository public).

It uses only the standard library so it runs with any Python 3.11+ found on the PATH.
"""

import argparse
import csv
import os
import re
import subprocess
import sys
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

BLOCKED_SUFFIXES = frozenset(
    {".zst", ".jsonl", ".parquet", ".sqlite", ".sqlite3", ".duckdb", ".duckdb.wal", ".ipynb"}
)
META_TABLES = frozenset(
    {"characters.csv", "games.csv", "players.csv", "rosters.csv", "teams.csv", "tournaments.csv"}
)
SIZE_CHECKED_SUFFIXES = frozenset({".json", ".csv"})
MAX_DATA_FILE_BYTES = 200 * 1024
MAX_SCANNED_BYTES = 5 * 1024 * 1024
SERIES_ID_PATTERN = re.compile(rb"(?<!\d)\d{7}(?!\d)")
DEFAULT_DATA_DIR = Path("../ophunter-stl-hackathon-2026-grid-starter")


@dataclass(frozen=True)
class CandidateFile:
    """A file that is about to enter the repository."""

    path: str
    size: int
    content: bytes | None
    """File content, or ``None`` when it is too large to scan."""


def suffix_of(path: str) -> str:
    """Return the lower-case suffix, keeping double suffixes such as ``.duckdb.wal``."""
    name = PurePosixPath(path).name.lower()
    for suffix in BLOCKED_SUFFIXES:
        if name.endswith(suffix):
            return suffix
    return PurePosixPath(name).suffix


def path_violation(path: str) -> str | None:
    """Explain why a path is not allowed, judging only by its name."""
    pure = PurePosixPath(path)
    name = pure.name.lower()
    if suffix_of(path) in BLOCKED_SUFFIXES:
        return f"data file type '{suffix_of(path)}'"
    if name == "series.csv":
        return "copy of the GRID series index"
    if name in META_TABLES and "meta" in (part.lower() for part in pure.parts[:-1]):
        return "copy of a GRID meta/ table"
    if any(part.startswith("stl-hackathon-2026-grid-starter") for part in pure.parts):
        return "file from the GRID data repository"
    if any("ophunter-stl-hackathon-2026-grid-starter" in part for part in pure.parts):
        return "file from the GRID data repository"
    return None


def find_violations(files: Iterable[CandidateFile], series_ids: frozenset[str]) -> list[str]:
    """Return one message per file that must not be committed."""
    messages: list[str] = []
    for file in files:
        reason = path_violation(file.path)
        is_size_checked = suffix_of(file.path) in SIZE_CHECKED_SUFFIXES
        if reason is None and is_size_checked and file.size > MAX_DATA_FILE_BYTES:
            reason = f"large {suffix_of(file.path)} file ({file.size // 1024} KB), likely data"
        if reason is None and file.content is not None and series_ids:
            found = {match.decode() for match in SERIES_ID_PATTERN.findall(file.content)}
            leaked = sorted(found & series_ids)
            if leaked:
                reason = f"contains GRID series IDs ({', '.join(leaked[:3])})"
        if reason is not None:
            messages.append(f"{file.path}: {reason}")
    return messages


def load_series_ids(data_dir: Path) -> frozenset[str]:
    """Read the real series IDs from the local data clone, without copying anything."""
    index = data_dir / "val" / "series.csv"
    if not index.is_file():
        return frozenset()
    with index.open(newline="", encoding="utf-8") as handle:
        return frozenset(row["series_id"] for row in csv.DictReader(handle) if row.get("series_id"))


def _git(args: Sequence[str]) -> bytes:
    return subprocess.run(["git", *args], check=True, capture_output=True).stdout


def _listed_paths(all_files: bool) -> list[str]:
    if all_files:
        raw = _git(["ls-files", "-z"])
    else:
        raw = _git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    return [path for path in raw.decode().split("\0") if path]


def _candidate(path: str, all_files: bool) -> CandidateFile:
    if all_files:
        local = Path(path)
        size = local.stat().st_size if local.exists() else 0
        content = local.read_bytes() if 0 < size <= MAX_SCANNED_BYTES else None
        return CandidateFile(path=path, size=size, content=content)
    size = int(_git(["cat-file", "-s", f":{path}"]).strip())
    content = _git(["show", f":{path}"]) if size <= MAX_SCANNED_BYTES else None
    return CandidateFile(path=path, size=size, content=content)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Block commits that would add GRID data.")
    parser.add_argument(
        "--all", action="store_true", help="check every tracked file instead of the staged ones"
    )
    args = parser.parse_args(argv)

    data_dir = Path(os.environ.get("STL_DATA_DIR", "").strip() or DEFAULT_DATA_DIR)
    series_ids = load_series_ids(data_dir)
    files = [_candidate(path, args.all) for path in _listed_paths(args.all)]
    violations = find_violations(files, series_ids)

    if not series_ids:
        print(
            f"check_no_grid_data: warning: {data_dir / 'val' / 'series.csv'} not found, "
            "so files were not scanned for GRID series IDs.",
            file=sys.stderr,
        )
    if violations:
        print("Blocked: these files look like GRID data or data derived from it.", file=sys.stderr)
        for message in violations:
            print(f"  - {message}", file=sys.stderr)
        print(
            "The GRID data is licensed only for the hackathon and must never be committed.\n"
            "Write derived data to an ignored folder (for example cache/) and unstage these "
            "files with: git restore --staged <file>",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

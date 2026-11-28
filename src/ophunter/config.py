"""Runtime settings, loaded from environment variables."""

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

DATA_DIR_ENV = "STL_DATA_DIR"
DEFAULT_DATA_DIR = Path("../ophunter-stl-hackathon-2026-grid-starter")


@dataclass(frozen=True, slots=True)
class Settings:
    """Settings for one run of OpHunter."""

    data_dir: Path
    """Local clone of the hackathon GRID data repository. It lives outside this project."""


def load_settings(environ: Mapping[str, str] | None = None) -> Settings:
    """Build the settings from ``environ`` (the process environment by default)."""
    env = os.environ if environ is None else environ
    raw = env.get(DATA_DIR_ENV, "").strip()
    return Settings(data_dir=Path(raw) if raw else DEFAULT_DATA_DIR)

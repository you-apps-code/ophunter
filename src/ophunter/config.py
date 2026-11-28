"""Runtime settings, loaded from environment variables."""

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

DATA_DIR_ENV = "STL_DATA_DIR"
DEFAULT_DATA_DIR = Path("../ophunter-stl-hackathon-2026-grid-starter")
CACHE_DIR_ENV = "OPHUNTER_CACHE_DIR"
DEFAULT_CACHE_DIR = Path("cache")


@dataclass(frozen=True, slots=True)
class Settings:
    """Settings for one run of OpHunter."""

    data_dir: Path
    """Local clone of the hackathon GRID data repository. It lives outside this project."""
    cache_dir: Path
    """Derived data and downloaded minimaps. Ignored by git; never committed."""

    @property
    def minimaps_dir(self) -> Path:
        return self.cache_dir / "minimaps"

    @property
    def checks_dir(self) -> Path:
        return self.cache_dir / "checks"


def _path_from(env: Mapping[str, str], name: str, default: Path) -> Path:
    raw = env.get(name, "").strip()
    return Path(raw) if raw else default


def load_settings(environ: Mapping[str, str] | None = None) -> Settings:
    """Build the settings from ``environ`` (the process environment by default)."""
    env = os.environ if environ is None else environ
    return Settings(
        data_dir=_path_from(env, DATA_DIR_ENV, DEFAULT_DATA_DIR),
        cache_dir=_path_from(env, CACHE_DIR_ENV, DEFAULT_CACHE_DIR),
    )

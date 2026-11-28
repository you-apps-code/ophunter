from pathlib import Path

from ophunter.config import DEFAULT_CACHE_DIR, DEFAULT_DATA_DIR, load_settings


def test_defaults() -> None:
    settings = load_settings({})
    assert settings.data_dir == DEFAULT_DATA_DIR
    assert settings.cache_dir == DEFAULT_CACHE_DIR
    assert settings.minimaps_dir == DEFAULT_CACHE_DIR / "minimaps"


def test_paths_come_from_environment() -> None:
    settings = load_settings({"STL_DATA_DIR": "/data/grid", "OPHUNTER_CACHE_DIR": "/tmp/oph"})
    assert settings.data_dir == Path("/data/grid")
    assert settings.cache_dir == Path("/tmp/oph")


def test_blank_values_fall_back_to_defaults() -> None:
    settings = load_settings({"STL_DATA_DIR": "  ", "OPHUNTER_CACHE_DIR": ""})
    assert settings.data_dir == DEFAULT_DATA_DIR
    assert settings.cache_dir == DEFAULT_CACHE_DIR

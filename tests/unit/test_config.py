from pathlib import Path

from ophunter.config import DEFAULT_DATA_DIR, load_settings


def test_data_dir_defaults_to_sibling_clone() -> None:
    assert load_settings({}).data_dir == DEFAULT_DATA_DIR


def test_data_dir_comes_from_environment() -> None:
    settings = load_settings({"STL_DATA_DIR": "/data/grid"})
    assert settings.data_dir == Path("/data/grid")


def test_blank_data_dir_falls_back_to_default() -> None:
    assert load_settings({"STL_DATA_DIR": "  "}).data_dir == DEFAULT_DATA_DIR

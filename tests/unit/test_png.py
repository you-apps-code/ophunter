from pathlib import Path

import pytest
from fakes import write_rgba_png

from ophunter.png import PngError, read_alpha


def test_reads_alpha_through_every_filter_type(tmp_path: Path) -> None:
    rows = [[(r * 7 + c * 13) % 256 for c in range(6)] for r in range(10)]
    path = tmp_path / "mask.png"
    write_rgba_png(path, rows)
    mask = read_alpha(path)
    assert (mask.width, mask.height) == (6, 10)
    assert [[mask.at(c, r) for c in range(6)] for r in range(10)] == rows


def test_outside_the_image_is_transparent(tmp_path: Path) -> None:
    path = tmp_path / "mask.png"
    write_rgba_png(path, [[255, 255], [255, 255]])
    mask = read_alpha(path)
    assert mask.at(-1, 0) == 0
    assert mask.at(2, 0) == 0


def test_rejects_files_that_are_not_png(tmp_path: Path) -> None:
    path = tmp_path / "not.png"
    path.write_bytes(b"GIF89a")
    with pytest.raises(PngError):
        read_alpha(path)

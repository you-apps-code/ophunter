"""Minimal PNG reading with the standard library: just enough to get a minimap's alpha channel."""

import struct
import zlib
from dataclasses import dataclass
from pathlib import Path

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
# Bytes per pixel for 8-bit images, by PNG colour type.
_BYTES_PER_PIXEL = {0: 1, 2: 3, 4: 2, 6: 4}
_ALPHA_OFFSET = {4: 1, 6: 3}


class PngError(ValueError):
    """The file is not a PNG this reader supports."""


@dataclass(frozen=True, slots=True)
class AlphaMask:
    """Alpha value (0-255) of every pixel, row by row from the top-left corner."""

    width: int
    height: int
    alpha: bytes

    def at(self, u: int, v: int) -> int:
        """Alpha at column ``u`` and row ``v``; 0 outside the image."""
        if 0 <= u < self.width and 0 <= v < self.height:
            return self.alpha[v * self.width + u]
        return 0


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    return b if pb <= pc else c


def _unfilter(data: bytes, width: int, height: int, bpp: int) -> bytearray:
    stride = width * bpp
    out = bytearray(stride * height)
    prev = bytearray(stride)
    pos = 0
    for row in range(height):
        kind = data[pos]
        line = bytearray(data[pos + 1 : pos + 1 + stride])
        pos += 1 + stride
        for i in range(stride):
            left = line[i - bpp] if i >= bpp else 0
            up = prev[i]
            up_left = prev[i - bpp] if i >= bpp else 0
            if kind == 1:
                line[i] = (line[i] + left) & 0xFF
            elif kind == 2:
                line[i] = (line[i] + up) & 0xFF
            elif kind == 3:
                line[i] = (line[i] + (left + up) // 2) & 0xFF
            elif kind == 4:
                line[i] = (line[i] + _paeth(left, up, up_left)) & 0xFF
            elif kind != 0:
                raise PngError(f"unknown filter type {kind}")
        out[row * stride : (row + 1) * stride] = line
        prev = line
    return out


def read_alpha(path: Path) -> AlphaMask:
    """Read the alpha channel of an 8-bit, non-interlaced PNG (fully opaque if it has none)."""
    raw = path.read_bytes()
    if not raw.startswith(PNG_SIGNATURE):
        raise PngError(f"{path} is not a PNG file")
    pos = len(PNG_SIGNATURE)
    header: tuple[int, ...] | None = None
    idat = bytearray()
    while pos < len(raw):
        (length,) = struct.unpack(">I", raw[pos : pos + 4])
        tag = raw[pos + 4 : pos + 8]
        body = raw[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if tag == b"IHDR":
            header = struct.unpack(">IIBBBBB", body)
        elif tag == b"IDAT":
            idat += body
        elif tag == b"IEND":
            break
    if header is None:
        raise PngError(f"{path} has no IHDR chunk")
    width, height, bit_depth, colour_type, _, _, interlace = header
    if bit_depth != 8 or interlace != 0 or colour_type not in _BYTES_PER_PIXEL:
        raise PngError(
            f"unsupported PNG (bit depth {bit_depth}, colour type {colour_type}, "
            f"interlace {interlace})"
        )
    bpp = _BYTES_PER_PIXEL[colour_type]
    pixels = _unfilter(zlib.decompress(bytes(idat)), width, height, bpp)
    if colour_type not in _ALPHA_OFFSET:
        return AlphaMask(width, height, bytes([255]) * (width * height))
    offset = _ALPHA_OFFSET[colour_type]
    return AlphaMask(width, height, bytes(pixels[offset::bpp]))

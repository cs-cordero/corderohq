"""Tests for the patient list and the image step before Claude."""

import io
import struct
import zlib

import pytest
from PIL import Image

from corderohq.hsa.fields import parse_patients
from corderohq.hsa.images import check_image_pixels, prepare_image_for_claude
from corderohq.hsa.limits import ReceiptLimitError


class TestParsePatients:
    def test_names_become_capitals_and_unknown_comes_last(self) -> None:
        assert parse_patients(" alex, Sam ,,UNKNOWN,alex") == ("ALEX", "SAM", "UNKNOWN")

    @pytest.mark.parametrize("raw", ["", " , ", "UNKNOWN"])
    def test_a_list_with_no_patient_is_an_error(self, raw: str) -> None:
        with pytest.raises(ValueError):
            parse_patients(raw)


def _image(size: tuple[int, int], fmt: str, mode: str = "RGB") -> bytes:
    out = io.BytesIO()
    Image.new(mode, size, "white").save(out, fmt)
    return out.getvalue()


class TestPrepareImage:
    def test_a_small_image_goes_unchanged(self) -> None:
        data = _image((800, 600), "JPEG")
        assert prepare_image_for_claude(data, "image/jpeg") == (data, "image/jpeg")

    def test_a_large_jpeg_becomes_a_smaller_jpeg(self) -> None:
        data, content_type = prepare_image_for_claude(_image((4000, 3000), "JPEG"), "image/jpeg")
        assert content_type == "image/jpeg"
        with Image.open(io.BytesIO(data)) as img:
            assert img.format == "JPEG"
            assert img.size == (1568, 1176)

    def test_a_large_gif_becomes_a_png(self) -> None:
        data, content_type = prepare_image_for_claude(_image((3000, 2000), "GIF", mode="P"), "image/gif")
        assert content_type == "image/png"
        with Image.open(io.BytesIO(data)) as img:
            assert img.format == "PNG"
            assert max(img.size) == 1568

    def test_a_large_png_with_alpha_stays_a_png(self) -> None:
        data, content_type = prepare_image_for_claude(_image((2000, 4000), "PNG", mode="RGBA"), "image/png")
        assert content_type == "image/png"
        with Image.open(io.BytesIO(data)) as img:
            assert img.size == (784, 1568)


def _png_with_size(width: int, height: int) -> bytes:
    """Return a small PNG that says it has this size. It holds almost no pixels, as a harmful file does."""

    def chunk(name: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(b"0")) + chunk(b"IEND", b"")


def test_check_image_pixels_accepts_a_phone_photo() -> None:
    data = _png_with_size(8064, 6048)
    with Image.open(io.BytesIO(data)) as img:
        assert img.size == (8064, 6048)
    check_image_pixels("photo.png", data)


@pytest.mark.parametrize(("width", "height"), [(8000, 7000), (60000, 60000)])
@pytest.mark.filterwarnings("ignore::PIL.Image.DecompressionBombWarning")
def test_check_image_pixels_refuses_a_very_large_image(width: int, height: int) -> None:
    with pytest.raises(ReceiptLimitError, match="50 megapixels"):
        check_image_pixels("bomb.png", _png_with_size(width, height))


def test_check_image_pixels_leaves_a_damaged_file_to_the_next_step() -> None:
    check_image_pixels("damaged.png", b"not an image")

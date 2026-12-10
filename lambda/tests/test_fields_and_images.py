"""Tests for the patient list and the image step before Claude."""

import io

import pytest
from PIL import Image

from corderohq.archiver.fields import parse_patients
from corderohq.archiver.images import prepare_image_for_claude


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

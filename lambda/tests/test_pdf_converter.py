"""Tests for pdf module."""

import os
import subprocess
from unittest.mock import MagicMock, patch

import pytest

from corderohq.hsa.pdf import convert_to_pdfa, get_page_count


def _successful_run() -> MagicMock:
    result = MagicMock()
    result.returncode = 0
    return result


@patch("corderohq.hsa.pdf.subprocess.run", return_value=_successful_run())
def test_pdf_input_skips_pillow(mock_run: MagicMock, tmp_path: MagicMock) -> None:
    output_pdf = b"converted-pdf-output"

    with (
        patch("corderohq.hsa.pdf.Image") as mock_image_mod,
        patch("pathlib.Path.read_bytes", return_value=output_pdf),
        patch("pathlib.Path.write_bytes"),
    ):
        result = convert_to_pdfa(b"pdf-input", "application/pdf")

    mock_image_mod.open.assert_not_called()
    mock_run.assert_called_once()
    assert result == output_pdf


@patch("corderohq.hsa.pdf.subprocess.run", return_value=_successful_run())
@patch("corderohq.hsa.pdf.Image")
def test_jpeg_input_uses_pillow_then_ghostscript(mock_image_mod: MagicMock, mock_run: MagicMock) -> None:
    mock_img = MagicMock()
    mock_image_mod.open.return_value = mock_img
    output_pdf = b"converted-pdf-output"

    with (
        patch("pathlib.Path.read_bytes", return_value=output_pdf),
        patch("pathlib.Path.write_bytes"),
    ):
        result = convert_to_pdfa(b"jpeg-data", "image/jpeg")

    mock_image_mod.open.assert_called_once()
    mock_img.save.assert_called_once()
    save_args = mock_img.save.call_args
    assert save_args[0][1] == "PDF"
    mock_run.assert_called_once()
    assert result == output_pdf


@patch("corderohq.hsa.pdf.subprocess.run", return_value=_successful_run())
def test_ghostscript_called_with_correct_args(mock_run: MagicMock) -> None:
    with (
        patch("pathlib.Path.read_bytes", return_value=b"output"),
        patch("pathlib.Path.write_bytes"),
    ):
        convert_to_pdfa(b"pdf-input", "application/pdf")

    gs_args = mock_run.call_args[0][0]
    assert "-dPDFA=2" in gs_args
    assert "-dBATCH" in gs_args
    assert "-dNOPAUSE" in gs_args
    assert "-sDEVICE=pdfwrite" in gs_args
    assert mock_run.call_args[1]["capture_output"] is True


@patch("corderohq.hsa.pdf.subprocess.run", return_value=_successful_run())
def test_ghostscript_library_path_stays_in_the_subprocess(mock_run: MagicMock) -> None:
    # The Lambda process must keep the runtime OpenSSL. Only Ghostscript gets the
    # bundled libraries, so the Python `ssl` module still imports.
    with (
        patch("pathlib.Path.read_bytes", return_value=b"output"),
        patch("pathlib.Path.write_bytes"),
    ):
        convert_to_pdfa(b"pdf-input", "application/pdf")

    gs_env = mock_run.call_args[1]["env"]
    assert gs_env["LD_LIBRARY_PATH"] == "/var/task/lib"
    assert gs_env["GS_LIB"] == "/var/task/share/Resource/Init:/var/task/share/lib"
    assert gs_env["PATH"] == os.environ["PATH"]


@patch("corderohq.hsa.pdf.subprocess.run", return_value=_successful_run())
@patch("corderohq.hsa.pdf.Image")
def test_png_input_uses_pillow(mock_image_mod: MagicMock, mock_run: MagicMock) -> None:
    mock_image_mod.open.return_value = MagicMock()

    with (
        patch("pathlib.Path.read_bytes", return_value=b"output"),
        patch("pathlib.Path.write_bytes"),
    ):
        convert_to_pdfa(b"png-data", "image/png")

    mock_image_mod.open.assert_called_once()


@patch("corderohq.hsa.pdf.subprocess.run")
def test_ghostscript_failure_raises_with_stderr(mock_run: MagicMock) -> None:
    mock_result = MagicMock()
    mock_result.returncode = 1
    mock_result.stdout = b""
    mock_result.stderr = b"Error: something went wrong"
    mock_run.return_value = mock_result

    with (
        patch("pathlib.Path.write_bytes"),
        pytest.raises(RuntimeError, match="something went wrong"),
    ):
        convert_to_pdfa(b"pdf-input", "application/pdf")


def test_each_ghostscript_step_has_a_time_limit() -> None:
    timeout = subprocess.TimeoutExpired("gs", 60)
    with patch("corderohq.hsa.pdf.subprocess.run", side_effect=timeout) as mock_run:
        with pytest.raises(subprocess.TimeoutExpired):
            convert_to_pdfa(b"pdf", "application/pdf")
        with pytest.raises(subprocess.TimeoutExpired):
            get_page_count(b"pdf")
    assert [call[1]["timeout"] for call in mock_run.call_args_list] == [60, 60]


def test_the_page_count_lets_ghostscript_read_only_its_own_folder() -> None:
    result = MagicMock(returncode=0, stdout=b"3\n")
    with patch("corderohq.hsa.pdf.subprocess.run", return_value=result) as mock_run:
        assert get_page_count(b"pdf") == 3
    args = mock_run.call_args[0][0]
    assert "-dSAFER" in args
    assert "-dNOSAFER" not in args

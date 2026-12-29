"""Tests for the safe download of the images of an email."""

import io
import socket
from collections.abc import Iterator
from unittest.mock import MagicMock, patch

import pytest
from PIL import Image

from corderohq.hsa.remote_images import _MAX_IMAGE_BYTES, download_images

_URL = "https://images.example/logo.png"


def _png() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (4, 4), "teal").save(out, "PNG")
    return out.getvalue()


def _response(data: bytes = b"", status: int = 200, location: str | None = None) -> MagicMock:
    response = MagicMock(status=status)
    response.getheader.return_value = location
    response.read1.side_effect = [data, b""]
    return response


@pytest.fixture
def lookup() -> Iterator[MagicMock]:
    with patch("corderohq.hsa.remote_images.socket.getaddrinfo") as mock:
        mock.return_value = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        yield mock


@pytest.fixture
def connection() -> Iterator[MagicMock]:
    with patch("corderohq.hsa.remote_images._PinnedConnection") as mock:
        mock.return_value.getresponse.return_value = _response(_png())
        yield mock


def test_downloads_an_image(lookup: MagicMock, connection: MagicMock) -> None:
    images = download_images([_URL, _URL])
    assert images[_URL].content_type == "image/png"
    assert images[_URL].data == _png()
    connection.assert_called_once()
    assert connection.call_args[0][:2] == ("images.example", "93.184.216.34")


def test_no_urls_makes_no_request(lookup: MagicMock, connection: MagicMock) -> None:
    assert download_images([]) == {}
    lookup.assert_not_called()


@pytest.mark.parametrize(
    "url",
    [
        "http://images.example/a.png",
        "file:///proc/self/environ",
        "https://user:secret@images.example/a.png",
        "https://images.example:9001/a.png",
        "https:///a.png",
    ],
)
def test_refuses_a_url_that_is_not_plain_https(lookup: MagicMock, connection: MagicMock, url: str) -> None:
    assert download_images([url]) == {}
    connection.assert_not_called()


@pytest.mark.parametrize("address", ["127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.1", "0.0.0.0", "224.0.0.1"])
def test_refuses_a_host_with_a_private_address(lookup: MagicMock, connection: MagicMock, address: str) -> None:
    lookup.return_value.append((socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 443)))
    assert download_images([_URL]) == {}
    connection.assert_not_called()


def test_checks_the_address_again_after_a_redirect(lookup: MagicMock, connection: MagicMock) -> None:
    public = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
    private = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))]
    lookup.side_effect = [public, private]
    connection.return_value.getresponse.return_value = _response(status=302, location="https://inside.example/")
    assert download_images([_URL]) == {}
    connection.assert_called_once()


def test_follows_a_relative_redirect(lookup: MagicMock, connection: MagicMock) -> None:
    connection.return_value.getresponse.side_effect = [_response(status=302, location="/b.png?c=1"), _response(_png())]
    assert _URL in download_images([_URL])
    assert connection.return_value.request.call_args[0] == ("GET", "/b.png?c=1")


def test_stops_after_too_many_redirects(lookup: MagicMock, connection: MagicMock) -> None:
    connection.return_value.getresponse.return_value = _response(status=302, location=_URL)
    assert download_images([_URL]) == {}
    assert connection.call_count == 4


@pytest.mark.parametrize(
    "response",
    [_response(b"<html>not an image</html>"), _response(b"x" * (_MAX_IMAGE_BYTES + 1)), _response(status=404)],
)
def test_a_bad_response_gives_no_image(lookup: MagicMock, connection: MagicMock, response: MagicMock) -> None:
    connection.return_value.getresponse.return_value = response
    assert download_images([_URL]) == {}


def test_one_failure_does_not_stop_the_others(lookup: MagicMock, connection: MagicMock) -> None:
    assert list(download_images(["http://bad.example/a.png", _URL])) == [_URL]

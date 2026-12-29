from __future__ import annotations

import http.client
import io
import ipaddress
import logging
import socket
import ssl
import time
from concurrent.futures import ThreadPoolExecutor, wait
from urllib.parse import urljoin, urlsplit

from PIL import Image

from corderohq.aws.ses import Attachment

_LOGGER = logging.getLogger(__name__)

_HTTPS_PORT = 443
_MAX_IMAGES = 40
_MAX_IMAGE_BYTES = 5 * 1024 * 1024
_MAX_IMAGE_PIXELS = 40_000_000
_MAX_REDIRECTS = 3
_CONNECT_TIMEOUT_SECONDS = 5.0
_TOTAL_SECONDS = 20.0
_WORKERS = 8
_CHUNK_BYTES = 64 * 1024
_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
_CONTENT_TYPES = {"PNG": "image/png", "JPEG": "image/jpeg", "GIF": "image/gif", "WEBP": "image/webp"}


class UnsafeUrlError(ValueError):
    """The URL does not point to a public https server."""


class _PinnedConnection(http.client.HTTPSConnection):
    """An https connection to an address that passed the public address check.

    A second DNS lookup could return a private address, so the connection goes to the checked address. TLS still
    checks the certificate against the name of the host.
    """

    def __init__(self, host: str, address: str, timeout: float) -> None:
        self._context = ssl.create_default_context()
        super().__init__(host, _HTTPS_PORT, timeout=timeout, context=self._context)
        self._address = address

    def connect(self) -> None:
        raw = socket.create_connection((self._address, _HTTPS_PORT), self.timeout)
        self.sock = self._context.wrap_socket(raw, server_hostname=self.host)


def download_images(urls: list[str]) -> dict[str, Attachment]:
    """Download the images of an email. Return the ones that arrived, by URL.

    An image that fails is absent from the result. All the downloads together stop after a fixed time.
    """

    unique = list(dict.fromkeys(urls))[:_MAX_IMAGES]
    if not unique:
        return {}

    deadline = time.monotonic() + _TOTAL_SECONDS
    pool = ThreadPoolExecutor(max_workers=_WORKERS)
    futures = {pool.submit(_download, url, deadline): url for url in unique}
    done, _ = wait(futures, timeout=_TOTAL_SECONDS)
    pool.shutdown(wait=False, cancel_futures=True)

    images: dict[str, Attachment] = {}
    for future in done:
        error = future.exception()
        if error is None:
            images[futures[future]] = future.result()
        else:
            # The path of an image URL can identify the reader, so the log gets the host only.
            _LOGGER.warning("No image from %s: %s", _host(futures[future]), type(error).__name__)
    _LOGGER.info("Downloaded %d of %d images", len(images), len(unique))
    return images


def _download(url: str, deadline: float) -> Attachment:
    for _ in range(_MAX_REDIRECTS + 1):
        host, address, target = _check_url(url)
        connection = _PinnedConnection(host, address, min(_CONNECT_TIMEOUT_SECONDS, _seconds_left(deadline)))
        try:
            connection.request("GET", target, headers={"User-Agent": "Mozilla/5.0", "Accept": "image/*"})
            response = connection.getresponse()
            if response.status in _REDIRECT_STATUSES:
                url = urljoin(url, response.getheader("Location") or "")
                continue
            if response.status != http.client.OK:
                raise ValueError(f"The server returned the status {response.status}")
            data = _read(response, deadline)
            return Attachment(filename="image", content_type=_image_type(data), data=data)
        finally:
            connection.close()
    raise ValueError("The URL redirects too many times")


def _check_url(url: str) -> tuple[str, str, str]:
    """Return the host, one public IPv4 address of the host, and the path with the query."""

    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.port not in (None, _HTTPS_PORT):
        raise UnsafeUrlError("The URL is not a plain https URL")

    found = socket.getaddrinfo(parts.hostname, _HTTPS_PORT, family=socket.AF_INET, type=socket.SOCK_STREAM)
    addresses = [str(entry[4][0]) for entry in found]
    if not addresses or not all(_is_public(address) for address in addresses):
        raise UnsafeUrlError("The host does not have a public address")

    target = parts.path or "/"
    return parts.hostname, addresses[0], f"{target}?{parts.query}" if parts.query else target


def _is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    return ip.is_global and not ip.is_multicast


def _read(response: http.client.HTTPResponse, deadline: float) -> bytes:
    data = bytearray()
    while chunk := response.read1(_CHUNK_BYTES):
        data += chunk
        if len(data) > _MAX_IMAGE_BYTES:
            raise ValueError("The image is too large")
        _seconds_left(deadline)
    return bytes(data)


def _seconds_left(deadline: float) -> float:
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError("The time for the downloads is over")
    return left


def _image_type(data: bytes) -> str:
    """Return the content type from the bytes themselves, because the header of the server can be wrong."""

    with Image.open(io.BytesIO(data), formats=list(_CONTENT_TYPES)) as image:
        if image.width * image.height > _MAX_IMAGE_PIXELS:
            raise ValueError("The image has too many pixels")
        return _CONTENT_TYPES[str(image.format)]


def _host(url: str) -> str:
    try:
        return urlsplit(url).hostname or "an unknown host"
    except ValueError:
        return "an unknown host"

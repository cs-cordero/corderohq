import logging
import urllib.request
from typing import Any

from playwright.sync_api import Page, Route, sync_playwright  # ty: ignore[import-not-found]

_LOGGER = logging.getLogger(__name__)
_LOGGER.setLevel(logging.INFO)

_S3_TIMEOUT_SECONDS = 15
_RENDER_TIMEOUT_MS = 30_000

# Lambda gives Chromium no user namespaces and no /dev/shm, so its own sandbox cannot start. The function has no
# permission on any AWS resource, and the page gets no JavaScript and no network.
# The zygote is the process that Chromium copies to start each page process. Lambda blocks a step of the zygote, and the
# page process then crashes. Docker permits that step, so a local container does not show the crash. Without the zygote,
# Chromium starts each page process directly.
_CHROMIUM_ARGS = ["--no-sandbox", "--no-zygote", "--disable-gpu", "--disable-dev-shm-usage"]

# The width of a Letter page in CSS pixels, without the two margins of 0.5 inch.
_PAGE_WIDTH = 720
_MARGIN = "0.5in"

# Chromium accepts no smaller scale than 0.1. Text below half size is hard to read, so a page that is still too wide
# at this scale loses its right edge.
_MIN_SCALE = 0.5

# A phone photo can be 3000 pixels wide, and no permitted scale fits that. This code makes such an image as wide as
# the page. It changes no other image, because a rule for all images would also stretch the small spacer images.
_SHRINK_WIDE_IMAGES = """
(pageWidth) => {
    for (const image of document.images) {
        if (image.getBoundingClientRect().width > pageWidth) {
            image.style.setProperty("width", `${pageWidth}px`, "important");
            image.style.setProperty("min-width", "0", "important");
            image.style.setProperty("height", "auto", "important");
        }
    }
}
"""


def render(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Read an HTML document from `html_url`, and write it as a PDF to `pdf_url`.

    Both URLs are presigned S3 URLs, so this function needs no S3 permission of its own.
    """

    html = _read(event["html_url"])
    pdf = _to_pdf(html)
    _write(event["pdf_url"], pdf)
    _LOGGER.info("Rendered %d characters of HTML to a PDF of %d bytes", len(html), len(pdf))
    return {"pdf_bytes": len(pdf)}


def _to_pdf(html: str) -> bytes:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=_CHROMIUM_ARGS)
        try:
            context = browser.new_context(
                java_script_enabled=False, offline=True, viewport={"width": _PAGE_WIDTH, "height": 960}
            )
            page = context.new_page()
            page.set_default_timeout(_RENDER_TIMEOUT_MS)
            page.route("**/*", _refuse)
            # An email has the styles of a screen, and not of a printer.
            page.emulate_media(media="screen")
            page.set_content(html, wait_until="load")
            page.evaluate(_SHRINK_WIDE_IMAGES, _PAGE_WIDTH)
            return page.pdf(
                format="Letter",
                print_background=True,
                scale=_scale(page),
                margin={"top": _MARGIN, "right": _MARGIN, "bottom": _MARGIN, "left": _MARGIN},
            )
        finally:
            browser.close()


def _refuse(route: Route) -> None:
    _LOGGER.info("Refused a network request of the page")
    route.abort()


def _scale(page: Page) -> float:
    """Return the scale that makes a wide email fit the width of the paper."""

    width = page.evaluate("document.documentElement.scrollWidth")
    return max(_MIN_SCALE, min(1.0, _PAGE_WIDTH / width))


def _read(url: str) -> str:
    _check_https(url)
    with urllib.request.urlopen(url, timeout=_S3_TIMEOUT_SECONDS) as response:
        return response.read().decode("utf-8")


def _write(url: str, pdf: bytes) -> None:
    _check_https(url)
    # The presigned URL signs this Content-Type, so S3 refuses another one.
    request = urllib.request.Request(url, data=pdf, method="PUT", headers={"Content-Type": "application/pdf"})
    with urllib.request.urlopen(request, timeout=_S3_TIMEOUT_SECONDS):
        pass


def _check_https(url: str) -> None:
    if not url.startswith("https://"):
        raise ValueError("The URL must start with https://")

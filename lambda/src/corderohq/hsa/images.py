"""Prepare a receipt image for Claude."""

from __future__ import annotations

import io

from PIL import Image, ImageOps, UnidentifiedImageError

from corderohq.hsa.limits import MAX_IMAGE_PIXELS, ReceiptLimitError

# Claude scales a larger image down to about this size on its long edge anyway. A smaller copy
# therefore loses nothing that Claude reads, and it keeps the request well under the size limit
# of the Claude API for one image.
_CLAUDE_LONG_EDGE = 1568

_PIL_FORMAT = {
    "image/jpeg": "JPEG",
    "image/png": "PNG",
    "image/gif": "PNG",
    "image/webp": "PNG",
}


def check_image_pixels(filename: str, data: bytes) -> None:
    """Raise `ReceiptLimitError` if an image has too many pixels.

    This reads only the header of the file, so a very large image uses no memory here.
    """

    try:
        with Image.open(io.BytesIO(data)) as img:
            width, height = img.size
    except Image.DecompressionBombError:
        raise ReceiptLimitError(_too_many_pixels(filename)) from None
    except UnidentifiedImageError:
        # The file is not a valid image. The next step that opens it reports the failure.
        return
    if width * height > MAX_IMAGE_PIXELS:
        raise ReceiptLimitError(_too_many_pixels(filename))


def _too_many_pixels(filename: str) -> str:
    return f"'{filename}' has too many pixels. The app accepts at most {MAX_IMAGE_PIXELS // 1_000_000} megapixels."


def prepare_image_for_claude(data: bytes, content_type: str) -> tuple[bytes, str]:
    """Return the image to send to Claude, and its content type.

    An image that fits in the size that Claude uses goes unchanged. A larger image gets a smaller
    copy: JPEG stays JPEG, and every other type becomes PNG. The stored PDF/A always uses the
    original file, so the archive keeps the full quality.
    """
    with Image.open(io.BytesIO(data)) as img:
        if max(img.size) <= _CLAUDE_LONG_EDGE:
            return data, content_type

        # A phone photo often keeps its rotation in EXIF only. Apply it before the resize.
        copy = ImageOps.exif_transpose(img)
        copy.thumbnail((_CLAUDE_LONG_EDGE, _CLAUDE_LONG_EDGE))

    pil_format = _PIL_FORMAT.get(content_type, "PNG")
    if pil_format == "JPEG" and copy.mode not in ("RGB", "L"):
        copy = copy.convert("RGB")

    out = io.BytesIO()
    if pil_format == "JPEG":
        copy.save(out, "JPEG", quality=90)
        return out.getvalue(), "image/jpeg"
    copy.save(out, "PNG")
    return out.getvalue(), "image/png"

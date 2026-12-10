"""Prepare a receipt image for Claude."""

from __future__ import annotations

import io

from PIL import Image, ImageOps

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

from __future__ import annotations

import base64
import html
import re
from collections.abc import Callable
from html.parser import HTMLParser
from urllib.parse import unquote, urlsplit

from corderohq.aws.ses import Attachment, ParsedEmail
from corderohq.hsa.remote_images import download_images

# These elements load a page, run code, or change how the page loads. Their content is not text of the receipt.
_REMOVED_WITH_CONTENT = frozenset({"script", "title", "iframe"})

# These tags go, and the content between them stays. The document around the body has its own html, head, and body.
_REMOVED_TAGS = frozenset({"html", "head", "base", "link", "meta", "object", "embed", "frame", "frameset"})

_CSS_URL_PATTERN = re.compile(r"""url\(\s*(['"]?)(.*?)\1\s*\)""", re.IGNORECASE)
_HIDDEN_PATTERN = re.compile(r"display\s*:\s*none", re.IGNORECASE)
_TINY_SIZE_PATTERN = re.compile(r"^\s*[01](?:px)?\s*$", re.IGNORECASE)

# The mark that a mail client puts before the subject of a forward. "Fwd: Re: Bill" becomes "Re: Bill".
_FORWARD_PREFIX_PATTERN = re.compile(r"^\s*(?:fwd?\s*:\s*)+", re.IGNORECASE)

_DOCUMENT = """\
<!doctype html>
<html><head><meta charset="utf-8"></head>
<body style="font-family: Arial, sans-serif">{subject}{body}</body></html>
"""
_SUBJECT = (
    '<div style="font: bold 16px Arial, sans-serif; color: #000; background: #fff; border-bottom: 1px solid #888; '
    'padding-bottom: 8px; margin-bottom: 16px">{subject}</div>\n'
)
_PLAIN_TEXT = '<div style="white-space: pre-wrap; overflow-wrap: anywhere">{text}</div>'
_MISSING_IMAGE = (
    '<span style="display: inline-block; border: 1px dashed #888; padding: 8px; '
    'font: 12px Arial, sans-serif; color: #555; background: #fff">Image not available: {name}</span>'
)

_Attributes = list[tuple[str, str | None]]


def build_email_document(parsed: ParsedEmail) -> str | None:
    """Return the body of an email as one HTML document that needs no network. Return None for an empty body.

    Each image goes into the document as data. A box with a label takes the place of an image that is not available,
    so a reader can see that the image is absent and that the page is not broken.
    """

    inline = {attachment.content_id: attachment for attachment in parsed.attachments if attachment.inline}

    remote_urls: list[str] = []

    def record(url: str) -> Attachment | None:
        remote_urls.append(url)
        return None

    # The first pass finds the URLs. The second pass has the images.
    _, has_content = _rewrite(parsed, inline, record)
    if not has_content:
        return None
    images = download_images(remote_urls)
    body, _ = _rewrite(parsed, inline, images.get)
    return _DOCUMENT.format(subject=_subject_line(parsed), body=body)


def _subject_line(parsed: ParsedEmail) -> str:
    """Return the markup of the original subject, or an empty string if the body already shows it.

    Some mail clients copy the subject of the original email into the body of a forward, and others do not. The Proton
    web app does, and the Proton phone app does not.
    """

    subject = " ".join(_FORWARD_PREFIX_PATTERN.sub("", parsed.subject).split())
    body = " ".join(parsed.body.split())
    if not subject or f"subject: {subject}".lower() in body.lower():
        return ""
    return _SUBJECT.format(subject=html.escape(subject))


def _rewrite(
    parsed: ParsedEmail, inline: dict[str, Attachment], get_remote: Callable[[str], Attachment | None]
) -> tuple[str, bool]:
    """Return the new markup, and True if the body shows some text or an image."""

    pieces: list[str] = []
    has_content = False
    for part in parsed.body_parts:
        if part.is_html:
            rewriter = _Rewriter(inline, get_remote)
            rewriter.feed(part.text)
            rewriter.close()
            pieces.append(f"<div>{''.join(rewriter.output)}</div>")
            has_content = has_content or rewriter.has_content
        else:
            pieces.append(_PLAIN_TEXT.format(text=html.escape(part.text)))
            has_content = has_content or bool(part.text.strip())
    return "\n".join(pieces), has_content


class _Rewriter(HTMLParser):
    """Copy the markup of an email, without the elements that load something, and with each image as data."""

    def __init__(self, inline: dict[str, Attachment], get_remote: Callable[[str], Attachment | None]) -> None:
        super().__init__(convert_charrefs=False)
        self.output: list[str] = []
        self.has_content = False
        self._inline = inline
        self._get_remote = get_remote
        self._removed: str | None = None
        self._in_style = False

    def handle_starttag(self, tag: str, attrs: _Attributes) -> None:
        if self._removed:
            return
        if tag in _REMOVED_WITH_CONTENT:
            self._removed = tag
            return
        self._write_tag(tag, attrs)
        self._in_style = tag == "style"

    def handle_startendtag(self, tag: str, attrs: _Attributes) -> None:
        if not self._removed and tag not in _REMOVED_WITH_CONTENT:
            self._write_tag(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        if self._removed:
            if tag == self._removed:
                self._removed = None
            return
        self._in_style = False
        if tag not in _REMOVED_TAGS:
            self.output.append(f"</{'div' if tag == 'body' else tag}>")

    def handle_data(self, data: str) -> None:
        if self._removed:
            return
        self.output.append(data)
        if not self._in_style and data.strip():
            self.has_content = True

    def handle_entityref(self, name: str) -> None:
        self._write_reference(f"&{name};")

    def handle_charref(self, name: str) -> None:
        self._write_reference(f"&#{name};")

    def _write_reference(self, reference: str) -> None:
        if self._removed:
            return
        self.output.append(reference)
        if html.unescape(reference).strip():
            self.has_content = True

    def _write_tag(self, tag: str, attrs: _Attributes) -> None:
        if tag in _REMOVED_TAGS:
            return
        if tag == "img":
            self._write_image(attrs)
            return

        new_attrs: _Attributes = []
        for name, value in attrs:
            if name == "style" and value:
                new_attrs.append((name, _CSS_URL_PATTERN.sub(self._css_url, value)))
            elif name == "background" and value:
                source = self._data_url(value)
                if source:
                    new_attrs.append((name, source))
            else:
                new_attrs.append((name, value))

        # A body tag cannot be inside the body of the new document. Its color must stay, because an email can have
        # white text on a dark body.
        if tag == "body":
            tag = "div"
            color = dict(attrs).get("bgcolor")
            if color:
                style = dict(new_attrs).get("style") or ""
                new_attrs = [(name, value) for name, value in new_attrs if name not in ("style", "bgcolor")]
                new_attrs.append(("style", f"background-color: {color}; {style}"))
        self.output.append(_tag(tag, new_attrs))

    def _write_image(self, attrs: _Attributes) -> None:
        values = dict(attrs)
        if _is_invisible(values):
            return
        self.has_content = True
        source = self._data_url(values.get("src") or "")
        if source is None:
            self.output.append(_MISSING_IMAGE.format(name=html.escape(_image_name(values))))
            return
        kept = [(name, value) for name, value in attrs if name not in ("src", "srcset", "sizes", "loading")]
        self.output.append(_tag("img", [("src", source), *kept]))

    def _css_url(self, match: re.Match[str]) -> str:
        source = self._data_url(match.group(2))
        return f"url('{source}')" if source else "none"

    def _data_url(self, url: str) -> str | None:
        """Return the image as a data URL, or None if it is not available."""

        url = url.strip()
        scheme = url.partition(":")[0].lower()
        if scheme == "data":
            return url
        if scheme == "cid":
            image = self._inline.get(unquote(url[len("cid:") :]))
        elif url.startswith("//"):
            image = self._get_remote(f"https:{url}")
        elif scheme == "http":
            # Most servers have the same image on https, and this code opens no http URL.
            image = self._get_remote(f"https{url[len('http') :]}")
        elif scheme == "https":
            image = self._get_remote(url)
        else:
            image = None
        if image is None:
            return None
        return f"data:{image.content_type};base64,{base64.b64encode(image.data).decode('ascii')}"


def _is_invisible(values: dict[str, str | None]) -> bool:
    """Return True for an image that a reader cannot see. Such an image usually tracks the reader."""

    if _HIDDEN_PATTERN.search(values.get("style") or ""):
        return True
    return any(_TINY_SIZE_PATTERN.match(values.get(name) or "") for name in ("width", "height"))


def _image_name(values: dict[str, str | None]) -> str:
    alt = (values.get("alt") or "").strip()
    if alt:
        return alt
    try:
        return urlsplit(values.get("src") or "").hostname or "no name"
    except ValueError:
        return "no name"


def _tag(name: str, attrs: _Attributes) -> str:
    parts = [name, *(key if value is None else f'{key}="{html.escape(value)}"' for key, value in attrs)]
    return f"<{' '.join(parts)}>"

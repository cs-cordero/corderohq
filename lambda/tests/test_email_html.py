"""Tests for the HTML document that the app makes from an email body."""

import base64
import io
from collections.abc import Callable, Iterator
from email.message import EmailMessage
from unittest.mock import MagicMock, patch

import pytest
from PIL import Image

from corderohq.aws.ses import Attachment, parse_ses_email
from corderohq.hsa.email_html import build_email_document


def _png() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (4, 4), "teal").save(out, "PNG")
    return out.getvalue()


def _html_email(markup: str, inline_image_id: str | None = None, subject: str = "") -> bytes:
    msg = EmailMessage()
    msg["From"] = "test@example.com"
    msg["Subject"] = subject
    msg.set_content("The plain form")
    msg.add_alternative(markup, subtype="html")
    if inline_image_id:
        html_part = msg.get_body(("html",))
        assert html_part is not None
        html_part.add_related(_png(), "image", "png", cid=f"<{inline_image_id}>")
    return msg.as_bytes()


@pytest.fixture
def download() -> Iterator[MagicMock]:
    with patch("corderohq.hsa.email_html.download_images", return_value={}) as mock:
        yield mock


def _document(markup: str, inline_image_id: str | None = None, subject: str = "") -> str:
    document = build_email_document(parse_ses_email(_html_email(markup, inline_image_id, subject)))
    assert document is not None
    return document


def test_uses_the_html_form_and_not_the_plain_form(download: MagicMock) -> None:
    document = _document("<p>You paid <b>$5.00</b> &amp; tax</p>")
    assert "<p>You paid <b>$5.00</b> &amp; tax</p>" in document
    assert "The plain form" not in document


def test_escapes_a_plain_body(download: MagicMock, make_mime_email: Callable[..., bytes]) -> None:
    document = build_email_document(parse_ses_email(make_mime_email(body="Total < $5 <script>")))
    assert document is not None
    assert "Total &lt; $5 &lt;script&gt;" in document


@pytest.mark.parametrize("markup", ["", "<div><br>&nbsp;</div>", "<style>p { color: red }</style><title>Hi</title>"])
def test_an_empty_body_returns_none(download: MagicMock, markup: str) -> None:
    assert build_email_document(parse_ses_email(_html_email(markup))) is None
    download.assert_not_called()


def test_a_body_with_only_a_remote_image_is_not_empty(download: MagicMock) -> None:
    assert "Image not available: Receipt" in _document('<img src="https://x.example/r.png" alt="Receipt">')


def test_an_inline_image_goes_into_the_document(download: MagicMock) -> None:
    parsed = parse_ses_email(_html_email('<img src="cid:logo@x" alt="Logo">', "logo@x"))
    assert not parsed.has_true_attachment
    document = build_email_document(parsed)
    assert document is not None
    assert f"data:image/png;base64,{base64.b64encode(_png()).decode()}" in document


def test_a_remote_image_goes_into_the_document(download: MagicMock) -> None:
    download.return_value = {"https://x.example/a.png?b=1&c=2": Attachment("image", "image/png", b"abc")}
    document = _document('<img src="https://x.example/a.png?b=1&amp;c=2" srcset="https://x.example/2x.png 2x">')
    assert 'src="data:image/png;base64,YWJj"' in document
    assert "x.example" not in document


def test_an_http_image_is_requested_on_https(download: MagicMock) -> None:
    _document('<img src="http://x.example/a.png">')
    download.assert_called_once_with(["https://x.example/a.png"])


def test_a_missing_image_gets_a_label(download: MagicMock) -> None:
    assert "Image not available: Acme &lt;logo&gt;" in _document(
        '<img src="https://x.example/a.png" alt="Acme &lt;logo&gt;">'
    )
    assert "Image not available: x.example" in _document('<img src="https://x.example/a.png">')


@pytest.mark.parametrize(
    "attributes", ['width="1" height="1"', 'width="1px"', 'height="0"', 'style="display: none"', 'style="DISPLAY:NONE"']
)
def test_a_tracking_image_is_removed_and_not_requested(download: MagicMock, attributes: str) -> None:
    document = _document(f'<p>Receipt</p><img src="https://x.example/t.gif" {attributes}>')
    download.assert_called_once_with([])
    assert "Image not available" not in document


def test_removes_the_elements_that_load_something(download: MagicMock) -> None:
    document = _document(
        "<html><head><title>Title</title><base href='https://x.example/'><meta http-equiv='refresh' content='0'>"
        "<link rel='stylesheet' href='https://x.example/a.css'></head><body>"
        "<script>alert(1)</script><iframe src='file:///etc/passwd'></iframe><p>Paid</p></body></html>"
    )
    assert "<p>Paid</p>" in document
    for word in ("alert", "iframe", "x.example", "refresh", "Title", "passwd"):
        assert word not in document


def test_a_body_color_stays(download: MagicMock) -> None:
    document = _document('<body bgcolor="#000000" style="color: white"><p>Paid</p></body>')
    assert '<div style="background-color: #000000; color: white">' in document


def test_a_background_image_is_replaced_or_removed(download: MagicMock) -> None:
    download.return_value = {"https://x.example/a.png": Attachment("image", "image/png", b"abc")}
    document = _document(
        """<td background="https://x.example/a.png">A</td>"""
        """<td background="https://x.example/no.png">B</td>"""
        """<p style="background: url('https://x.example/no.png') red">C</p>"""
    )
    assert '<td background="data:image/png;base64,YWJj">A' in document
    assert "<td>B" in document
    assert "background: none red" in document


@pytest.mark.parametrize(
    ("subject", "shown"),
    [
        ("Your receipt", "Your receipt"),
        ("Fw: Your receipt", "Your receipt"),
        ("FWD: fw: Your receipt", "Your receipt"),
        ("Fwd: Re: Your bill", "Re: Your bill"),
        ("Fw: Smith & Sons <Dental>", "Smith &amp; Sons &lt;Dental&gt;"),
    ],
)
def test_the_original_subject_is_at_the_top(download: MagicMock, subject: str, shown: str) -> None:
    document = _document("<p>Paid</p>", subject=subject)
    assert f">{shown}</div>" in document
    assert document.index(shown) < document.index("<p>Paid</p>")


def test_a_subject_that_the_forward_already_shows_is_not_added(download: MagicMock) -> None:
    markup = "<div>From: Clinic<br><b>Subject:</b> Your receipt<br>To: me</div><p>Paid</p>"
    assert _document(markup, subject="Fw: Your receipt").count("Your receipt") == 1


@pytest.mark.parametrize("subject", ["", "Fw: "])
def test_an_empty_subject_adds_no_line(download: MagicMock, subject: str) -> None:
    assert "border-bottom" not in _document("<p>Paid</p>", subject=subject)


def test_a_subject_does_not_make_an_empty_body_a_receipt(download: MagicMock) -> None:
    assert build_email_document(parse_ses_email(_html_email("<p> </p>", subject="Fw: Your receipt"))) is None

"""Tests for receipt_handler module."""

import json
import os
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from unittest.mock import MagicMock, patch

import pytest

from corderohq.aws.ses import Attachment, BodyPart, ParsedEmail
from corderohq.hsa.ledger import LedgerEntry
from corderohq.hsa.limits import ReceiptLimitError
from corderohq.hsa.processor import ProcessingResult, RejectionDetail, ReviewResult

ENV_VARS = {
    "BUCKET_NAME": "test-bucket",
    "SSM_API_KEY_PARAM": "/test/api-key",
    "SSM_ALLOWED_SENDERS_PARAM": "/test/senders",
    "SSM_PATIENTS_PARAM": "/test/patients",
    "RENDERER_FUNCTION_NAME": "test-renderer",
}

_SSM_VALUES = {
    "/test/api-key": "key",
    "/test/senders": "allowed@example.com",
    "/test/patients": "ALEX,SAM",
}


def _fake_ssm(name: str) -> str:
    return _SSM_VALUES[name]


def _make_ses_event(
    message_id: str = "msg-123",
    spf: str = "PASS",
    dkim: str = "PASS",
    dmarc: str = "PASS",
) -> dict:
    return {
        "Records": [
            {
                "ses": {
                    "mail": {"messageId": message_id},
                    "receipt": {
                        "spfVerdict": {"status": spf},
                        "dkimVerdict": {"status": dkim},
                        "dmarcVerdict": {"status": dmarc},
                    },
                }
            }
        ]
    }


def _make_web_upload_event(**overrides: object) -> dict:
    defaults: dict[str, object] = {
        "source": "web-analyze",
        "key": "raw-uploads/abc.pdf",
        "content_type": "application/pdf",
        "filename": "receipt.pdf",
        "force_store": False,
    }
    defaults.update(overrides)
    return defaults


def _sample_entry() -> LedgerEntry:
    return LedgerEntry(
        service_date=datetime(2025, 1, 15, tzinfo=UTC).date(),
        payment_date=None,
        provider="Dr Smith",
        patient="CHRIS",
        category="Medical",
        description="Office visit",
        amount=100.0,
        receipt_s3_uri="s3://test-bucket/receipts/2025/receipt.pdf",
    )


def _make_parsed_email(
    sender: str = "allowed@example.com",
    subject: str = "Receipt",
    body: str = "",
    attachments: list[Attachment] | None = None,
    top_body: str | None = None,
) -> ParsedEmail:
    if attachments is None:
        attachments = [Attachment("receipt.jpg", "image/jpeg", b"jpeg-data")]
    return ParsedEmail(
        sender=sender,
        subject=subject,
        body=body,
        top_body=body if top_body is None else top_body,
        attachments=attachments,
    )


class TestSesPath:
    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.notify_success")
    @patch("corderohq.receipt_handler.process_attachment")
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw-email")
    @patch("corderohq.receipt_handler.get_ssm_param")
    def test_happy_path(
        self,
        mock_ssm: MagicMock,
        mock_fetch_email: MagicMock,
        mock_parse: MagicMock,
        mock_process: MagicMock,
        mock_notify_success: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        mock_ssm.side_effect = _fake_ssm
        mock_parse.return_value = _make_parsed_email()
        mock_process.return_value = ProcessingResult(
            entries=[_sample_entry()],
            rejections=[],
            receipt_s3_uri="s3://test-bucket/receipts/2025/receipt.pdf",
        )

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())

        assert result["statusCode"] == 200
        mock_fetch_email.assert_called_once()
        mock_process.assert_called_once()
        mock_notify_success.assert_called_once()
        mock_tag.assert_called_once()

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.notify_success")
    @patch("corderohq.receipt_handler.process_attachment")
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw-email")
    @patch("corderohq.receipt_handler.get_ssm_param")
    def test_force_store_in_body_reaches_the_processor(
        self,
        mock_ssm: MagicMock,
        mock_fetch_email: MagicMock,
        mock_parse: MagicMock,
        mock_process: MagicMock,
        mock_notify_success: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        mock_ssm.side_effect = _fake_ssm
        mock_parse.return_value = _make_parsed_email(body="please keep this one\nforce_store\n")
        mock_process.return_value = ProcessingResult(entries=[_sample_entry()], rejections=[], receipt_s3_uri="s3://x")

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        assert mock_process.call_args[1]["force_store"] is True

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.notify_success")
    @patch("corderohq.receipt_handler.process_attachment")
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw-email")
    @patch("corderohq.receipt_handler.get_ssm_param")
    def test_empty_body_leaves_force_store_off(
        self,
        mock_ssm: MagicMock,
        mock_fetch_email: MagicMock,
        mock_parse: MagicMock,
        mock_process: MagicMock,
        mock_notify_success: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        mock_ssm.side_effect = _fake_ssm
        mock_parse.return_value = _make_parsed_email(body="")
        mock_process.return_value = ProcessingResult(entries=[_sample_entry()], rejections=[], receipt_s3_uri="s3://x")

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        assert mock_process.call_args[1]["force_store"] is False

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.notify_success")
    @patch("corderohq.receipt_handler.process_attachment")
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw-email")
    @patch("corderohq.receipt_handler.get_ssm_param")
    def test_force_store_in_a_quoted_reply_is_ignored(
        self,
        mock_ssm: MagicMock,
        mock_fetch_email: MagicMock,
        mock_parse: MagicMock,
        mock_process: MagicMock,
        mock_notify_success: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        """The handler reads `top_body`, so a quoted rejection notification cannot set the flag."""
        mock_ssm.side_effect = _fake_ssm
        mock_parse.return_value = _make_parsed_email(
            body='Thanks\n> re-send the email with "FORCE_STORE" in the body.',
            top_body="Thanks",
        )
        mock_process.return_value = ProcessingResult(entries=[_sample_entry()], rejections=[], receipt_s3_uri="s3://x")

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        assert mock_process.call_args[1]["force_store"] is False

    @patch.dict(os.environ, ENV_VARS)
    def test_spf_fail_returns_403(self) -> None:
        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event(spf="FAIL"))
        assert result["statusCode"] == 403
        assert result["body"] == "Email authentication failed"

    @patch.dict(os.environ, ENV_VARS)
    def test_dkim_fail_returns_403(self) -> None:
        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event(dkim="FAIL"))
        assert result["statusCode"] == 403
        assert result["body"] == "Email authentication failed"

    @patch.dict(os.environ, ENV_VARS)
    def test_spf_gray_returns_403(self) -> None:
        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event(spf="GRAY"))
        assert result["statusCode"] == 403
        assert result["body"] == "Email authentication failed"

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.fetch_raw_email")
    @pytest.mark.parametrize("dmarc", ["FAIL", "GRAY", "PROCESSING_FAILED"])
    def test_a_forged_from_address_returns_403(self, mock_fetch: MagicMock, dmarc: str) -> None:
        """SPF and DKIM pass for the domain of the attacker, and only DMARC compares it with the From address."""

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event(dmarc=dmarc))

        assert result["statusCode"] == 403
        assert result["body"] == "Email authentication failed"
        mock_fetch.assert_not_called()

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.notify_detailed_failure")
    @patch("corderohq.receipt_handler._handle", side_effect=RuntimeError("boom"))
    def test_process_receipt_catches_exceptions(self, mock_handle: MagicMock, mock_notify_detailed: MagicMock) -> None:
        from corderohq.receipt_handler import process_receipt

        result = process_receipt(_make_ses_event(), None)
        assert result["statusCode"] == 500
        mock_notify_detailed.assert_called_once()
        assert isinstance(mock_notify_detailed.call_args[0][1], RuntimeError)

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw")
    @patch("corderohq.receipt_handler.get_ssm_param")
    def test_unauthorized_sender_returns_403(
        self,
        mock_ssm: MagicMock,
        mock_fetch: MagicMock,
        mock_parse: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        mock_ssm.side_effect = _fake_ssm
        mock_parse.return_value = _make_parsed_email(sender="intruder@evil.com")

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())
        assert result["statusCode"] == 403
        mock_tag.assert_not_called()

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.notify_no_receipt")
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw")
    @patch("corderohq.receipt_handler.get_ssm_param")
    def test_no_attachments_and_an_empty_body_returns_400(
        self,
        mock_ssm: MagicMock,
        mock_fetch: MagicMock,
        mock_parse: MagicMock,
        mock_notify: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        mock_ssm.side_effect = _fake_ssm
        mock_parse.return_value = _make_parsed_email(attachments=[])

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())
        assert result["statusCode"] == 400
        mock_notify.assert_called_once()
        mock_tag.assert_called_once()

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.notify_rejection")
    @patch("corderohq.receipt_handler.process_attachment")
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw")
    @patch("corderohq.receipt_handler.get_ssm_param")
    def test_rejection_sends_notification(
        self,
        mock_ssm: MagicMock,
        mock_fetch: MagicMock,
        mock_parse: MagicMock,
        mock_process: MagicMock,
        mock_reject: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        mock_ssm.side_effect = _fake_ssm
        mock_parse.return_value = _make_parsed_email()
        mock_process.return_value = ProcessingResult(
            entries=[],
            rejections=[RejectionDetail("receipt.jpg", "Not eligible", "Not HSA")],
            receipt_s3_uri=None,
        )

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())
        assert result["statusCode"] == 200
        mock_reject.assert_called_once_with("receipt.jpg", "Not eligible", "Not HSA")

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.notify_detailed_failure")
    @patch("corderohq.receipt_handler.notify_failure")
    @patch("corderohq.receipt_handler.process_attachment", side_effect=RuntimeError("API failed"))
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw")
    @patch("corderohq.receipt_handler.get_ssm_param")
    def test_attachment_error_sends_failure_notification(
        self,
        mock_ssm: MagicMock,
        mock_fetch: MagicMock,
        mock_parse: MagicMock,
        mock_process: MagicMock,
        mock_notify_failure: MagicMock,
        mock_notify_detailed: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        mock_ssm.side_effect = _fake_ssm
        mock_parse.return_value = _make_parsed_email()

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())
        assert result["statusCode"] == 500
        assert "receipt.jpg" in result["body"]
        mock_notify_failure.assert_called_once()
        mock_notify_detailed.assert_called_once()
        assert isinstance(mock_notify_detailed.call_args[0][1], RuntimeError)
        mock_tag.assert_called_once()


_NOTHING_FOUND = ProcessingResult(entries=[], rejections=[], receipt_s3_uri=None)


@dataclass
class _BodyMocks:
    parse: MagicMock
    render: MagicMock
    process: MagicMock
    success: MagicMock
    no_receipt: MagicMock
    skipped: MagicMock
    limit: MagicMock
    failure: MagicMock
    detailed: MagicMock
    tag: MagicMock


@pytest.fixture
def body_mocks() -> Iterator[_BodyMocks]:
    module = "corderohq.receipt_handler"
    with (
        patch.dict(os.environ, ENV_VARS),
        patch(f"{module}.get_ssm_param", side_effect=_fake_ssm),
        patch(f"{module}.fetch_raw_email", return_value=b"raw-email"),
        patch(f"{module}.parse_ses_email") as parse,
        patch(f"{module}.render_html_to_pdf", return_value=b"pdf") as render,
        patch(f"{module}.process_attachment") as process,
        patch(f"{module}.notify_success") as success,
        patch(f"{module}.notify_no_receipt") as no_receipt,
        patch(f"{module}.notify_skipped_files") as skipped,
        patch(f"{module}.notify_limit") as limit,
        patch(f"{module}.notify_failure") as failure,
        patch(f"{module}.notify_detailed_failure") as detailed,
        patch(f"{module}.tag_raw_email") as tag,
    ):
        parse.return_value = _make_parsed_email(attachments=[])
        parse.return_value.body_parts = [BodyPart("You paid $5", is_html=False)]
        process.return_value = ProcessingResult(entries=[_sample_entry()], rejections=[], receipt_s3_uri="s3://x")
        yield _BodyMocks(parse, render, process, success, no_receipt, skipped, limit, failure, detailed, tag)


class TestEmailBody:
    def test_the_body_becomes_a_pdf_and_the_raw_email_is_kept(self, body_mocks: _BodyMocks) -> None:
        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())

        assert result["statusCode"] == 200
        function_name, bucket, render_id, html = body_mocks.render.call_args[0]
        assert (function_name, bucket, render_id) == ("test-renderer", "test-bucket", "msg-123")
        assert "You paid $5" in html
        kwargs = body_mocks.process.call_args[1]
        assert (kwargs["data"], kwargs["content_type"]) == (b"pdf", "application/pdf")
        assert kwargs["email_source"] == b"raw-email"
        body_mocks.success.assert_called_once()
        body_mocks.tag.assert_called_once()

    def test_an_inline_image_does_not_stop_the_render(self, body_mocks: _BodyMocks) -> None:
        body_mocks.parse.return_value.attachments = [Attachment("logo.png", "image/png", b"x", "logo", inline=True)]

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        body_mocks.render.assert_called_once()

    def test_an_attachment_with_an_expense_skips_the_render(self, body_mocks: _BodyMocks) -> None:
        body_mocks.parse.return_value.attachments = [Attachment("r.pdf", "application/pdf", b"x")]

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        body_mocks.render.assert_not_called()
        assert "email_source" not in body_mocks.process.call_args[1]

    def test_attachments_with_no_expense_make_the_app_read_the_body(self, body_mocks: _BodyMocks) -> None:
        body_mocks.parse.return_value.attachments = [Attachment("terms.pdf", "application/pdf", b"x")]
        body_mocks.process.side_effect = [_NOTHING_FOUND, body_mocks.process.return_value]

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())

        assert result["statusCode"] == 200
        assert [call[1]["data"] for call in body_mocks.process.call_args_list] == [b"x", b"pdf"]
        body_mocks.success.assert_called_once()
        body_mocks.no_receipt.assert_not_called()

    def test_no_expense_in_an_attachment_or_the_body_sends_one_notification(self, body_mocks: _BodyMocks) -> None:
        body_mocks.parse.return_value.attachments = [Attachment("terms.pdf", "application/pdf", b"x")]
        body_mocks.process.return_value = _NOTHING_FOUND

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        body_mocks.no_receipt.assert_called_once()

    def test_one_attachment_with_an_expense_is_enough_to_skip_the_body(self, body_mocks: _BodyMocks) -> None:
        body_mocks.parse.return_value.attachments = [
            Attachment("r.pdf", "application/pdf", b"x"),
            Attachment("terms.pdf", "application/pdf", b"y"),
        ]
        body_mocks.process.side_effect = [body_mocks.process.return_value, _NOTHING_FOUND]

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        body_mocks.render.assert_not_called()
        body_mocks.no_receipt.assert_not_called()

    @pytest.mark.parametrize(("count", "reads"), [(3, 3), (4, 0), (50, 0)])
    def test_an_email_has_at_most_three_attachments(self, body_mocks: _BodyMocks, count: int, reads: int) -> None:
        logos = [Attachment(f"logo{i}.png", "image/png", b"x", f"logo{i}", inline=True) for i in range(5)]
        receipts = [Attachment(f"r{i}.pdf", "application/pdf", b"x") for i in range(count)]
        body_mocks.parse.return_value.attachments = logos + receipts

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        assert body_mocks.process.call_count == reads
        assert body_mocks.limit.call_count == (0 if reads else 1)
        body_mocks.render.assert_not_called()
        body_mocks.tag.assert_called_once()

    def test_a_rejected_attachment_skips_the_body(self, body_mocks: _BodyMocks) -> None:
        body_mocks.parse.return_value.attachments = [Attachment("r.pdf", "application/pdf", b"x")]
        rejection = RejectionDetail("r.pdf", "Gym", "Not HSA")
        body_mocks.process.return_value = ProcessingResult(entries=[], rejections=[rejection], receipt_s3_uri=None)

        from corderohq.receipt_handler import _handle

        with patch("corderohq.receipt_handler.notify_rejection") as reject:
            _handle(_make_ses_event())

        reject.assert_called_once()
        body_mocks.render.assert_not_called()

    def test_a_failed_attachment_skips_the_body(self, body_mocks: _BodyMocks) -> None:
        body_mocks.parse.return_value.attachments = [Attachment("r.pdf", "application/pdf", b"x")]
        body_mocks.process.side_effect = RuntimeError("The PDF has a password")

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())

        assert result["statusCode"] == 500
        body_mocks.failure.assert_called_once()
        body_mocks.render.assert_not_called()

    def test_a_file_that_the_app_cannot_read_sends_a_notification(self, body_mocks: _BodyMocks) -> None:
        body_mocks.parse.return_value.skipped_files = ["photo.heic"]

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        body_mocks.success.assert_called_once()
        body_mocks.skipped.assert_called_once_with(["photo.heic"])

    def test_a_body_with_no_expense_sends_a_notification(self, body_mocks: _BodyMocks) -> None:
        body_mocks.process.return_value = _NOTHING_FOUND

        from corderohq.receipt_handler import _handle

        _handle(_make_ses_event())

        body_mocks.no_receipt.assert_called_once()
        body_mocks.success.assert_not_called()

    def test_a_render_failure_is_reported(self, body_mocks: _BodyMocks) -> None:
        body_mocks.render.side_effect = RuntimeError("Chromium stopped")

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())

        assert result["statusCode"] == 500
        body_mocks.process.assert_not_called()
        body_mocks.failure.assert_called_once()
        body_mocks.detailed.assert_called_once()
        body_mocks.tag.assert_called_once()


class TestWebAnalyzePath:
    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.analyze_for_review")
    @patch("corderohq.receipt_handler.fetch_upload", return_value=b"file-data")
    @patch("corderohq.receipt_handler.get_ssm_param", side_effect=_fake_ssm)
    def test_happy_path_returns_entries_for_review(
        self,
        mock_ssm: MagicMock,
        mock_fetch: MagicMock,
        mock_analyze: MagicMock,
    ) -> None:
        entry = _sample_entry()
        entry.receipt_s3_uri = ""
        mock_analyze.return_value = ReviewResult(upload_id="a" * 32, entries=[entry], rejections=[])

        from corderohq.receipt_handler import _handle

        result = _handle(_make_web_upload_event())

        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body["upload_id"] == "a" * 32
        assert body["entries"] == [
            {
                "service_date": "2025-01-15",
                "payment_date": "",
                "provider": "Dr Smith",
                "patient": "CHRIS",
                "category": "Medical",
                "description": "Office visit",
                "amount": "100.00",
            }
        ]
        mock_fetch.assert_called_once_with("test-bucket", "raw-uploads/abc.pdf")
        assert mock_analyze.call_args.kwargs["patients"] == ("ALEX", "SAM", "UNKNOWN")
        assert mock_analyze.call_args.kwargs["bucket"] == "test-bucket"

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.analyze_for_review")
    @patch("corderohq.receipt_handler.fetch_upload", return_value=b"file-data")
    @patch("corderohq.receipt_handler.get_ssm_param", side_effect=_fake_ssm)
    def test_returns_rejections(
        self,
        mock_ssm: MagicMock,
        mock_fetch: MagicMock,
        mock_analyze: MagicMock,
    ) -> None:
        mock_analyze.return_value = ReviewResult(
            upload_id=None,
            entries=[],
            rejections=[RejectionDetail("receipt.pdf", "Not eligible", "Not HSA related")],
        )

        from corderohq.receipt_handler import _handle

        result = _handle(_make_web_upload_event())

        body = json.loads(result["body"])
        assert body["upload_id"] is None
        assert body["rejections"][0]["reasoning"] == "Not HSA related"

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.analyze_for_review", side_effect=ReceiptLimitError("PDF has 15 pages"))
    @patch("corderohq.receipt_handler.fetch_upload", return_value=b"file-data")
    @patch("corderohq.receipt_handler.get_ssm_param", side_effect=_fake_ssm)
    @patch("corderohq.receipt_handler.notify_detailed_failure")
    def test_a_limit_error_returns_422_and_no_alert(
        self,
        mock_notify: MagicMock,
        mock_ssm: MagicMock,
        mock_fetch: MagicMock,
        mock_analyze: MagicMock,
    ) -> None:
        from corderohq.receipt_handler import process_receipt

        result = process_receipt(_make_web_upload_event(), None)

        assert result["statusCode"] == 422
        assert json.loads(result["body"])["error"] == "PDF has 15 pages"
        mock_notify.assert_not_called()

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.analyze_for_review", side_effect=RuntimeError("boom"))
    @patch("corderohq.receipt_handler.fetch_upload", return_value=b"file-data")
    @patch("corderohq.receipt_handler.get_ssm_param", side_effect=_fake_ssm)
    @patch("corderohq.receipt_handler.notify_detailed_failure")
    def test_error_returns_500(
        self,
        mock_notify: MagicMock,
        mock_ssm: MagicMock,
        mock_fetch: MagicMock,
        mock_analyze: MagicMock,
    ) -> None:
        from corderohq.receipt_handler import process_receipt

        result = process_receipt(_make_web_upload_event(), None)

        assert result["statusCode"] == 500
        mock_notify.assert_called_once()

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.analyze_for_review")
    @patch("corderohq.receipt_handler.store_only", return_value="s3://test-bucket/receipts/2025/manual.pdf")
    @patch("corderohq.receipt_handler.fetch_upload", return_value=b"file-data")
    def test_store_only_returns_the_uri_with_no_analysis(
        self,
        mock_fetch: MagicMock,
        mock_store_only: MagicMock,
        mock_analyze: MagicMock,
    ) -> None:
        from corderohq.receipt_handler import _handle

        result = _handle(_make_web_upload_event(store_only=True))

        assert result["statusCode"] == 200
        assert json.loads(result["body"]) == {"receipt_s3_uri": "s3://test-bucket/receipts/2025/manual.pdf"}
        mock_store_only.assert_called_once_with(b"file-data", "application/pdf", "receipt.pdf", "test-bucket")
        mock_analyze.assert_not_called()

    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.fetch_upload")
    @pytest.mark.parametrize(
        "overrides",
        [
            {"key": "receipts/2025/r.pdf"},
            {"key": "raw-uploads/../ledger/hsa-receipts.csv"},
            {"content_type": "text/html"},
        ],
    )
    def test_a_bad_key_or_type_returns_400(self, mock_fetch: MagicMock, overrides: dict[str, object]) -> None:
        from corderohq.receipt_handler import _handle

        result = _handle(_make_web_upload_event(**overrides))

        assert result["statusCode"] == 400
        mock_fetch.assert_not_called()


class TestEmailLimits:
    @patch.dict(os.environ, ENV_VARS)
    @patch("corderohq.receipt_handler.tag_raw_email")
    @patch("corderohq.receipt_handler.notify_detailed_failure")
    @patch("corderohq.receipt_handler.notify_limit")
    @patch("corderohq.receipt_handler.process_attachment", side_effect=ReceiptLimitError("too large"))
    @patch("corderohq.receipt_handler.parse_ses_email")
    @patch("corderohq.receipt_handler.fetch_raw_email", return_value=b"raw")
    @patch("corderohq.receipt_handler.get_ssm_param", side_effect=_fake_ssm)
    def test_a_limit_error_goes_to_the_household_and_not_to_the_alerts(
        self,
        mock_ssm: MagicMock,
        mock_fetch_email: MagicMock,
        mock_parse: MagicMock,
        mock_process: MagicMock,
        mock_notify_limit: MagicMock,
        mock_notify_detailed: MagicMock,
        mock_tag: MagicMock,
    ) -> None:
        mock_parse.return_value = _make_parsed_email()

        from corderohq.receipt_handler import _handle

        result = _handle(_make_ses_event())

        assert result["statusCode"] == 500
        mock_notify_limit.assert_called_once_with("too large")
        mock_notify_detailed.assert_not_called()
        mock_tag.assert_called_once()


class TestUtilities:
    def test_parse_date_valid_string(self) -> None:
        from datetime import date

        from corderohq.util import parse_date

        result = parse_date("2025-03-15")
        assert result == date(2025, 3, 15)

    def test_parse_date_none_returns_none(self) -> None:
        from corderohq.util import parse_date

        assert parse_date(None) is None

    def test_today_returns_utc_date(self) -> None:
        from corderohq.util import today

        result = today()
        assert result == datetime.now(tz=UTC).date()

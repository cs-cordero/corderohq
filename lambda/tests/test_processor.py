"""Tests for the hsa.processor module."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from unittest.mock import MagicMock, patch

import pytest

from corderohq.claude_client import EligibilityResult
from corderohq.hsa.limits import MAX_RECEIPT_BYTES, ReceiptLimitError, ReceiptTooLargeError
from corderohq.hsa.processor import ProcessingResult, analyze_for_review, process_attachment, store_only

_PATIENTS = ("ALEX", "SAM", "UNKNOWN")


def _make_eligibility_result(**overrides: object) -> EligibilityResult:
    defaults: dict[str, object] = {
        "is_eligible": True,
        "description": "Office visit",
        "short_description": "Medical",
        "category": "Medical",
        "amount": 100.0,
        "provider": "Dr Smith",
        "service_date": "2025-02-15",
        "payment_date": None,
        "patient": "ALEX",
        "reasoning": "Eligible",
    }
    defaults.update(overrides)
    return EligibilityResult(**defaults)  # type: ignore[arg-type]


@dataclass
class _Mocks:
    check: MagicMock
    convert: MagicMock
    store_receipt: MagicMock
    append: MagicMock
    store_pending: MagicMock
    pages: MagicMock
    store_source: MagicMock


@pytest.fixture
def mocks() -> Iterator[_Mocks]:
    with (
        patch("corderohq.hsa.processor.check_hsa_eligibility") as check,
        patch("corderohq.hsa.processor.convert_to_pdfa", return_value=b"pdf") as convert,
        patch("corderohq.hsa.processor.store_receipt", return_value="s3://b/receipts/2025/r.pdf") as store,
        patch("corderohq.hsa.processor.append_ledger_entries") as append,
        patch("corderohq.hsa.processor.store_pending") as pending,
        patch("corderohq.hsa.processor.get_page_count", return_value=1) as pages,
        patch("corderohq.hsa.processor.store_email_source") as source,
    ):
        check.return_value = [_make_eligibility_result()]
        yield _Mocks(check, convert, store, append, pending, pages, source)


def _email(data: bytes = b"data", content_type: str = "image/jpeg", force_store: bool = False) -> ProcessingResult:
    return process_attachment(data, content_type, "receipt.jpg", force_store, "key", "bucket", _PATIENTS)


class TestProcessAttachment:
    def test_eligible_receipt_is_stored_and_added_to_the_ledger(self, mocks: _Mocks) -> None:
        result = _email()

        assert len(result.entries) == 1
        entry = result.entries[0]
        assert entry.provider == "Dr Smith"
        assert entry.receipt_s3_uri == "s3://b/receipts/2025/r.pdf"
        mocks.store_receipt.assert_called_once()
        mocks.append.assert_called_once_with("bucket", result.entries)
        mocks.check.assert_called_once_with("key", b"data", "image/jpeg", _PATIENTS)

    def test_an_attachment_keeps_no_raw_email_and_gets_no_note(self, mocks: _Mocks) -> None:
        assert _email().entries[0].notes == ""
        mocks.store_source.assert_not_called()

    def test_an_email_body_keeps_the_raw_email_and_gets_a_note(self, mocks: _Mocks) -> None:
        result = process_attachment(b"d", "application/pdf", "body", False, "key", "bucket", _PATIENTS, b"raw")

        assert result.entries[0].notes == "Made from the email body"
        mocks.store_source.assert_called_once_with("bucket", "s3://b/receipts/2025/r.pdf", b"raw")

    def test_an_ineligible_email_body_keeps_no_raw_email(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(is_eligible=False)]
        process_attachment(b"d", "application/pdf", "body", False, "key", "bucket", _PATIENTS, b"raw")
        mocks.store_source.assert_not_called()

    def test_ineligible_receipt_returns_rejection(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(is_eligible=False)]

        result = _email()

        assert result.entries == []
        assert len(result.rejections) == 1
        assert result.receipt_s3_uri is None
        mocks.append.assert_not_called()

    def test_force_store_bypasses_eligibility(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(is_eligible=False)]

        result = _email(force_store=True)

        assert len(result.entries) == 1

    def test_multiple_results_share_one_receipt_and_one_ledger_write(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [
            _make_eligibility_result(description="Visit 1"),
            _make_eligibility_result(description="Visit 2"),
        ]

        result = _email()

        assert len(result.entries) == 2
        mocks.store_receipt.assert_called_once()
        mocks.append.assert_called_once()

    def test_both_dates_none_uses_today(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(service_date=None, payment_date=None)]

        result = _email(force_store=True)

        assert result.entries[0].payment_date == datetime.now(tz=UTC).date()

    @pytest.mark.parametrize("patient", ["John Doe", None, "CHRIS"])
    def test_a_patient_outside_the_list_becomes_unknown(self, mocks: _Mocks, patient: str | None) -> None:
        mocks.check.return_value = [_make_eligibility_result(patient=patient)]

        result = _email()

        assert result.entries[0].patient == "UNKNOWN"

    def test_an_unknown_category_becomes_other(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(category="Groceries")]

        result = _email()

        assert result.entries[0].category == "Other"

    def test_too_many_transactions_raises_a_limit_error(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(description=f"Tx {i}") for i in range(4)]

        with pytest.raises(ReceiptLimitError, match="Manual entry"):
            _email()

    def test_pdf_with_too_many_pages_raises_a_limit_error(self, mocks: _Mocks) -> None:
        mocks.pages.return_value = 15

        with pytest.raises(ReceiptLimitError, match="15 pages"):
            _email(content_type="application/pdf")
        mocks.check.assert_not_called()

    def test_a_file_above_the_size_limit_never_reaches_claude(self, mocks: _Mocks) -> None:
        with pytest.raises(ReceiptTooLargeError):
            _email(data=b"x" * (MAX_RECEIPT_BYTES + 1))
        mocks.check.assert_not_called()

    def test_a_file_at_the_size_limit_is_accepted(self, mocks: _Mocks) -> None:
        result = _email(data=b"x" * MAX_RECEIPT_BYTES)
        assert len(result.entries) == 1

    def test_receipt_before_earliest_date_rejected(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(service_date="2025-01-10")]

        result = _email()

        assert result.entries == []
        assert "predates the HSA account" in result.rejections[0].reasoning

    def test_force_store_does_not_bypass_date_check(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(service_date="2025-01-10")]

        result = _email(force_store=True)

        assert result.entries == []


class TestAnalyzeForReview:
    def test_eligible_receipt_goes_to_pending_and_not_to_the_ledger(self, mocks: _Mocks) -> None:
        result = analyze_for_review(b"data", "image/jpeg", "receipt.jpg", False, "key", "bucket", _PATIENTS)

        assert result.upload_id is not None
        assert len(result.upload_id) == 32
        assert len(result.entries) == 1
        assert result.entries[0].receipt_s3_uri == ""
        mocks.store_pending.assert_called_once_with(
            "bucket", result.upload_id, b"pdf", {"filename": "receipt.jpg", "short_description": "Medical"}
        )
        mocks.store_receipt.assert_not_called()
        mocks.append.assert_not_called()

    def test_nothing_eligible_keeps_nothing(self, mocks: _Mocks) -> None:
        mocks.check.return_value = [_make_eligibility_result(is_eligible=False)]

        result = analyze_for_review(b"data", "image/jpeg", "receipt.jpg", False, "key", "bucket", _PATIENTS)

        assert result.upload_id is None
        assert len(result.rejections) == 1
        mocks.convert.assert_not_called()
        mocks.store_pending.assert_not_called()

    def test_a_file_above_the_size_limit_raises(self, mocks: _Mocks) -> None:
        with pytest.raises(ReceiptTooLargeError):
            analyze_for_review(
                b"x" * (MAX_RECEIPT_BYTES + 1), "image/jpeg", "big.jpg", False, "key", "bucket", _PATIENTS
            )


class TestStoreOnly:
    def test_store_only_skips_analysis_and_ledger(self, mocks: _Mocks) -> None:
        uri = store_only(b"data", "image/jpeg", "receipt.jpg", "bucket")

        assert uri == "s3://b/receipts/2025/r.pdf"
        mocks.check.assert_not_called()
        mocks.append.assert_not_called()
        mocks.convert.assert_called_once()

    def test_a_file_above_the_size_limit_raises(self, mocks: _Mocks) -> None:
        with pytest.raises(ReceiptTooLargeError):
            store_only(b"x" * (MAX_RECEIPT_BYTES + 1), "image/jpeg", "big.jpg", "bucket")
        mocks.convert.assert_not_called()

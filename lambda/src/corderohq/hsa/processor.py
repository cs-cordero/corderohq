"""The shared logic that reads a receipt.

The email path reads a receipt and puts it in the ledger at once. The web path reads a receipt and
holds it in pending/, so that the user can review the entries before the save.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import date

from corderohq.aws.s3 import store_email_source, store_pending, store_receipt
from corderohq.claude_client import EligibilityResult, check_hsa_eligibility
from corderohq.hsa.fields import UNKNOWN_PATIENT, Category
from corderohq.hsa.images import check_image_pixels
from corderohq.hsa.ledger import LedgerEntry
from corderohq.hsa.ledger_store import append_ledger_entries
from corderohq.hsa.limits import EARLIEST_ELIGIBLE_DATE, MAX_PDF_PAGES, ReceiptLimitError, check_receipt_size
from corderohq.hsa.pdf import convert_to_pdfa, get_page_count
from corderohq.util import parse_date, today

LOGGER = logging.getLogger(__name__)

MAX_TRANSACTIONS_PER_RECEIPT = 3

# The ledger note of a receipt that the app made from an email body. It marks the rows to check by eye.
_EMAIL_BODY_NOTE = "Made from the email body"


@dataclass
class RejectionDetail:
    """Details about a rejected (ineligible) receipt."""

    filename: str
    description: str
    reasoning: str


@dataclass
class ProcessingResult:
    """The result after the email pipeline reads one attachment."""

    entries: list[LedgerEntry]
    rejections: list[RejectionDetail]
    receipt_s3_uri: str | None


@dataclass
class ReviewResult:
    """The result of an analysis for the review on the page. Nothing is in the ledger yet.

    `upload_id` names the pending PDF/A. It is None when no entry was eligible, because the app
    then keeps nothing.
    """

    upload_id: str | None
    entries: list[LedgerEntry]
    rejections: list[RejectionDetail]


@dataclass
class _Analysis:
    eligible: list[EligibilityResult]
    rejections: list[RejectionDetail]


def process_attachment(
    data: bytes,
    content_type: str,
    filename: str,
    force_store: bool,
    api_key: str,
    bucket: str,
    patients: tuple[str, ...],
    email_source: bytes | None = None,
) -> ProcessingResult:
    """Read a receipt from an email, convert it to PDF/A, store it in S3, and add it to the ledger.

    `email_source` is the raw email, for a PDF that the app made from an email body. It goes next to the receipt,
    and each ledger row gets a note. This function sends no notifications.
    """

    analysis = _analyze(data, content_type, filename, force_store, api_key, patients)
    if not analysis.eligible:
        return ProcessingResult(entries=[], rejections=analysis.rejections, receipt_s3_uri=None)

    pdf_data = convert_to_pdfa(data, content_type)
    first = analysis.eligible[0]
    receipt_uri = store_receipt(bucket, pdf_data, _receipt_date(first).isoformat(), _provider(first), _slug(first))

    notes = ""
    if email_source is not None:
        store_email_source(bucket, receipt_uri, email_source)
        notes = _EMAIL_BODY_NOTE

    entries = [_to_entry(result, patients, receipt_uri, notes) for result in analysis.eligible]
    append_ledger_entries(bucket, entries)
    for entry in entries:
        LOGGER.info("Archived receipt: %s at %s", entry.description, receipt_uri)

    return ProcessingResult(entries=entries, rejections=analysis.rejections, receipt_s3_uri=receipt_uri)


def analyze_for_review(
    data: bytes,
    content_type: str,
    filename: str,
    force_store: bool,
    api_key: str,
    bucket: str,
    patients: tuple[str, ...],
) -> ReviewResult:
    """Read a receipt from the web, and hold its PDF/A in pending/ for the review.

    The ledger does not change. The save from the page moves the PDF to receipts/ and adds the
    rows. A lifecycle rule deletes a pending receipt that nobody saves.
    """
    analysis = _analyze(data, content_type, filename, force_store, api_key, patients)
    if not analysis.eligible:
        return ReviewResult(upload_id=None, entries=[], rejections=analysis.rejections)

    pdf_data = convert_to_pdfa(data, content_type)
    upload_id = uuid.uuid4().hex
    first = analysis.eligible[0]
    store_pending(bucket, upload_id, pdf_data, {"filename": filename, "short_description": _slug(first)})
    LOGGER.info("Holding %s in pending/ as %s", filename, upload_id)

    entries = [_to_entry(result, patients, "") for result in analysis.eligible]
    return ReviewResult(upload_id=upload_id, entries=entries, rejections=analysis.rejections)


def store_only(data: bytes, content_type: str, filename: str, bucket: str) -> str:
    """Convert to PDF/A and store in S3 with no Claude analysis and no ledger row. Return the S3 URI."""
    _check_file(data, content_type, filename)
    pdf_data = convert_to_pdfa(data, content_type)
    name_stem = filename.rsplit(".", 1)[0] if "." in filename else filename
    receipt_uri = store_receipt(bucket, pdf_data, today().isoformat(), "Manual", name_stem)
    LOGGER.info("Store-only: archived %s at %s", filename, receipt_uri)
    return receipt_uri


def _check_file(data: bytes, content_type: str, filename: str) -> None:
    """Raise `ReceiptLimitError` if a file is too large, or if an image has too many pixels."""

    check_receipt_size(filename, len(data))
    if content_type.startswith("image/"):
        check_image_pixels(filename, data)


def _analyze(
    data: bytes,
    content_type: str,
    filename: str,
    force_store: bool,
    api_key: str,
    patients: tuple[str, ...],
) -> _Analysis:
    """Check the limits, send the receipt to Claude, and split the results into eligible and rejected."""
    _check_file(data, content_type, filename)

    if content_type == "application/pdf":
        page_count = get_page_count(data)
        if page_count > MAX_PDF_PAGES:
            raise ReceiptLimitError(
                f"PDF has {page_count} pages (max {MAX_PDF_PAGES}). Split the document into smaller files and re-send."
            )

    results = check_hsa_eligibility(api_key, data, content_type, patients)

    if len(results) > MAX_TRANSACTIONS_PER_RECEIPT:
        raise ReceiptLimitError(
            f"Receipt '{filename}' has {len(results)} transactions "
            f"(max {MAX_TRANSACTIONS_PER_RECEIPT}). Claude Haiku is unreliable when "
            "extracting this many transactions from a single receipt and cannot be "
            "trusted. Manual entry is required for this receipt."
        )

    eligible: list[EligibilityResult] = []
    rejections: list[RejectionDetail] = []
    for result in results:
        if not result.is_eligible and not force_store:
            rejections.append(RejectionDetail(filename, result.description, result.reasoning))
            LOGGER.info("Rejected receipt: %s — %s", result.description, result.reasoning)
            continue

        effective_date = _receipt_date(result)
        if effective_date < EARLIEST_ELIGIBLE_DATE:
            rejections.append(
                RejectionDetail(
                    filename,
                    result.description,
                    f"Service date {effective_date.isoformat()} is before the earliest eligible date "
                    f"({EARLIEST_ELIGIBLE_DATE.isoformat()}). This receipt predates the HSA account.",
                )
            )
            LOGGER.info("Rejected receipt: %s — date %s too old", result.description, effective_date)
            continue

        eligible.append(result)

    return _Analysis(eligible=eligible, rejections=rejections)


def _receipt_date(result: EligibilityResult) -> date:
    """The date that names the receipt file: the service date, or else the payment date, or else today."""
    return parse_date(result.service_date) or parse_date(result.payment_date) or today()


def _provider(result: EligibilityResult) -> str:
    return result.provider or "Unknown"


def _slug(result: EligibilityResult) -> str:
    return result.short_description


def _to_entry(result: EligibilityResult, patients: tuple[str, ...], receipt_uri: str, notes: str = "") -> LedgerEntry:
    service_date = parse_date(result.service_date)
    payment_date = parse_date(result.payment_date)
    if service_date is None and payment_date is None:
        payment_date = today()
    category_values = {c.value for c in Category}
    return LedgerEntry(
        service_date=service_date,
        payment_date=payment_date,
        provider=_provider(result),
        patient=result.patient if result.patient in patients else UNKNOWN_PATIENT,
        category=result.category if result.category in category_values else Category.OTHER.value,
        description=result.description,
        amount=result.amount or 0.0,
        receipt_s3_uri=receipt_uri,
        notes=notes,
    )

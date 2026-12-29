"""The main Lambda handler. It reads an HSA receipt from an email or from a web upload."""

import json
import logging
from email.utils import parseaddr
from typing import Any

from corderohq.aws.email_renderer import render_html_to_pdf
from corderohq.aws.s3 import fetch_raw_email, fetch_upload, is_raw_upload_key, tag_raw_email
from corderohq.aws.ses import ParsedEmail, parse_ses_email
from corderohq.aws.sns import (
    notify_detailed_failure,
    notify_failure,
    notify_limit,
    notify_no_receipt,
    notify_rejection,
    notify_skipped_files,
    notify_success,
)
from corderohq.aws.ssm import get_ssm_param
from corderohq.hsa.email_html import build_email_document
from corderohq.hsa.fields import parse_patients
from corderohq.hsa.limits import MAX_ATTACHMENTS, RECEIPT_CONTENT_TYPES, ReceiptLimitError
from corderohq.hsa.processor import ProcessingResult, analyze_for_review, process_attachment, store_only
from corderohq.util import get_env_var

LOGGER = logging.getLogger(__name__)

# The Lambda runtime shows only WARNING and higher by default. INFO on the package logger shows the INFO lines of
# every corderohq module, such as the model selection and the Claude call.
logging.getLogger("corderohq").setLevel(logging.INFO)

BUCKET_NAME = get_env_var("BUCKET_NAME")
SSM_API_KEY_PARAM = get_env_var("SSM_API_KEY_PARAM")
SSM_ALLOWED_SENDERS_PARAM = get_env_var("SSM_ALLOWED_SENDERS_PARAM")
SSM_PATIENTS_PARAM = get_env_var("SSM_PATIENTS_PARAM")
RENDERER_FUNCTION_NAME = get_env_var("RENDERER_FUNCTION_NAME")

FORCE_STORE_PREFIX = "FORCE_STORE"

# The name of an email body in the notifications, where an attachment has its file name.
_EMAIL_BODY_NAME = "the email body"


def process_receipt(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Process an incoming SES email event or web upload event."""
    try:
        return _handle(event)
    except Exception as exc:
        LOGGER.exception("Failed to process receipt")
        notify_detailed_failure("Top-level failure in process_receipt", exc)
        return {"statusCode": 500, "body": "Internal error"}


def _handle(event: dict[str, Any]) -> dict[str, Any]:
    if event.get("source") == "web-analyze":
        return _handle_web_analyze(event)
    return _handle_ses(event)


def _handle_ses(event: dict[str, Any]) -> dict[str, Any]:
    ses_record = event["Records"][0]["ses"]
    mail = ses_record["mail"]
    message_id = mail["messageId"]

    receipt = ses_record["receipt"]
    raw_email_key = f"raw-emails/{message_id}"
    LOGGER.info("Processing email %s", message_id)

    spf = receipt.get("spfVerdict", {}).get("status", "GRAY")
    dkim = receipt.get("dkimVerdict", {}).get("status", "GRAY")
    # SPF and DKIM can pass for any domain. Only DMARC proves that the domain in the From address sent the email, and
    # the check of the allowed senders reads the From address.
    dmarc = receipt.get("dmarcVerdict", {}).get("status", "GRAY")
    if spf != "PASS" or dkim != "PASS" or dmarc != "PASS":
        LOGGER.warning("Email authentication failed: SPF=%s, DKIM=%s, DMARC=%s", spf, dkim, dmarc)
        return {"statusCode": 403, "body": "Email authentication failed"}

    raw_email = fetch_raw_email(BUCKET_NAME, raw_email_key)
    parsed = parse_ses_email(raw_email)

    _, sender_email = parseaddr(parsed.sender)
    sender_email = sender_email.lower()

    allowed_senders = get_ssm_param(SSM_ALLOWED_SENDERS_PARAM)
    allowed_set = {s.strip().lower() for s in allowed_senders.split(",")}
    if sender_email not in allowed_set:
        LOGGER.warning("Unauthorized sender: %s", sender_email)
        return {"statusCode": 403, "body": "Unauthorized sender"}

    # Read the flag from `top_body`, and not from `body`. A reply quotes the rejection
    # notification, and that notification names FORCE_STORE in its instructions.
    force_store = FORCE_STORE_PREFIX in parsed.top_body.upper()
    LOGGER.info(
        "FORCE_STORE found: %s (top body of %d characters, full body of %d)",
        force_store,
        len(parsed.top_body),
        len(parsed.body),
    )
    api_key = get_ssm_param(SSM_API_KEY_PARAM)
    patients = _patients()

    response = None
    if parsed.has_true_attachment:
        response = _handle_attachments(parsed, force_store, api_key, patients)
    if response is None:
        response = _handle_email_body(parsed, raw_email, message_id, force_store, api_key, patients)

    tag_raw_email(BUCKET_NAME, raw_email_key)
    if parsed.skipped_files:
        LOGGER.warning("The app cannot read these files: %s", parsed.skipped_files)
        notify_skipped_files(parsed.skipped_files)
    return response


def _handle_attachments(
    parsed: ParsedEmail, force_store: bool, api_key: str, patients: tuple[str, ...]
) -> dict[str, Any] | None:
    """Read each attachment as a receipt. Return None if the app read all of them and none shows an expense.

    This skips the images that the body shows inline, such as the logos of a forwarded email.
    """

    attachments = [attachment for attachment in parsed.attachments if not attachment.inline]
    if len(attachments) > MAX_ATTACHMENTS:
        LOGGER.warning("The email has %d attachments, so the app reads none of them", len(attachments))
        notify_limit(
            f"The email has {len(attachments)} attachments. The app accepts at most {MAX_ATTACHMENTS} in one email, "
            "so it read none of them. Send the receipts in more than one email."
        )
        return {"statusCode": 400, "body": "Too many attachments"}

    found_expense = False
    failed_attachments: list[str] = []
    for i, attachment in enumerate(attachments):
        LOGGER.info(
            "Attachment %d/%d: filename=%s, content_type=%s, size=%d bytes",
            i + 1,
            len(attachments),
            attachment.filename,
            attachment.content_type,
            len(attachment.data),
        )
        try:
            result = process_attachment(
                data=attachment.data,
                content_type=attachment.content_type,
                filename=attachment.filename,
                force_store=force_store,
                api_key=api_key,
                bucket=BUCKET_NAME,
                patients=patients,
            )
            found_expense = found_expense or bool(result.entries or result.rejections)
            _send_notifications(result)
        except Exception as exc:
            _report_failure(attachment.filename, exc)
            failed_attachments.append(attachment.filename)

    if failed_attachments:
        body = f"Failed attachments: {', '.join(failed_attachments)}"
        if len(failed_attachments) == len(attachments):
            return {"statusCode": 500, "body": body}
        return {"statusCode": 207, "body": body}

    return {"statusCode": 200, "body": "Processed"} if found_expense else None


def _handle_email_body(
    parsed: ParsedEmail,
    raw_email: bytes,
    message_id: str,
    force_store: bool,
    api_key: str,
    patients: tuple[str, ...],
) -> dict[str, Any]:
    """Make a PDF from the body of an email, and read it as a receipt.

    The app reads the body only if no attachment shows an expense. An email can hold the same receipt in its body
    and in an attachment, and the ledger must get it one time.
    """

    LOGGER.info("No attachment shows an expense, so the app reads the email body as the receipt")

    try:
        document = build_email_document(parsed)
        if document is None:
            LOGGER.warning("The email body is empty")
            notify_no_receipt("The email body is empty, and the app found no expense in an attachment.")
            return {"statusCode": 400, "body": "No expense in an attachment, and an empty body"}

        result = process_attachment(
            data=render_html_to_pdf(RENDERER_FUNCTION_NAME, BUCKET_NAME, message_id, document),
            content_type="application/pdf",
            filename=_EMAIL_BODY_NAME,
            force_store=force_store,
            api_key=api_key,
            bucket=BUCKET_NAME,
            patients=patients,
            email_source=raw_email,
        )
        if not result.entries and not result.rejections:
            notify_no_receipt("The app found no expense in the email body or in an attachment.")
        _send_notifications(result)
    except Exception as exc:
        _report_failure(_EMAIL_BODY_NAME, exc)
        return {"statusCode": 500, "body": f"Failed: {_EMAIL_BODY_NAME}"}

    return {"statusCode": 200, "body": "Processed"}


def _report_failure(filename: str, exc: Exception) -> None:
    """Notify the household of a receipt that failed, and the developer too if the sender cannot correct it."""

    if isinstance(exc, ReceiptLimitError):
        LOGGER.warning("%s breaks a limit: %s", filename, exc)
        notify_limit(str(exc))
        return
    LOGGER.error("Failed to process %s", filename, exc_info=exc)
    notify_failure(f"Failed to process attachment: {filename}")
    notify_detailed_failure(f"Failed to process attachment: {filename}", exc)


def _handle_web_analyze(event: dict[str, Any]) -> dict[str, Any]:
    """Read a browser upload for the review on the page, or store it with no analysis.

    The API Lambda calls this one synchronously. The bucket always comes from the environment, and
    never from the event.
    """
    key = event["key"]
    content_type = event["content_type"]
    filename = event["filename"]
    force_store = bool(event.get("force_store", False))
    want_store_only = bool(event.get("store_only", False))

    if not is_raw_upload_key(key) or content_type not in RECEIPT_CONTENT_TYPES:
        return _json(400, {"error": "The upload key or the file type is not valid"})

    LOGGER.info("Processing web upload: %s (content_type=%s, store_only=%s)", filename, content_type, want_store_only)

    data = fetch_upload(BUCKET_NAME, key)
    try:
        if want_store_only:
            return _json(200, {"receipt_s3_uri": store_only(data, content_type, filename, BUCKET_NAME)})

        result = analyze_for_review(
            data=data,
            content_type=content_type,
            filename=filename,
            force_store=force_store,
            api_key=get_ssm_param(SSM_API_KEY_PARAM),
            bucket=BUCKET_NAME,
            patients=_patients(),
        )
    except ReceiptLimitError as exc:
        return _json(422, {"error": str(exc)})

    return _json(
        200,
        {
            "upload_id": result.upload_id,
            "entries": [
                {
                    "service_date": e.service_date.isoformat() if e.service_date else "",
                    "payment_date": e.payment_date.isoformat() if e.payment_date else "",
                    "provider": e.provider,
                    "patient": e.patient,
                    "category": e.category,
                    "description": e.description,
                    "amount": f"{e.amount:.2f}",
                }
                for e in result.entries
            ],
            "rejections": [
                {"filename": r.filename, "description": r.description, "reasoning": r.reasoning}
                for r in result.rejections
            ],
        },
    )


def _patients() -> tuple[str, ...]:
    return parse_patients(get_ssm_param(SSM_PATIENTS_PARAM))


def _json(status: int, body: dict[str, Any]) -> dict[str, Any]:
    return {"statusCode": status, "body": json.dumps(body)}


def _send_notifications(result: ProcessingResult) -> None:
    """Send the SNS notifications for the results."""
    for rejection in result.rejections:
        notify_rejection(rejection.filename, rejection.description, rejection.reasoning)
    if result.entries:
        notify_success(result.entries)

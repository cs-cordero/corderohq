"""The API Lambda of the HSA web app. CloudFront sends each `/api/*` request of the HSA site here.

This module must not import the processor, the Claude client, or the PDF code. The API Lambda
bundle holds boto3 only. The receipt Lambda does the analysis, and this module calls it.
"""

from __future__ import annotations

import base64
import json
import logging
import re
import uuid
from datetime import date
from typing import Any

import boto3

from corderohq.access import has_app_access
from corderohq.auth_routes import AuthSettings, handle_auth, is_auth_path
from corderohq.aws.s3 import (
    LedgerConflictError,
    delete_object,
    delete_pending,
    email_source_key,
    fetch_ledger_snapshot,
    fetch_pending_metadata,
    generate_presigned_receipt_url,
    generate_presigned_upload,
    is_raw_upload_key,
    list_receipt_keys,
    object_size,
    promote_pending,
    raw_upload_key,
    receipt_key_from_uri,
    receipt_uri,
    store_ledger_if_unchanged,
)
from corderohq.aws.ssm import get_ssm_param
from corderohq.hsa.fields import Category, Reimbursed, parse_patients
from corderohq.hsa.ledger import LedgerEntry
from corderohq.hsa.ledger_rows import (
    MAX_TEXT_LENGTH,
    FieldError,
    LedgerValidationError,
    RowRules,
    apply_ledger_edit,
    check_field,
    parse_ledger,
    reimbursable_total,
    render_ledger,
    row_to_json,
)
from corderohq.hsa.ledger_store import append_ledger_entries
from corderohq.hsa.limits import EARLIEST_ELIGIBLE_DATE, MAX_RECEIPT_BYTES, RECEIPT_CONTENT_TYPES
from corderohq.util import get_env_var, today

LOGGER = logging.getLogger(__name__)
LOGGER.setLevel(logging.INFO)

_BUCKET = get_env_var("BUCKET_NAME")
_PROCESSOR_FUNCTION_NAME = get_env_var("PROCESSOR_FUNCTION_NAME")
_SSM_PATIENTS_PARAM = get_env_var("SSM_PATIENTS_PARAM")
_APP_NAME = get_env_var("APP_NAME")
_STAGE = get_env_var("STAGE")
_AUTH_SETTINGS = AuthSettings(
    client_id=get_env_var("COGNITO_CLIENT_ID"),
    hosted_origin=get_env_var("COGNITO_HOSTED_ORIGIN"),
    app_name=_APP_NAME,
    stage=_STAGE,
)

_LAMBDA_CLIENT = boto3.client("lambda")

_SECURITY_HEADERS = {
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
}

_EXTENSIONS = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
}

_UPLOAD_ID_PATTERN = re.compile(r"^[0-9a-f]{32}$")
_MAX_FILENAME_LENGTH = 200

# The fields of one entry in a save from the upload review.
_ENTRY_FIELDS = ("service_date", "payment_date", "provider", "patient", "category", "description", "amount")


class _BadRequestError(ValueError):
    """The request is not valid. The API returns the message with a 400."""


def handle(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Route the HTTP API requests of the HSA site."""
    try:
        method = event["requestContext"]["http"]["method"]
        path = event["rawPath"]
        claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
        LOGGER.info("Request from %s: %s %s", claims.get("email", "unknown"), method, path)

        # The sign-in routes have no token yet. They check the access themselves before they set the cookie.
        if is_auth_path(path):
            return handle_auth(event, _AUTH_SETTINGS)

        # The access check comes before the route, so that a new route cannot skip it.
        if not has_app_access(event, _APP_NAME, _STAGE):
            return _text(403, "No access to this app")

        return _route(event, method, path)
    except _BadRequestError as exc:
        return _text(400, str(exc))
    except Exception:
        LOGGER.exception("Unhandled error in the HSA API")
        return _text(500, "Internal server error")


def _route(event: dict[str, Any], method: str, path: str) -> dict[str, Any]:
    if path == "/api/ledger" and method == "GET":
        return _get_ledger()
    if path == "/api/ledger" and method == "PUT":
        return _put_ledger(event)
    if path == "/api/receipt" and method == "GET":
        return _get_receipt(event)
    if path == "/api/receipt" and method == "DELETE":
        return _delete_receipt(event)
    if path == "/api/uploads" and method == "POST":
        return _post_upload(event)
    if path == "/api/receipts/analyze" and method == "POST":
        return _post_analyze(event)
    if path == "/api/receipts/commit" and method == "POST":
        return _post_commit(event)
    if path == "/api/drift" and method == "GET":
        return _get_drift()
    return _text(404, "Not found")


# --- The ledger ---


def _get_ledger() -> dict[str, Any]:
    snapshot = fetch_ledger_snapshot(_BUCKET)
    return _json(200, _ledger_body(snapshot.csv, snapshot.etag))


def _put_ledger(event: dict[str, Any]) -> dict[str, Any]:
    body = _json_body(event)
    etag = body.get("etag")
    if etag is not None and not isinstance(etag, str):
        raise _BadRequestError("etag must be a string or null")

    snapshot = fetch_ledger_snapshot(_BUCKET)
    if snapshot.etag != etag:
        return _ledger_changed()

    try:
        rows = apply_ledger_edit(parse_ledger(snapshot.csv), body.get("rows"), _row_rules(), today())
    except LedgerValidationError as exc:
        return _json(400, {"errors": [e.to_json() for e in exc.errors]})

    new_csv = render_ledger(rows)
    try:
        new_etag = store_ledger_if_unchanged(_BUCKET, new_csv, snapshot.etag)
    except LedgerConflictError:
        return _ledger_changed()
    return _json(200, _ledger_body(new_csv, new_etag))


def _ledger_body(ledger_csv: str | None, etag: str | None) -> dict[str, Any]:
    rows = parse_ledger(ledger_csv)
    return {
        "etag": etag,
        "rows": [row_to_json(row) for row in rows],
        "reimbursable_total": reimbursable_total(rows),
        "patients": list(_patients()),
        "categories": [c.value for c in Category],
        "reimbursed_values": [r.value for r in Reimbursed],
        "limits": {
            "max_receipt_bytes": MAX_RECEIPT_BYTES,
            "content_types": sorted(RECEIPT_CONTENT_TYPES),
            "earliest_eligible_date": EARLIEST_ELIGIBLE_DATE.isoformat(),
        },
        # The page checks the same rules as a save. A receipt URI must start with this prefix.
        "receipt_uri_prefix": receipt_uri(_BUCKET, "receipts/"),
        "max_text_lengths": MAX_TEXT_LENGTH,
    }


def _ledger_changed() -> dict[str, Any]:
    message = "The ledger changed after this page loaded it. Reload the ledger, then edit again."
    return _json(409, {"error": message})


# --- The receipts ---


def _get_receipt(event: dict[str, Any]) -> dict[str, Any]:
    key = _receipt_key_param(event)
    return _json(200, {"url": generate_presigned_receipt_url(_BUCKET, key)})


def _delete_receipt(event: dict[str, Any]) -> dict[str, Any]:
    """Delete one orphaned receipt, and its raw email if it has one.

    A receipt that a ledger row points to cannot be deleted here.
    """

    key = _receipt_key_param(event)
    if object_size(_BUCKET, key) is None:
        return _text(404, "No receipt has this key")

    uri = receipt_uri(_BUCKET, key)
    rows = parse_ledger(fetch_ledger_snapshot(_BUCKET).csv)
    if any(row.receipt_s3_uri == uri for row in rows):
        return _text(409, "A ledger row points to this receipt, so it is not orphaned")

    # The PDF goes last. If this request fails in the middle, the drift page still shows the PDF for a new try.
    source_key = email_source_key(key)
    if object_size(_BUCKET, source_key) is not None:
        delete_object(_BUCKET, source_key)
    delete_object(_BUCKET, key)
    return _json(200, {"deleted": key})


def _receipt_key_param(event: dict[str, Any]) -> str:
    key = (event.get("queryStringParameters") or {}).get("key", "")
    if receipt_key_from_uri(_BUCKET, receipt_uri(_BUCKET, key)) is None:
        raise _BadRequestError("key must be the key of a receipt")
    return key


# --- The upload ---


def _post_upload(event: dict[str, Any]) -> dict[str, Any]:
    """Return a presigned POST for one file. S3 refuses a file of another type or a larger size."""
    body = _json_body(event)
    _filename(body)
    content_type = _content_type(body)
    size = body.get("size")
    if not isinstance(size, int) or isinstance(size, bool) or size < 1:
        raise _BadRequestError("size must be a whole number of bytes")
    if size > MAX_RECEIPT_BYTES:
        return _text(413, f"The largest file that the app accepts is {MAX_RECEIPT_BYTES // (1024 * 1024)} MB")

    key = raw_upload_key(uuid.uuid4().hex, _EXTENSIONS[content_type])
    presigned = generate_presigned_upload(_BUCKET, key, content_type, MAX_RECEIPT_BYTES)
    return _json(200, {"key": key, "url": presigned["url"], "fields": presigned["fields"]})


def _post_analyze(event: dict[str, Any]) -> dict[str, Any]:
    """Send an uploaded file to the receipt Lambda, and return its answer."""
    body = _json_body(event)
    filename = _filename(body)
    content_type = _content_type(body)
    key = body.get("key")
    if not isinstance(key, str) or not is_raw_upload_key(key):
        raise _BadRequestError("key must be the key from POST /api/uploads")
    force_store = body.get("force_store", False)
    store_only = body.get("store_only", False)
    if not isinstance(force_store, bool) or not isinstance(store_only, bool):
        raise _BadRequestError("force_store and store_only must be true or false")
    if force_store and store_only:
        raise _BadRequestError("Use force_store or store_only, not both")

    size = object_size(_BUCKET, key)
    if size is None:
        return _text(404, "The upload is not in S3. Upload the file again.")
    if size > MAX_RECEIPT_BYTES:
        return _text(413, f"The largest file that the app accepts is {MAX_RECEIPT_BYTES // (1024 * 1024)} MB")

    response = _LAMBDA_CLIENT.invoke(
        FunctionName=_PROCESSOR_FUNCTION_NAME,
        InvocationType="RequestResponse",
        Payload=json.dumps(
            {
                "source": "web-analyze",
                "key": key,
                "content_type": content_type,
                "filename": filename,
                "force_store": force_store,
                "store_only": store_only,
            }
        ),
    )
    result = json.loads(response["Payload"].read())
    return {
        "statusCode": result.get("statusCode", 500),
        "headers": {**_SECURITY_HEADERS, "Content-Type": "application/json"},
        "body": result.get("body", "{}"),
    }


def _post_commit(event: dict[str, Any]) -> dict[str, Any]:
    """Save the reviewed entries of an upload: move its PDF to receipts/, and add the rows."""
    body = _json_body(event)
    upload_id = body.get("upload_id")
    if not isinstance(upload_id, str) or not _UPLOAD_ID_PATTERN.match(upload_id):
        raise _BadRequestError("upload_id must be the upload_id from the analysis")

    try:
        entries = _read_entries(body.get("entries"))
    except LedgerValidationError as exc:
        return _json(400, {"errors": [e.to_json() for e in exc.errors]})

    metadata = fetch_pending_metadata(_BUCKET, upload_id)
    if metadata is None:
        return _text(404, "This upload expired or was saved already. Upload the receipt again.")

    first = entries[0]
    receipt_date = first.service_date or first.payment_date or today()
    uri = promote_pending(
        _BUCKET, upload_id, receipt_date.isoformat(), first.provider, metadata.get("short_description", "Receipt")
    )
    for entry in entries:
        entry.receipt_s3_uri = uri
    append_ledger_entries(_BUCKET, entries)
    delete_pending(_BUCKET, upload_id)
    LOGGER.info("Saved %d entries for upload %s at %s", len(entries), upload_id, uri)
    return _json(200, {"added": len(entries), "receipt_s3_uri": uri})


def _read_entries(raw: Any) -> list[LedgerEntry]:
    """Check the entries of a save from the upload review. Raise a 400 with every problem."""
    if not isinstance(raw, list) or not raw:
        raise _BadRequestError("entries must be a list with at least one entry")

    rules = _row_rules()
    errors: list[FieldError] = []
    entries: list[LedgerEntry] = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            errors.append(FieldError(index, None, "entry", "Each entry must be an object"))
            continue
        values: dict[str, str] = {}
        for name in _ENTRY_FIELDS:
            value = item.get(name, "")
            if not isinstance(value, str):
                errors.append(FieldError(index, None, name, "The value must be text"))
                continue
            values[name] = value.strip()
            problem = check_field(name, values[name], rules)
            if problem:
                errors.append(FieldError(index, None, name, problem))
        if len(values) < len(_ENTRY_FIELDS):
            continue

        for name, message in _entry_problems(values):
            errors.append(FieldError(index, None, name, message))
        if not errors:
            entries.append(
                LedgerEntry(
                    service_date=date.fromisoformat(values["service_date"]) if values["service_date"] else None,
                    payment_date=date.fromisoformat(values["payment_date"]) if values["payment_date"] else None,
                    provider=values["provider"],
                    patient=values["patient"],
                    category=values["category"],
                    description=values["description"],
                    amount=float(values["amount"]),
                    receipt_s3_uri="",
                )
            )

    if errors:
        raise LedgerValidationError(errors)
    return entries


def _entry_problems(values: dict[str, str]) -> list[tuple[str, str]]:
    """The rules for a new entry beyond the field formats."""
    problems: list[tuple[str, str]] = []
    if not values["provider"]:
        problems.append(("provider", "Enter the provider"))
    if not values["amount"]:
        problems.append(("amount", "Enter the amount"))
    if not values["service_date"] and not values["payment_date"]:
        problems.append(("service_date", "Enter the service date or the payment date"))
    effective = values["service_date"] or values["payment_date"]
    if (
        effective
        and check_field("service_date", effective, _row_rules()) is None
        and date.fromisoformat(effective) < EARLIEST_ELIGIBLE_DATE
    ):
        problems.append(
            ("service_date", f"The date is before the HSA account opened ({EARLIEST_ELIGIBLE_DATE.isoformat()})")
        )
    return problems


# --- The drift detector ---


def _get_drift() -> dict[str, Any]:
    """Compare the stored receipts with the ledger, in both directions."""
    keys = list_receipt_keys(_BUCKET)
    stored = {receipt_uri(_BUCKET, key) for key in keys}
    rows = parse_ledger(fetch_ledger_snapshot(_BUCKET).csv)
    referenced = {row.receipt_s3_uri for row in rows if row.receipt_s3_uri}
    return _json(
        200,
        {
            "receipt_count": len(stored),
            "row_count": len(rows),
            "orphaned": sorted(stored - referenced),
            "broken": [row_to_json(row) for row in rows if row.receipt_s3_uri not in stored],
        },
    )


# --- Helpers ---


def _row_rules() -> RowRules:
    return RowRules(
        patients=_patients(),
        is_receipt_uri=lambda uri: receipt_key_from_uri(_BUCKET, uri) is not None,
    )


def _patients() -> tuple[str, ...]:
    return parse_patients(get_ssm_param(_SSM_PATIENTS_PARAM))


def _filename(body: dict[str, Any]) -> str:
    filename = body.get("filename")
    if not isinstance(filename, str) or not filename.strip() or len(filename) > _MAX_FILENAME_LENGTH:
        raise _BadRequestError(f"filename must be text of 1 to {_MAX_FILENAME_LENGTH} characters")
    return filename.strip()


def _content_type(body: dict[str, Any]) -> str:
    content_type = body.get("content_type")
    if content_type not in RECEIPT_CONTENT_TYPES:
        raise _BadRequestError(f"content_type must be one of: {', '.join(sorted(RECEIPT_CONTENT_TYPES))}")
    return content_type


def _json_body(event: dict[str, Any]) -> dict[str, Any]:
    raw = event.get("body") or ""
    if event.get("isBase64Encoded") and raw:
        raw = base64.b64decode(raw).decode("utf-8")
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise _BadRequestError("The request body must be JSON") from exc
    if not isinstance(body, dict):
        raise _BadRequestError("The request body must be a JSON object")
    return body


def _json(status: int, body: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {**_SECURITY_HEADERS, "Content-Type": "application/json"},
        "body": json.dumps(body),
    }


def _text(status: int, message: str) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {**_SECURITY_HEADERS, "Content-Type": "text/plain"},
        "body": message,
    }

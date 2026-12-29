"""S3 operations. They store a receipt, and they read and write the ledger."""

import json
import re
from dataclasses import dataclass
from typing import Any

import boto3
from botocore.exceptions import ClientError

_S3_CLIENT = boto3.client("s3")

_LEDGER_KEY = "ledger/hsa-receipts.csv"
_PENDING_PREFIX = "pending/"
_RAW_UPLOAD_PREFIX = "raw-uploads/"
_RECEIPT_PREFIX = "receipts/"
_EMAIL_SOURCE_PREFIX = "email-sources/"
_RENDER_PREFIX = "render/"

# The render Lambda uses its URLs at once, and it stops after 60 seconds.
_RENDER_URL_SECONDS = 120

# The S3 error codes for a conditional write that lost. 412 means that the object changed. 409
# means that another conditional write to the same key ran at the same time.
_CONDITIONAL_WRITE_ERRORS = frozenset({"PreconditionFailed", "ConditionalRequestConflict"})


class LedgerConflictError(Exception):
    """The ledger changed after the caller read it. The caller must read it again."""


@dataclass(frozen=True)
class LedgerSnapshot:
    """The ledger as one read saw it. `etag` is None when no ledger exists yet."""

    csv: str | None
    etag: str | None


def fetch_raw_email(bucket: str, key: str) -> bytes:
    """Fetch a raw email from S3."""
    response = _S3_CLIENT.get_object(Bucket=bucket, Key=key)
    return response["Body"].read()


def store_receipt(bucket: str, pdf_data: bytes, receipt_date: str, provider: str, short_description: str) -> str:
    """Put a PDF/A receipt in S3. Return the S3 URI.

    Naming: receipts/{year}/{date}_{provider}_{short_description}.pdf
    Appends _2, _3, etc. on collisions.
    """
    receipt_key = _free_receipt_key(bucket, receipt_date, provider, short_description)
    _S3_CLIENT.put_object(Bucket=bucket, Key=receipt_key, Body=pdf_data, ContentType="application/pdf")
    return f"s3://{bucket}/{receipt_key}"


def email_source_key(receipt_key: str) -> str:
    """Return the key of the raw email that belongs to a receipt. It has the year and the name of the PDF."""

    return f"{_EMAIL_SOURCE_PREFIX}{receipt_key.removeprefix(_RECEIPT_PREFIX).removesuffix('.pdf')}.eml"


def store_email_source(bucket: str, uri: str, raw_email: bytes) -> None:
    """Keep the raw email of a receipt that the app made from an email body. It never expires."""

    receipt_key = receipt_key_from_uri(bucket, uri)
    if receipt_key is None:
        raise ValueError(f"{uri} is not a receipt in this bucket")
    _S3_CLIENT.put_object(
        Bucket=bucket, Key=email_source_key(receipt_key), Body=raw_email, ContentType="message/rfc822"
    )


def store_render_input(bucket: str, render_id: str, html: str) -> None:
    """Put the HTML of an email body in render/ for the render Lambda."""

    _S3_CLIENT.put_object(
        Bucket=bucket,
        Key=f"{_RENDER_PREFIX}{render_id}.html",
        Body=html.encode("utf-8"),
        ContentType="text/html; charset=utf-8",
    )


def generate_presigned_render_urls(bucket: str, render_id: str) -> dict[str, str]:
    """Return the event of the render Lambda: one URL to read the HTML, and one URL to write the PDF."""

    return {
        "html_url": _S3_CLIENT.generate_presigned_url(
            "get_object",
            Params={"Bucket": bucket, "Key": f"{_RENDER_PREFIX}{render_id}.html"},
            ExpiresIn=_RENDER_URL_SECONDS,
        ),
        "pdf_url": _S3_CLIENT.generate_presigned_url(
            "put_object",
            Params={"Bucket": bucket, "Key": f"{_RENDER_PREFIX}{render_id}.pdf", "ContentType": "application/pdf"},
            ExpiresIn=_RENDER_URL_SECONDS,
        ),
    }


def fetch_rendered_pdf(bucket: str, render_id: str) -> bytes:
    """Fetch the PDF that the render Lambda made."""

    response = _S3_CLIENT.get_object(Bucket=bucket, Key=f"{_RENDER_PREFIX}{render_id}.pdf")
    return response["Body"].read()


def _free_receipt_key(bucket: str, receipt_date: str, provider: str, short_description: str) -> str:
    """Return a receipt key that no object uses yet."""
    year = receipt_date[:4]
    provider_slug = _sanitize(provider)
    desc_slug = _sanitize(short_description)
    base_name = f"{receipt_date}_{provider_slug}_{desc_slug}"

    receipt_key = f"{_RECEIPT_PREFIX}{year}/{base_name}.pdf"
    counter = 2
    while _key_exists(bucket, receipt_key):
        receipt_key = f"{_RECEIPT_PREFIX}{year}/{base_name}_{counter}.pdf"
        counter += 1
    return receipt_key


def receipt_uri(bucket: str, key: str) -> str:
    """Return the S3 URI that the ledger stores for a receipt key."""
    return f"s3://{bucket}/{key}"


def receipt_key_from_uri(bucket: str, uri: str) -> str | None:
    """Return the receipt key of a ledger URI, or None if the URI is not a receipt in this bucket."""
    prefix = f"s3://{bucket}/"
    if not uri.startswith(prefix):
        return None
    key = uri[len(prefix) :]
    if not key.startswith(_RECEIPT_PREFIX) or ".." in key.split("/"):
        return None
    return key


def fetch_ledger_snapshot(bucket: str) -> LedgerSnapshot:
    """Get the CSV ledger and its ETag. A later conditional write uses the ETag."""
    try:
        response = _S3_CLIENT.get_object(Bucket=bucket, Key=_LEDGER_KEY)
    except ClientError as e:
        if e.response["Error"]["Code"] == "NoSuchKey":
            return LedgerSnapshot(csv=None, etag=None)
        raise
    return LedgerSnapshot(csv=response["Body"].read().decode("utf-8"), etag=response["ETag"])


def store_ledger_if_unchanged(bucket: str, ledger_data: str, etag: str | None) -> str:
    """Write the ledger only if it is still the version with `etag`. Return the new ETag.

    `etag` None means that no ledger existed at the read. The write then succeeds only if no
    ledger exists yet. Raise `LedgerConflictError` if another write came first.
    """
    body = ledger_data.encode("utf-8")
    try:
        if etag is None:
            response = _S3_CLIENT.put_object(
                Bucket=bucket, Key=_LEDGER_KEY, Body=body, ContentType="text/csv", IfNoneMatch="*"
            )
        else:
            response = _S3_CLIENT.put_object(
                Bucket=bucket, Key=_LEDGER_KEY, Body=body, ContentType="text/csv", IfMatch=etag
            )
    except ClientError as e:
        if e.response["Error"]["Code"] in _CONDITIONAL_WRITE_ERRORS:
            raise LedgerConflictError("The ledger changed after it was read") from e
        raise
    return response["ETag"]


def fetch_upload(bucket: str, key: str) -> bytes:
    """Fetch an uploaded file from S3."""
    response = _S3_CLIENT.get_object(Bucket=bucket, Key=key)
    return response["Body"].read()


def is_raw_upload_key(key: str) -> bool:
    """Return True if `key` is a key that a presigned upload can make."""
    return key.startswith(_RAW_UPLOAD_PREFIX) and "/" not in key[len(_RAW_UPLOAD_PREFIX) :]


def raw_upload_key(upload_name: str, extension: str) -> str:
    """Return the key for a new browser upload."""
    return f"{_RAW_UPLOAD_PREFIX}{upload_name}.{extension}"


def generate_presigned_upload(bucket: str, key: str, content_type: str, max_bytes: int) -> dict[str, Any]:
    """Make a presigned POST for one browser upload. S3 itself refuses a larger file or another type."""
    return _S3_CLIENT.generate_presigned_post(
        Bucket=bucket,
        Key=key,
        Fields={"Content-Type": content_type},
        Conditions=[
            {"Content-Type": content_type},
            ["content-length-range", 1, max_bytes],
        ],
        ExpiresIn=300,
    )


def object_size(bucket: str, key: str) -> int | None:
    """Return the size of an object in bytes, or None if it does not exist."""
    try:
        response = _S3_CLIENT.head_object(Bucket=bucket, Key=key)
    except ClientError as e:
        if e.response["Error"]["Code"] in ("404", "NoSuchKey", "NotFound"):
            return None
        raise
    return response["ContentLength"]


def store_pending(bucket: str, upload_id: str, pdf_data: bytes, metadata: dict[str, str]) -> None:
    """Put an analyzed receipt in pending/. It waits there until the user saves or discards it."""
    _S3_CLIENT.put_object(
        Bucket=bucket, Key=f"{_PENDING_PREFIX}{upload_id}.pdf", Body=pdf_data, ContentType="application/pdf"
    )
    _S3_CLIENT.put_object(
        Bucket=bucket,
        Key=f"{_PENDING_PREFIX}{upload_id}.json",
        Body=json.dumps(metadata).encode("utf-8"),
        ContentType="application/json",
    )


def fetch_pending_metadata(bucket: str, upload_id: str) -> dict[str, str] | None:
    """Return the metadata of a pending receipt, or None if it is gone."""
    try:
        response = _S3_CLIENT.get_object(Bucket=bucket, Key=f"{_PENDING_PREFIX}{upload_id}.json")
    except ClientError as e:
        if e.response["Error"]["Code"] == "NoSuchKey":
            return None
        raise
    return json.loads(response["Body"].read())


def promote_pending(bucket: str, upload_id: str, receipt_date: str, provider: str, short_description: str) -> str:
    """Copy a pending receipt to receipts/, and return its new S3 URI. The pending objects stay."""
    receipt_key = _free_receipt_key(bucket, receipt_date, provider, short_description)
    _S3_CLIENT.copy_object(
        Bucket=bucket,
        Key=receipt_key,
        CopySource={"Bucket": bucket, "Key": f"{_PENDING_PREFIX}{upload_id}.pdf"},
        ContentType="application/pdf",
        MetadataDirective="REPLACE",
    )
    return receipt_uri(bucket, receipt_key)


def delete_pending(bucket: str, upload_id: str) -> None:
    """Delete the objects of a pending receipt."""
    _S3_CLIENT.delete_objects(
        Bucket=bucket,
        Delete={
            "Objects": [
                {"Key": f"{_PENDING_PREFIX}{upload_id}.pdf"},
                {"Key": f"{_PENDING_PREFIX}{upload_id}.json"},
            ],
            "Quiet": True,
        },
    )


def generate_presigned_receipt_url(bucket: str, key: str) -> str:
    """Make a presigned GET URL for a receipt PDF. The browser shows it in the page."""
    return _S3_CLIENT.generate_presigned_url(
        "get_object",
        Params={
            "Bucket": bucket,
            "Key": key,
            "ResponseContentDisposition": "inline",
        },
        ExpiresIn=300,
    )


def list_receipt_keys(bucket: str) -> list[str]:
    """Return every S3 key under the receipts/ prefix."""
    keys: list[str] = []
    paginator = _S3_CLIENT.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix="receipts/"):
        for obj in page.get("Contents", []):
            keys.append(obj["Key"])
    return keys


def delete_object(bucket: str, key: str) -> None:
    """Delete a single object from S3."""
    _S3_CLIENT.delete_object(Bucket=bucket, Key=key)


def tag_raw_email(bucket: str, key: str) -> None:
    """Mark a raw email as done. S3 then deletes it after 7 days, and not after 30."""
    _S3_CLIENT.put_object_tagging(
        Bucket=bucket,
        Key=key,
        Tagging={"TagSet": [{"Key": "status", "Value": "processed"}]},
    )


def _key_exists(bucket: str, key: str) -> bool:
    """Return True if this S3 key exists already."""
    try:
        _S3_CLIENT.head_object(Bucket=bucket, Key=key)
    except ClientError as e:
        if e.response["Error"]["Code"] == "404":
            return False
        raise
    return True


def _sanitize(text: str) -> str:
    """Make text safe for an S3 key. Each character that is not a letter or a digit becomes an underscore."""
    sanitized = re.sub(r"[^A-Za-z0-9]+", "_", text.strip())
    return sanitized.strip("_")

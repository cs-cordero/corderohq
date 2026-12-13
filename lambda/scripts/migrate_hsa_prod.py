"""Copy the prod HSA receipts and the ledger from the old bucket to the new prod bucket, and check the copy.

The cutover runbook in the HSA integration plan runs these commands, in this order:

    cd lambda
    uv run python scripts/migrate_hsa_prod.py copy      # copy each receipt that the new bucket does not have yet
    uv run python scripts/migrate_hsa_prod.py ledger    # copy the ledger, with the new bucket name in each URI
    uv run python scripts/migrate_hsa_prod.py verify    # compare the receipts, the ledger, and the drift
    uv run python scripts/migrate_hsa_prod.py verify --rows-only            # the row checks on the old ledger
    uv run python scripts/migrate_hsa_prod.py verify --rows-only --bucket new

The script never deletes, and it never writes to the old bucket. `copy` and `verify` can run again at any time.
`ledger` writes the new ledger only if the new bucket has no ledger yet. If the new ledger exists with the same
content, it does nothing. If the new ledger exists with other content, it stops.

`copy` copies the current version of each object under `receipts/`. The old bucket keeps the full version history,
as the frozen backup.
"""

import argparse
import csv
import io
import sys
from dataclasses import dataclass, fields, replace
from typing import TYPE_CHECKING

import boto3
from botocore.exceptions import ClientError

from corderohq.archiver.fields import parse_patients
from corderohq.archiver.ledger import LEDGER_HEADERS
from corderohq.archiver.ledger_rows import LedgerRow, RowRules, check_field, parse_ledger
from corderohq.aws.s3 import receipt_key_from_uri

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client

_REGION = "us-east-1"
_LEDGER_KEY = "ledger/hsa-receipts.csv"
_RECEIPT_PREFIX = "receipts/"
_PATIENTS_PARAM = "/hsa/prod/patients"
_URI_COLUMN = LEDGER_HEADERS.index("Receipt S3 URI")

# The fields that a ledger save checks. The server owns `id` and `dup`.
_CHECKED_FIELDS = tuple(f.name for f in fields(LedgerRow) if f.name not in ("id", "dup"))


@dataclass(frozen=True)
class StoredObject:
    size: int
    etag: str


class MigrationError(Exception):
    """A condition that stops the migration. The message tells the user what to do."""


def bucket_prefix(bucket: str) -> str:
    return f"s3://{bucket}/"


def rewrite_ledger_csv(ledger_csv: str, old_bucket: str, new_bucket: str) -> tuple[str, int, list[str]]:
    """Return the ledger with each receipt URI of the old bucket changed to the new bucket.

    No other cell changes. The header must be exactly the ledger header, so that no column can go missing. Return
    the new CSV, the count of changed URIs, and each URI that is not empty and not in the old bucket.
    """

    text = ledger_csv.replace("\r\n", "\n").replace("\r", "\n")
    records = list(csv.reader(io.StringIO(text)))
    if not records or records[0] != LEDGER_HEADERS:
        found = records[0] if records else []
        raise MigrationError(
            f"The ledger header is not the expected header.\nExpected: {LEDGER_HEADERS}\nFound:    {found}"
        )

    old_prefix, new_prefix = bucket_prefix(old_bucket), bucket_prefix(new_bucket)
    changed = 0
    foreign: list[str] = []
    for number, record in enumerate(records[1:], start=2):
        if len(record) != len(LEDGER_HEADERS):
            raise MigrationError(f"Line {number} of the ledger has {len(record)} cells, not {len(LEDGER_HEADERS)}")
        uri = record[_URI_COLUMN]
        if uri.startswith(old_prefix):
            record[_URI_COLUMN] = new_prefix + uri[len(old_prefix) :]
            changed += 1
        elif uri:
            foreign.append(uri)

    out = io.StringIO()
    csv.writer(out, lineterminator="\n").writerows(records)
    return out.getvalue(), changed, foreign


def compare_ledgers(
    old_rows: list[LedgerRow], new_rows: list[LedgerRow], old_bucket: str, new_bucket: str
) -> list[str]:
    """Return each difference between the two ledgers, other than the bucket name in a receipt URI."""

    problems: list[str] = []
    if len(old_rows) != len(new_rows):
        problems.append(f"The old ledger has {len(old_rows)} rows, and the new ledger has {len(new_rows)}")
    old_prefix, new_prefix = bucket_prefix(old_bucket), bucket_prefix(new_bucket)
    for index, (old, new) in enumerate(zip(old_rows, new_rows, strict=False)):
        expected = old
        if old.receipt_s3_uri.startswith(old_prefix):
            expected = replace(old, receipt_s3_uri=new_prefix + old.receipt_s3_uri[len(old_prefix) :])
        for name in (f.name for f in fields(LedgerRow)):
            if getattr(expected, name) != getattr(new, name):
                problems.append(
                    f"Row {index + 1} (id {old.id}), {name}: expected {getattr(expected, name)!r}, "
                    f"found {getattr(new, name)!r}"
                )
    return problems


def drift(stored_keys: set[str], rows: list[LedgerRow], bucket: str) -> tuple[set[str], set[int]]:
    """Return the keys of the orphaned receipts and the ids of the rows with a broken receipt reference."""

    referenced = {receipt_key_from_uri(bucket, row.receipt_s3_uri) for row in rows if row.receipt_s3_uri}
    orphaned = stored_keys - {key for key in referenced if key is not None}
    broken = {row.id for row in rows if receipt_key_from_uri(bucket, row.receipt_s3_uri) not in stored_keys}
    return orphaned, broken


def row_problems(rows: list[LedgerRow], rules: RowRules) -> list[str]:
    """Return each problem that a web save of the ledger would refuse: the server checks of each field, and the ids."""

    problems: list[str] = []
    seen: set[int] = set()
    for row in rows:
        if row.id in seen:
            problems.append(f"Row id {row.id}: the id is in the ledger more than one time")
        seen.add(row.id)
        for name in _CHECKED_FIELDS:
            problem = check_field(name, getattr(row, name).strip(), rules)
            if problem:
                problems.append(f"Row id {row.id}, {name} {getattr(row, name)!r}: {problem}")
    return problems


def compare_receipts(old: dict[str, StoredObject], new: dict[str, StoredObject]) -> list[str]:
    """Return each receipt of the old bucket that the new bucket does not hold with the same size and ETag."""

    problems: list[str] = []
    for key, source in sorted(old.items()):
        copy = new.get(key)
        if copy is None:
            problems.append(f"Missing in the new bucket: {key}")
        elif copy != source:
            problems.append(f"Different in the new bucket: {key} (old {source}, new {copy})")
    return problems


def _list_receipts(s3: "S3Client", bucket: str) -> dict[str, StoredObject]:
    objects: dict[str, StoredObject] = {}
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=_RECEIPT_PREFIX):
        for item in page.get("Contents", []):
            objects[item["Key"]] = StoredObject(size=item["Size"], etag=item["ETag"])
    return objects


def _read_ledger(s3: "S3Client", bucket: str) -> str | None:
    try:
        response = s3.get_object(Bucket=bucket, Key=_LEDGER_KEY)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "NoSuchKey":
            return None
        raise
    return response["Body"].read().decode("utf-8")


def _rules(bucket: str) -> RowRules:
    ssm = boto3.client("ssm", region_name=_REGION)
    patients = parse_patients(ssm.get_parameter(Name=_PATIENTS_PARAM, WithDecryption=True)["Parameter"]["Value"])
    return RowRules(patients=patients, is_receipt_uri=lambda uri: receipt_key_from_uri(bucket, uri) is not None)


def _copy(s3: "S3Client", old_bucket: str, new_bucket: str) -> None:
    old = _list_receipts(s3, old_bucket)
    new = _list_receipts(s3, new_bucket)
    copied = skipped = 0
    for key, source in sorted(old.items()):
        if new.get(key) == source:
            skipped += 1
            continue
        s3.copy_object(Bucket=new_bucket, Key=key, CopySource={"Bucket": old_bucket, "Key": key})
        copied += 1
        print(f"Copied {key}")
    print(f"\nReceipts in the old bucket: {len(old)}. Copied now: {copied}. Already in the new bucket: {skipped}.")


def _ledger(s3: "S3Client", old_bucket: str, new_bucket: str) -> None:
    old_csv = _read_ledger(s3, old_bucket)
    if old_csv is None:
        raise MigrationError(f"The old bucket has no ledger at {_LEDGER_KEY}")
    new_csv, changed, foreign = rewrite_ledger_csv(old_csv, old_bucket, new_bucket)
    for uri in foreign:
        print(f"Not changed, because it is not in the old bucket: {uri}")

    existing = _read_ledger(s3, new_bucket)
    if existing is not None:
        if existing == new_csv:
            print("The new bucket has this ledger already. Nothing to do.")
            return
        raise MigrationError("The new bucket has a ledger with other content. Stop, and compare the two ledgers.")

    s3.put_object(Bucket=new_bucket, Key=_LEDGER_KEY, Body=new_csv.encode("utf-8"), IfNoneMatch="*")
    print(f"Wrote the new ledger: {len(parse_ledger(new_csv))} rows, {changed} receipt URIs changed.")


def _verify(s3: "S3Client", old_bucket: str, new_bucket: str) -> bool:
    ok = True

    print("== Receipts")
    old_receipts = _list_receipts(s3, old_bucket)
    new_receipts = _list_receipts(s3, new_bucket)
    problems = compare_receipts(old_receipts, new_receipts)
    for problem in problems:
        print(problem)
    extra = sorted(set(new_receipts) - set(old_receipts))
    for key in extra:
        print(f"Only in the new bucket (not an error): {key}")
    print(f"Old: {len(old_receipts)}. New: {len(new_receipts)}. Problems: {len(problems)}.")
    ok = ok and not problems

    print("\n== Ledger")
    old_csv = _read_ledger(s3, old_bucket)
    new_csv = _read_ledger(s3, new_bucket)
    if old_csv is None or new_csv is None:
        print("A ledger is missing: run the ledger command first.")
        return False
    rewrite_ledger_csv(old_csv, old_bucket, new_bucket)  # The header check.
    old_rows, new_rows = parse_ledger(old_csv), parse_ledger(new_csv)
    problems = compare_ledgers(old_rows, new_rows, old_bucket, new_bucket)
    for problem in problems:
        print(problem)
    print(f"Old rows: {len(old_rows)}. New rows: {len(new_rows)}. Problems: {len(problems)}.")
    ok = ok and not problems

    print("\n== Drift")
    old_orphaned, old_broken = drift(set(old_receipts), old_rows, old_bucket)
    new_orphaned, new_broken = drift(set(new_receipts), new_rows, new_bucket)
    print(f"Old: {len(old_orphaned)} orphaned receipts, {len(old_broken)} broken references.")
    print(f"New: {len(new_orphaned)} orphaned receipts, {len(new_broken)} broken references.")
    if (old_orphaned, old_broken) != (new_orphaned - set(extra), new_broken):
        print("The drift result is not the same.")
        ok = False

    print("\n== Row checks (the new ledger)")
    _print_row_problems(new_rows, _rules(new_bucket))

    print("\nRESULT: " + ("OK" if ok else "FAILED. Stop, and go to the rollback."))
    return ok


def _print_row_problems(rows: list[LedgerRow], rules: RowRules) -> None:
    problems = row_problems(rows, rules)
    for problem in problems:
        print(problem)
    if problems:
        print(f"{len(problems)} problems. A web save refuses the ledger until each row is correct.")
    else:
        print(f"All {len(rows)} rows pass the checks of a web save.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Copy the prod HSA data to the new prod bucket, and check it.")
    parser.add_argument("command", choices=["copy", "ledger", "verify"])
    parser.add_argument("--rows-only", action="store_true", help="verify: only the row checks of one ledger")
    parser.add_argument("--bucket", choices=["old", "new"], default="old", help="verify --rows-only: which ledger")
    args = parser.parse_args()

    account = boto3.client("sts", region_name=_REGION).get_caller_identity()["Account"]
    old_bucket = f"hsa-receipts-{account}-{_REGION}"
    new_bucket = f"corderohq-hsa-receipts-prod-{account}-{_REGION}"
    print(f"Old bucket (read only): {old_bucket}\nNew bucket:             {new_bucket}\n")
    s3: S3Client = boto3.client("s3", region_name=_REGION)

    try:
        if args.command == "copy":
            _copy(s3, old_bucket, new_bucket)
        elif args.command == "ledger":
            _ledger(s3, old_bucket, new_bucket)
        elif args.rows_only:
            bucket = old_bucket if args.bucket == "old" else new_bucket
            ledger_csv = _read_ledger(s3, bucket)
            if ledger_csv is None:
                raise MigrationError(f"{bucket} has no ledger")
            _print_row_problems(parse_ledger(ledger_csv), _rules(bucket))
        elif not _verify(s3, old_bucket, new_bucket):
            return 1
    except MigrationError as exc:
        print(f"STOP: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

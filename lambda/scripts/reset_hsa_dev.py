"""Empty the dev HSA bucket, then fill it with a false ledger and false PDF receipts.

The false data lets each HSA page show real-looking data on dev:

- Ledger: about 20 rows across the last 8 months, with every category, a mix of Reimbursed Yes and No, one
  receipt with two rows, and one row that the duplicate check marked.
- Receipts: a small PDF for each receipt, with the provider, the date, the patient, and the amount.
- Drift: one orphaned receipt that no row uses, one row that points to a receipt that does not exist, and one
  row with no receipt.

The patient names come from the SSM parameter `/hsa/dev/patients`, so they are false names. The dates are relative
to the day when the script runs. The amounts come from a random generator with a fixed seed, so two runs on the same
day give the same data.

The script deletes every object version in the dev bucket first, so the bucket holds the false data and nothing
else. It refuses a bucket without `-dev-` in its name, and it needs `--confirm`:

    cd lambda
    uv run python scripts/reset_hsa_dev.py --confirm
"""

import argparse
import random
import re
from dataclasses import dataclass
from datetime import date, timedelta
from typing import TYPE_CHECKING

import boto3

from corderohq.archiver.fields import Category, Reimbursed, parse_patients
from corderohq.archiver.ledger_rows import LedgerRow, RowRules, check_field, render_ledger
from corderohq.archiver.limits import EARLIEST_ELIGIBLE_DATE

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client
    from mypy_boto3_s3.type_defs import ObjectIdentifierTypeDef

_REGION = "us-east-1"
_PATIENTS_PARAM = "/hsa/dev/patients"
_LEDGER_KEY = "ledger/hsa-receipts.csv"
_SEED = 20250127


@dataclass(frozen=True)
class _RowTemplate:
    """One row of the false ledger.

    `days_ago` sets the service date. `paid_after` is the number of days from the service date to the payment date,
    or None for no payment date. `patient` is an index into the patient list, so the rows work with any false names.
    The amount is a random value from `low` to `high`.
    """

    days_ago: int
    paid_after: int | None
    provider: str
    patient: int
    category: Category
    description: str
    low: float
    high: float


# The rows of the false ledger, oldest first.
_ROW_TEMPLATES = [
    _RowTemplate(230, 14, "Riverbend Family Medicine", 0, Category.MEDICAL, "Annual physical copay", 25, 40),
    _RowTemplate(221, 0, "Maple Street Pharmacy", 1, Category.PHARMACY, "Prescription refill", 8, 30),
    _RowTemplate(205, 21, "Bright Smile Dental", 1, Category.DENTAL, "Cleaning and exam", 60, 120),
    _RowTemplate(190, 30, "Clearview Eye Care", 0, Category.VISION, "Eye exam", 75, 140),
    _RowTemplate(176, 0, "Maple Street Pharmacy", 0, Category.PHARMACY, "Allergy medicine", 10, 25),
    _RowTemplate(160, 18, "Northside Imaging Center", 1, Category.LAB_IMAGING, "X-ray, left wrist", 90, 260),
    _RowTemplate(152, 9, "Harbor Counseling Group", 0, Category.MENTAL_HEALTH, "Therapy session", 40, 90),
    _RowTemplate(138, 25, "Riverbend Family Medicine", 1, Category.MEDICAL, "Sick visit copay", 25, 40),
    _RowTemplate(124, 0, "Quick Care Clinic", 1, Category.MEDICAL, "Urgent care visit", 50, 150),
    _RowTemplate(110, 12, "Bright Smile Dental", 0, Category.DENTAL, "Filling", 110, 240),
    _RowTemplate(96, 0, "Corner Drug Store", 0, Category.OTHER, "First aid supplies", 12, 40),
    _RowTemplate(81, 16, "Valley Lab Services", 0, Category.LAB_IMAGING, "Blood panel", 30, 180),
    _RowTemplate(67, 7, "Harbor Counseling Group", 0, Category.MENTAL_HEALTH, "Therapy session", 40, 90),
    _RowTemplate(52, 0, "Clearview Eye Care", 1, Category.VISION, "Contact lenses", 80, 200),
    _RowTemplate(38, 20, "Riverbend Family Medicine", 0, Category.MEDICAL, "Follow-up visit copay", 25, 40),
    _RowTemplate(24, 0, "Maple Street Pharmacy", 1, Category.PHARMACY, "Antibiotic", 5, 20),
    _RowTemplate(10, None, "Bright Smile Dental", 1, Category.DENTAL, "Cleaning and exam", 60, 120),
]

# The age in days below which a row is not reimbursed yet. The older rows are reimbursed, except some.
_REIMBURSED_AFTER_DAYS = 100


@dataclass
class _Receipt:
    """One false receipt: its key in the bucket, and the lines of text on its page."""

    key: str
    lines: list[str]


def main() -> None:
    """Empty the dev bucket, then write the false ledger and receipts."""
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--confirm", action="store_true", help="delete and replace all dev HSA data")
    args = parser.parse_args()

    account = boto3.client("sts").get_caller_identity()["Account"]
    bucket = f"corderohq-hsa-receipts-dev-{account}-{_REGION}"
    if "-dev-" not in bucket:
        raise SystemExit(f"Refusing to write to {bucket}: it is not a dev bucket")

    if not args.confirm:
        print(f"This deletes ALL objects and ALL object versions from the dev HSA bucket {bucket},")
        print("and writes false data.")
        print("Run it again with --confirm to proceed.")
        raise SystemExit(1)

    ssm = boto3.client("ssm", region_name=_REGION)
    patients = parse_patients(ssm.get_parameter(Name=_PATIENTS_PARAM)["Parameter"]["Value"])
    s3 = boto3.client("s3", region_name=_REGION)

    print(f"Emptying {bucket}...")
    print(f"  deleted {_empty_bucket(s3, bucket)} object versions")

    today = date.today()
    rows, receipts = _build_data(bucket, patients, today)
    _check_rows(rows, bucket, patients)

    print(f"Writing {len(receipts)} receipts and {len(rows)} ledger rows...")
    for receipt in receipts:
        s3.put_object(Bucket=bucket, Key=receipt.key, Body=_receipt_pdf(receipt.lines), ContentType="application/pdf")
    s3.put_object(Bucket=bucket, Key=_LEDGER_KEY, Body=render_ledger(rows).encode("utf-8"), ContentType="text/csv")

    print(f"  patients: {', '.join(patients)}")
    print("  drift: 1 orphaned receipt, 1 broken reference, 1 row with no receipt")
    print("Done.")


def _empty_bucket(s3: "S3Client", bucket: str) -> int:
    """Delete every object version and delete marker in the bucket. Return the count."""
    count = 0
    for page in s3.get_paginator("list_object_versions").paginate(Bucket=bucket):
        versions = [*page.get("Versions", []), *page.get("DeleteMarkers", [])]
        targets: list[ObjectIdentifierTypeDef] = [
            {"Key": item["Key"], "VersionId": item["VersionId"]} for item in versions
        ]
        if targets:
            s3.delete_objects(Bucket=bucket, Delete={"Objects": targets, "Quiet": True})
            count += len(targets)
    return count


def _build_data(bucket: str, patients: tuple[str, ...], today: date) -> tuple[list[LedgerRow], list[_Receipt]]:
    """Make the ledger rows and the receipts, with the drift cases."""
    rng = random.Random(f"{_SEED}-{today.isoformat()}")
    # The last name of the list is always UNKNOWN. The false rows use the other names.
    real_patients = list(patients[:-1])
    rows: list[LedgerRow] = []
    receipts: list[_Receipt] = []

    def add_row(
        service: date,
        paid: date | None,
        provider: str,
        patient: str,
        category: str,
        description: str,
        amount: str,
        uri: str,
        reimbursed: Reimbursed,
        notes: str = "",
        dup: str = "",
    ) -> None:
        rows.append(
            LedgerRow(
                id=len(rows) + 1,
                service_date=service.isoformat(),
                payment_date=paid.isoformat() if paid else "",
                provider=provider,
                patient=patient,
                category=category,
                description=description,
                amount=amount,
                receipt_s3_uri=uri,
                reimbursed=reimbursed.value,
                created=(paid or service).isoformat(),
                notes=notes,
                dup=dup,
            )
        )

    for template in _ROW_TEMPLATES:
        service = max(today - timedelta(days=template.days_ago), EARLIEST_ELIGIBLE_DATE)
        paid = None if template.paid_after is None else service + timedelta(days=template.paid_after)
        patient = real_patients[template.patient % len(real_patients)]
        amount = f"{rng.uniform(template.low, template.high):.2f}"
        old_enough = template.days_ago > _REIMBURSED_AFTER_DAYS
        reimbursed = Reimbursed.YES if old_enough and rng.random() < 0.8 else Reimbursed.NO

        receipt = _receipt_for(service, template.provider, template.description, patient, amount)
        receipts.append(receipt)
        add_row(
            service,
            paid,
            template.provider,
            patient,
            template.category.value,
            template.description,
            amount,
            f"s3://{bucket}/{receipt.key}",
            reimbursed,
        )

    # One receipt with two rows: a pharmacy visit for two patients.
    service = today - timedelta(days=45)
    first, second = real_patients[0], real_patients[1 % len(real_patients)]
    amounts = [f"{rng.uniform(6, 25):.2f}", f"{rng.uniform(6, 25):.2f}"]
    shared = _receipt_for(
        service, "Maple Street Pharmacy", "Two prescriptions", f"{first} and {second}", f"{amounts[0]} + {amounts[1]}"
    )
    receipts.append(shared)
    for patient, amount in zip((first, second), amounts, strict=True):
        add_row(
            service,
            service,
            "Maple Street Pharmacy",
            patient,
            Category.PHARMACY.value,
            "Prescription",
            amount,
            f"s3://{bucket}/{shared.key}",
            Reimbursed.NO,
        )

    # A row that the duplicate check marked: the same visit as an earlier row, sent two times.
    original = next(row for row in rows if row.description == "Follow-up visit copay")
    add_row(
        date.fromisoformat(original.service_date),
        date.fromisoformat(original.payment_date),
        original.provider,
        original.patient,
        original.category,
        original.description,
        original.amount,
        original.receipt_s3_uri,
        Reimbursed.NO,
        dup="85",
    )

    # The drift cases. A broken reference: the row points to a receipt that does not exist.
    service = today - timedelta(days=60)
    missing_key = f"receipts/{service.year}/{service.isoformat()}_Quick_Care_Clinic_Missing_receipt.pdf"
    add_row(
        service,
        service,
        "Quick Care Clinic",
        real_patients[0],
        Category.MEDICAL.value,
        "Urgent care visit",
        f"{rng.uniform(50, 150):.2f}",
        f"s3://{bucket}/{missing_key}",
        Reimbursed.NO,
        notes="The receipt file is missing on purpose, for the Drift Detector.",
    )

    # A row with no receipt.
    service = today - timedelta(days=30)
    add_row(
        service,
        None,
        "Corner Drug Store",
        real_patients[-1],
        "",
        "Thermometer",
        f"{rng.uniform(10, 30):.2f}",
        "",
        Reimbursed.NO,
        notes="No receipt yet.",
    )

    # An orphaned receipt: a file in receipts/ that no row uses.
    service = today - timedelta(days=75)
    receipts.append(_receipt_for(service, "Sunrise Physical Therapy", "Therapy visit", real_patients[0], "45.00"))

    return rows, receipts


def _receipt_for(service: date, provider: str, description: str, patient: str, amount: str) -> _Receipt:
    """Make one receipt, with the key form that the receipt Lambda uses."""
    key = f"receipts/{service.year}/{service.isoformat()}_{_slug(provider)}_{_slug(description)}.pdf"
    lines = [
        provider,
        "",
        "FALSE RECEIPT FOR THE DEV STAGE",
        "",
        f"Date of service: {service.isoformat()}",
        f"Patient: {patient}",
        f"Service: {description}",
        f"Amount paid: ${amount}",
    ]
    return _Receipt(key=key, lines=lines)


def _slug(text: str) -> str:
    """Make text safe for an S3 key, in the same way as the receipt Lambda."""
    return re.sub(r"[^A-Za-z0-9]+", "_", text.strip()).strip("_")


def _check_rows(rows: list[LedgerRow], bucket: str, patients: tuple[str, ...]) -> None:
    """Stop the script if a false row would fail the server checks of the HSA API."""
    rules = RowRules(patients=patients, is_receipt_uri=lambda uri: uri.startswith(f"s3://{bucket}/receipts/"))
    for row in rows:
        for name, value in vars(row).items():
            if name in ("id", "dup"):
                continue
            problem = check_field(name, str(value), rules)
            if problem is not None:
                raise SystemExit(f"Row {row.id}, field {name}: {problem}")


def _receipt_pdf(lines: list[str]) -> bytes:
    """Make a one-page PDF with the lines in Helvetica. The PDF is small and needs no library."""
    text_ops = ["BT", "/F1 14 Tf", "72 720 Td", "18 TL"]
    for line in lines:
        escaped = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        text_ops.append(f"({escaped}) Tj T*")
    text_ops.append("ET")
    stream = "\n".join(text_ops).encode("latin-1", errors="replace")

    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]

    pdf = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(pdf)
    pdf += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for offset in offsets:
        pdf += f"{offset:010d} 00000 n \n".encode()
    pdf += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n".encode()
    return bytes(pdf)


if __name__ == "__main__":
    main()

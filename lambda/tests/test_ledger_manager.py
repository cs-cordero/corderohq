"""Tests for ledger module."""

import csv
import io
from datetime import date
from unittest.mock import patch

from corderohq.hsa.ledger import (
    LEDGER_HEADERS,
    LedgerEntry,
    _duplicate_score,
    add_ledger_entry,
    create_empty_ledger,
    normalize_line_endings,
)


def test_create_empty_ledger_has_headers() -> None:
    ledger = create_empty_ledger()
    reader = csv.reader(io.StringIO(ledger))
    headers = next(reader)
    assert headers == LEDGER_HEADERS


def test_create_empty_ledger_has_no_data_rows() -> None:
    ledger = create_empty_ledger()
    reader = csv.reader(io.StringIO(ledger))
    rows = list(reader)
    assert len(rows) == 1


def test_add_entry_to_none_creates_new_ledger(sample_ledger_entry: LedgerEntry) -> None:
    result = add_ledger_entry(None, sample_ledger_entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert len(rows) == 2
    assert rows[0] == LEDGER_HEADERS


def test_add_entry_appends_to_existing(sample_ledger_entry: LedgerEntry) -> None:
    ledger = create_empty_ledger()
    result = add_ledger_entry(ledger, sample_ledger_entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert len(rows) == 2
    assert rows[1][3] == "Test Provider"
    assert rows[1][6] == "Office visit copay"


def test_add_entry_handles_missing_trailing_newline(sample_ledger_entry: LedgerEntry) -> None:
    ledger = create_empty_ledger().rstrip("\n")
    result = add_ledger_entry(ledger, sample_ledger_entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert len(rows) == 2


def test_add_entry_to_csv_without_trailing_newline_produces_valid_rows(sample_ledger_entry: LedgerEntry) -> None:
    """A CSV with no trailing newline should still produce correctly separated rows."""
    ledger = create_empty_ledger().rstrip("\n")
    result = add_ledger_entry(ledger, sample_ledger_entry)
    assert result.endswith("\n")
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert rows[0] == LEDGER_HEADERS
    assert rows[1][3] == "Test Provider"


def test_add_entry_normalizes_mixed_line_endings(sample_ledger_entry: LedgerEntry) -> None:
    """A CSV with mixed \\r\\n, \\n, and \\r line endings should be parsed correctly."""
    header = ",".join(LEDGER_HEADERS)
    row1 = "1,2025-01-01,,Provider A,,Medical,Visit,10.00,s3://b/r.pdf,No,2025-01-01,,0"
    row2 = "2,2025-02-01,,Provider B,,Dental,Cleaning,20.00,s3://b/r2.pdf,No,2025-02-01,,"
    # Mix all three line ending styles
    ledger = header + "\r\n" + row1 + "\r" + row2 + "\n"
    result = add_ledger_entry(ledger, sample_ledger_entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert len(rows) == 4
    assert rows[1][3] == "Provider A"
    assert rows[2][3] == "Provider B"
    assert rows[3][3] == "Test Provider"


def test_normalize_line_endings() -> None:
    assert normalize_line_endings("a\r\nb\rc\n") == "a\nb\nc\n"
    assert normalize_line_endings("no newlines") == "no newlines"
    assert normalize_line_endings("\r\n\r\n") == "\n\n"


def test_output_uses_lf_line_endings(sample_ledger_entry: LedgerEntry) -> None:
    """All output from add_ledger_entry should use \\n, never \\r."""
    result = add_ledger_entry(None, sample_ledger_entry)
    assert "\r" not in result
    assert result.endswith("\n")


def test_add_entry_none_dates_become_empty_strings(ledger_entry_no_dates: LedgerEntry) -> None:
    result = add_ledger_entry(None, ledger_entry_no_dates)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    data_row = rows[1]
    assert data_row[1] == ""  # Service Date
    assert data_row[2] == ""  # Payment Date


def test_add_entry_formats_dates_as_iso(sample_ledger_entry: LedgerEntry) -> None:
    result = add_ledger_entry(None, sample_ledger_entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    data_row = rows[1]
    assert data_row[1] == "2025-01-15"
    assert data_row[2] == "2025-01-16"


def test_add_entry_formats_amount_two_decimals() -> None:
    entry = LedgerEntry(
        service_date=date(2025, 3, 1),
        payment_date=None,
        provider="P",
        patient="",
        category="Medical",
        description="D",
        amount=5.1,
        receipt_s3_uri="s3://b/r.pdf",
    )
    result = add_ledger_entry(None, entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert rows[1][7] == "5.10"


def test_add_entry_reimbursed_always_no(sample_ledger_entry: LedgerEntry) -> None:
    result = add_ledger_entry(None, sample_ledger_entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert rows[1][9] == "No"


def test_add_entry_notes_always_empty(sample_ledger_entry: LedgerEntry) -> None:
    result = add_ledger_entry(None, sample_ledger_entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert rows[1][11] == ""


@patch("corderohq.hsa.ledger.today", return_value=date(2025, 7, 4))
def test_add_entry_sets_creation_date(mock_today: object, sample_ledger_entry: LedgerEntry) -> None:
    result = add_ledger_entry(None, sample_ledger_entry)
    reader = csv.reader(io.StringIO(result))
    rows = list(reader)
    assert rows[1][10] == "2025-07-04"


def test_add_multiple_entries() -> None:
    entry1 = LedgerEntry(
        service_date=date(2025, 1, 1),
        payment_date=None,
        provider="A",
        patient="",
        category="Medical",
        description="First",
        amount=10.00,
        receipt_s3_uri="s3://b/1.pdf",
    )
    entry2 = LedgerEntry(
        service_date=date(2025, 2, 1),
        payment_date=None,
        provider="B",
        patient="",
        category="Dental",
        description="Second",
        amount=20.00,
        receipt_s3_uri="s3://b/2.pdf",
    )
    ledger = add_ledger_entry(None, entry1)
    ledger = add_ledger_entry(ledger, entry2)
    reader = csv.reader(io.StringIO(ledger))
    rows = list(reader)
    assert len(rows) == 3
    assert rows[1][6] == "First"
    assert rows[2][6] == "Second"


def test_duplicate_score_exact_match() -> None:
    entry = LedgerEntry(
        service_date=date(2025, 1, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Office visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r.pdf",
    )
    ledger = add_ledger_entry(None, entry)

    same_entry = LedgerEntry(
        service_date=date(2025, 1, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Office visit copay",
        amount=30.00,
        receipt_s3_uri="s3://b/r2.pdf",
    )
    assert _duplicate_score(ledger, same_entry) == 100


def test_duplicate_score_same_provider_and_amount_different_date() -> None:
    entry = LedgerEntry(
        service_date=date(2025, 1, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r.pdf",
    )
    ledger = add_ledger_entry(None, entry)

    different_date = LedgerEntry(
        service_date=date(2025, 6, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r2.pdf",
    )
    assert _duplicate_score(ledger, different_date) == 60


def test_duplicate_score_nearby_date() -> None:
    entry = LedgerEntry(
        service_date=date(2025, 1, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r.pdf",
    )
    ledger = add_ledger_entry(None, entry)

    nearby = LedgerEntry(
        service_date=date(2025, 1, 20),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r2.pdf",
    )
    assert _duplicate_score(ledger, nearby) == 80


def test_duplicate_score_no_match() -> None:
    entry = LedgerEntry(
        service_date=date(2025, 1, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r.pdf",
    )
    ledger = add_ledger_entry(None, entry)

    different = LedgerEntry(
        service_date=date(2025, 6, 15),
        payment_date=None,
        provider="CVS Pharmacy",
        patient="",
        category="Pharmacy",
        description="Tylenol",
        amount=12.99,
        receipt_s3_uri="s3://b/r2.pdf",
    )
    assert _duplicate_score(ledger, different) == 0


def test_duplicate_score_empty_ledger() -> None:
    ledger = create_empty_ledger()
    entry = LedgerEntry(
        service_date=date(2025, 1, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r.pdf",
    )
    assert _duplicate_score(ledger, entry) == 0


def test_duplicate_pct_column_written() -> None:
    entry = LedgerEntry(
        service_date=date(2025, 1, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r.pdf",
    )
    ledger = add_ledger_entry(None, entry)
    # Add same entry again — should have a dupe score
    ledger = add_ledger_entry(ledger, entry)

    reader = csv.reader(io.StringIO(ledger))
    rows = list(reader)
    assert rows[1][12] == ""  # first entry, no dupe
    assert rows[2][12] == "100"  # second entry, exact dupe


def test_duplicate_pct_column_empty_when_zero() -> None:
    entry = LedgerEntry(
        service_date=date(2025, 1, 15),
        payment_date=None,
        provider="Dr Smith",
        patient="",
        category="Medical",
        description="Visit",
        amount=30.00,
        receipt_s3_uri="s3://b/r.pdf",
    )
    ledger = add_ledger_entry(None, entry)

    reader = csv.reader(io.StringIO(ledger))
    rows = list(reader)
    assert rows[1][12] == ""


def test_add_ledger_entry_writes_the_notes(sample_ledger_entry: LedgerEntry) -> None:
    sample_ledger_entry.notes = "Made from the email body"
    row = next(csv.DictReader(io.StringIO(add_ledger_entry(None, sample_ledger_entry))))
    assert row["Notes"] == "Made from the email body"

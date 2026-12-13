import importlib.util
import os
from dataclasses import replace
from pathlib import Path
from types import ModuleType

import pytest

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")

from corderohq.archiver.ledger import LEDGER_HEADERS
from corderohq.archiver.ledger_rows import LedgerRow, RowRules, parse_ledger, render_ledger


def _load_script() -> ModuleType:
    path = Path(__file__).parent.parent / "scripts" / "migrate_hsa_prod.py"
    spec = importlib.util.spec_from_file_location("migrate_hsa_prod", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


migrate = _load_script()

_OLD = "hsa-receipts-1-us-east-1"
_NEW = "corderohq-hsa-receipts-prod-1-us-east-1"


def _row(row_id: int, key: str = "", **overrides: str) -> LedgerRow:
    values = {
        "service_date": "2026-01-10",
        "payment_date": "",
        "provider": "Dr Smith, MD",
        "patient": "ALEX",
        "category": "Medical",
        "description": 'Visit "follow up"',
        "amount": "25.00",
        "receipt_s3_uri": f"s3://{_OLD}/{key}" if key else "",
        "reimbursed": "No",
        "created": "2026-01-11",
        "notes": "",
        "dup": "",
    }
    values.update(overrides)
    return LedgerRow(id=row_id, **values)


class TestRewriteLedgerCsv:
    def test_changes_only_the_bucket_of_each_receipt_uri(self) -> None:
        old_rows = [_row(1, "receipts/2026/a.pdf"), _row(2), _row(3, "receipts/2025/b.pdf")]

        new_csv, changed, foreign = migrate.rewrite_ledger_csv(render_ledger(old_rows), _OLD, _NEW)

        assert changed == 2
        assert foreign == []
        assert migrate.compare_ledgers(old_rows, parse_ledger(new_csv), _OLD, _NEW) == []
        assert parse_ledger(new_csv)[0].receipt_s3_uri == f"s3://{_NEW}/receipts/2026/a.pdf"

    def test_keeps_a_cell_with_a_comma_a_quote_and_a_line_break(self) -> None:
        old_rows = [_row(1, "receipts/a.pdf", notes="line one\nline two")]

        new_csv, _, _ = migrate.rewrite_ledger_csv(render_ledger(old_rows), _OLD, _NEW)

        new_row = parse_ledger(new_csv)[0]
        assert new_row.provider == "Dr Smith, MD"
        assert new_row.description == 'Visit "follow up"'
        assert new_row.notes == "line one\nline two"

    def test_reports_a_uri_of_another_bucket_and_keeps_it(self) -> None:
        old_rows = [_row(1, receipt_s3_uri="s3://elsewhere/receipts/a.pdf")]

        new_csv, changed, foreign = migrate.rewrite_ledger_csv(render_ledger(old_rows), _OLD, _NEW)

        assert changed == 0
        assert foreign == ["s3://elsewhere/receipts/a.pdf"]
        assert parse_ledger(new_csv)[0].receipt_s3_uri == "s3://elsewhere/receipts/a.pdf"

    def test_stops_on_another_header(self) -> None:
        ledger_csv = ",".join(LEDGER_HEADERS[:-1]) + "\n"

        with pytest.raises(migrate.MigrationError):
            migrate.rewrite_ledger_csv(ledger_csv, _OLD, _NEW)

    def test_stops_on_a_line_with_a_missing_cell(self) -> None:
        ledger_csv = ",".join(LEDGER_HEADERS) + "\n1,2026-01-10\n"

        with pytest.raises(migrate.MigrationError):
            migrate.rewrite_ledger_csv(ledger_csv, _OLD, _NEW)

    def test_reads_windows_line_endings(self) -> None:
        ledger_csv = render_ledger([_row(1, "receipts/a.pdf")]).replace("\n", "\r\n")

        new_csv, changed, _ = migrate.rewrite_ledger_csv(ledger_csv, _OLD, _NEW)

        assert changed == 1
        assert len(parse_ledger(new_csv)) == 1


class TestCompareLedgers:
    def test_finds_a_changed_cell(self) -> None:
        old_rows = [_row(1, "receipts/a.pdf")]
        new_rows = [replace(old_rows[0], receipt_s3_uri=f"s3://{_NEW}/receipts/a.pdf", amount="26.00")]

        problems = migrate.compare_ledgers(old_rows, new_rows, _OLD, _NEW)

        assert len(problems) == 1
        assert "amount" in problems[0]

    def test_finds_a_missing_row(self) -> None:
        problems = migrate.compare_ledgers([_row(1), _row(2)], [_row(1)], _OLD, _NEW)

        assert problems == ["The old ledger has 2 rows, and the new ledger has 1"]

    def test_finds_a_uri_that_still_names_the_old_bucket(self) -> None:
        old_rows = [_row(1, "receipts/a.pdf")]

        problems = migrate.compare_ledgers(old_rows, old_rows, _OLD, _NEW)

        assert len(problems) == 1


class TestDrift:
    def test_finds_the_orphaned_receipts_and_the_broken_references(self) -> None:
        rows = [_row(1, "receipts/a.pdf"), _row(2, "receipts/missing.pdf"), _row(3)]

        orphaned, broken = migrate.drift({"receipts/a.pdf", "receipts/orphan.pdf"}, rows, _OLD)

        assert orphaned == {"receipts/orphan.pdf"}
        assert broken == {2, 3}


class TestCompareReceipts:
    def test_finds_a_missing_and_a_different_receipt(self) -> None:
        old = {
            "receipts/a.pdf": migrate.StoredObject(10, '"e1"'),
            "receipts/b.pdf": migrate.StoredObject(20, '"e2"'),
            "receipts/c.pdf": migrate.StoredObject(30, '"e3"'),
        }
        new = {"receipts/a.pdf": migrate.StoredObject(10, '"e1"'), "receipts/b.pdf": migrate.StoredObject(20, '"x"')}

        problems = migrate.compare_receipts(old, new)

        assert len(problems) == 2
        assert problems[0].startswith("Different in the new bucket: receipts/b.pdf")
        assert problems[1] == "Missing in the new bucket: receipts/c.pdf"


class TestRowProblems:
    def test_reports_each_field_that_a_web_save_refuses(self) -> None:
        rules = RowRules(patients=("ALEX", "UNKNOWN"), is_receipt_uri=lambda uri: uri.startswith(f"s3://{_OLD}/"))
        rows = [_row(1, "receipts/a.pdf"), _row(2, patient="BOB", amount="1.234"), _row(2)]

        problems = migrate.row_problems(rows, rules)

        assert any("Row id 2, patient" in problem for problem in problems)
        assert any("Row id 2, amount" in problem for problem in problems)
        assert any("more than one time" in problem for problem in problems)
        assert not any("Row id 1" in problem for problem in problems)

"""Tests for the ledger rows and the server checks of a ledger save."""

from datetime import date
from typing import Any

import pytest

from corderohq.archiver.ledger import create_empty_ledger
from corderohq.archiver.ledger_rows import (
    LedgerRow,
    LedgerValidationError,
    RowRules,
    apply_ledger_edit,
    parse_ledger,
    reimbursable_total,
    render_ledger,
    row_to_json,
)

_TODAY = date(2026, 12, 9)
_RULES = RowRules(
    patients=("ALEX", "SAM", "UNKNOWN"),
    is_receipt_uri=lambda uri: uri.startswith("s3://bucket/receipts/"),
)


def _row(row_id: int, **overrides: str) -> LedgerRow:
    values: dict[str, Any] = {
        "id": row_id,
        "service_date": "2026-01-10",
        "payment_date": "",
        "provider": "Dr Smith",
        "patient": "ALEX",
        "category": "Medical",
        "description": "Visit",
        "amount": "30.00",
        "receipt_s3_uri": f"s3://bucket/receipts/2026/{row_id}.pdf",
        "reimbursed": "No",
        "created": "2026-01-11",
        "notes": "",
        "dup": "",
    }
    values.update(overrides)
    return LedgerRow(**values)


def _submitted(row: LedgerRow, **overrides: Any) -> dict[str, Any]:
    item = row_to_json(row)
    item.update(overrides)
    return item


class TestCsv:
    def test_render_then_parse_gives_the_same_rows(self) -> None:
        rows = [_row(1), _row(2, notes='Paid, "twice"', dup="92")]
        assert parse_ledger(render_ledger(rows)) == rows

    def test_render_uses_the_ledger_headers(self) -> None:
        assert render_ledger([]) == create_empty_ledger()

    def test_a_missing_ledger_has_no_rows(self) -> None:
        assert parse_ledger(None) == []

    def test_windows_line_endings_are_read(self) -> None:
        assert parse_ledger(render_ledger([_row(1)]).replace("\n", "\r\n")) == [_row(1)]


class TestReimbursableTotal:
    def test_only_rows_not_reimbursed_count(self) -> None:
        rows = [_row(1, amount="30.00"), _row(2, amount="12.5"), _row(3, amount="100", reimbursed="Yes")]
        assert reimbursable_total(rows) == "42.50"

    def test_blank_and_bad_amounts_are_skipped(self) -> None:
        assert reimbursable_total([_row(1, amount=""), _row(2, amount="$5")]) == "0.00"

    def test_negative_amounts_subtract(self) -> None:
        assert reimbursable_total([_row(1, amount="30.00"), _row(2, amount="-10.25")]) == "19.75"


class TestApplyLedgerEdit:
    def test_an_edit_changes_the_row(self) -> None:
        current = [_row(1), _row(2)]
        result = apply_ledger_edit(
            current, [_submitted(current[0], notes="Checked"), _submitted(current[1])], _RULES, _TODAY
        )
        assert result[0].notes == "Checked"
        assert result[1] == current[1]

    def test_a_missing_row_is_deleted(self) -> None:
        current = [_row(1), _row(2)]
        result = apply_ledger_edit(current, [_submitted(current[1])], _RULES, _TODAY)
        assert [r.id for r in result] == [2]

    def test_a_new_row_gets_the_next_id_and_todays_date(self) -> None:
        current = [_row(1), _row(5)]
        new = _submitted(_row(0), id=None, created="", receipt_s3_uri="")
        result = apply_ledger_edit(current, [*map(_submitted, current), new], _RULES, _TODAY)
        assert result[-1].id == 6
        assert result[-1].created == "2026-12-09"
        assert result[-1].dup == ""

    def test_the_server_keeps_the_duplicate_score(self) -> None:
        current = [_row(1, dup="92")]
        result = apply_ledger_edit(current, [_submitted(current[0], dup="0")], _RULES, _TODAY)
        assert result[0].dup == "92"

    def test_values_are_trimmed(self) -> None:
        current = [_row(1)]
        result = apply_ledger_edit(current, [_submitted(current[0], provider="  Dr Jones ")], _RULES, _TODAY)
        assert result[0].provider == "Dr Jones"

    def test_rows_come_back_in_id_order(self) -> None:
        current = [_row(1), _row(2)]
        result = apply_ledger_edit(current, [_submitted(current[1]), _submitted(current[0])], _RULES, _TODAY)
        assert [r.id for r in result] == [1, 2]

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("service_date", "2026-02-30"),
            ("service_date", "01/10/2026"),
            ("payment_date", "2026-1-1"),
            ("created", "yesterday"),
            ("amount", "$30.00"),
            ("amount", "30.001"),
            ("amount", "1,000"),
            ("patient", "CHRIS"),
            ("patient", ""),
            ("category", "Groceries"),
            ("reimbursed", "yes"),
            ("receipt_s3_uri", "s3://other/receipts/2026/a.pdf"),
            ("notes", "line one\nline two"),
            ("provider", "x" * 201),
            ("description", 5),
        ],
    )
    def test_a_bad_value_is_refused(self, field: str, value: object) -> None:
        current = [_row(1)]
        with pytest.raises(LedgerValidationError) as exc_info:
            apply_ledger_edit(current, [_submitted(current[0], **{field: value})], _RULES, _TODAY)
        [error] = exc_info.value.errors
        assert (error.row, error.id, error.field) == (0, 1, field)

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("service_date", ""),
            ("amount", ""),
            ("amount", "-12.5"),
            ("category", ""),
            ("category", "Lab/Imaging"),
            ("patient", "UNKNOWN"),
            ("receipt_s3_uri", ""),
            ("reimbursed", "Yes"),
        ],
    )
    def test_a_good_value_is_accepted(self, field: str, value: str) -> None:
        current = [_row(1)]
        result = apply_ledger_edit(current, [_submitted(current[0], **{field: value})], _RULES, _TODAY)
        assert getattr(result[0], field) == value

    def test_an_unknown_id_is_refused(self) -> None:
        with pytest.raises(LedgerValidationError) as exc_info:
            apply_ledger_edit([_row(1)], [_submitted(_row(7))], _RULES, _TODAY)
        assert exc_info.value.errors[0].field == "id"

    def test_a_repeated_id_is_refused(self) -> None:
        current = [_row(1)]
        with pytest.raises(LedgerValidationError):
            apply_ledger_edit(current, [_submitted(current[0]), _submitted(current[0])], _RULES, _TODAY)

    @pytest.mark.parametrize("bad_id", ["1", 1.0, True])
    def test_an_id_that_is_not_a_whole_number_is_refused(self, bad_id: object) -> None:
        current = [_row(1)]
        with pytest.raises(LedgerValidationError):
            apply_ledger_edit(current, [_submitted(current[0], id=bad_id)], _RULES, _TODAY)

    def test_rows_that_are_not_a_list_are_refused(self) -> None:
        with pytest.raises(LedgerValidationError):
            apply_ledger_edit([_row(1)], {"rows": []}, _RULES, _TODAY)

    def test_every_problem_comes_back_at_once(self) -> None:
        current = [_row(1), _row(2)]
        submitted = [
            _submitted(current[0], amount="abc", patient="NOBODY"),
            _submitted(current[1], service_date="nope"),
        ]
        with pytest.raises(LedgerValidationError) as exc_info:
            apply_ledger_edit(current, submitted, _RULES, _TODAY)
        assert {(e.id, e.field) for e in exc_info.value.errors} == {(1, "amount"), (1, "patient"), (2, "service_date")}

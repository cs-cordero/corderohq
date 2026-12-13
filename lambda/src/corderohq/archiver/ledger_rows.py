"""The ledger as rows for the web API, and the server checks for each change to it.

The page checks each rule that is here too. The server checks every rule again, because the page
is not the only possible caller.
"""

from __future__ import annotations

import csv
import io
import re
from collections.abc import Callable
from dataclasses import dataclass, fields
from datetime import date
from typing import Any

from corderohq.archiver.fields import Category, Reimbursed
from corderohq.archiver.ledger import LEDGER_HEADERS, normalize_line_endings

_AMOUNT_PATTERN = re.compile(r"^-?\d+(\.\d{1,2})?$")
_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]")

# The longest value of each free-text field. The page checks the same limits.
MAX_TEXT_LENGTH = {"provider": 200, "description": 500, "notes": 1000}


@dataclass
class LedgerRow:
    """One row of the ledger. Every value except the ID stays a string, as it is in the CSV."""

    id: int
    service_date: str
    payment_date: str
    provider: str
    patient: str
    category: str
    description: str
    amount: str
    receipt_s3_uri: str
    reimbursed: str
    created: str
    notes: str
    dup: str


# The CSV column of each field, in the order of LEDGER_HEADERS.
_COLUMNS = dict(zip([f.name for f in fields(LedgerRow)], LEDGER_HEADERS, strict=True))

# The fields that a save from the page can change. `id` and `dup` belong to the server.
_EDITABLE_FIELDS = tuple(name for name in _COLUMNS if name not in ("id", "dup"))


@dataclass(frozen=True)
class FieldError:
    """One problem in one row of a request."""

    row: int
    id: int | None
    field: str
    message: str

    def to_json(self) -> dict[str, Any]:
        return {"row": self.row, "id": self.id, "field": self.field, "message": self.message}


class LedgerValidationError(ValueError):
    """A request has one or more problems. The API returns them all with a 400."""

    def __init__(self, errors: list[FieldError]) -> None:
        super().__init__(f"{len(errors)} problem(s) in the request")
        self.errors = errors


def parse_ledger(ledger_csv: str | None) -> list[LedgerRow]:
    """Read the CSV ledger into rows. A missing ledger has no rows."""
    if not ledger_csv:
        return []
    reader = csv.DictReader(io.StringIO(normalize_line_endings(ledger_csv)))
    rows: list[LedgerRow] = []
    for record in reader:
        values = {name: (record.get(column) or "") for name, column in _COLUMNS.items()}
        rows.append(
            LedgerRow(
                id=int(values["id"]),
                service_date=values["service_date"],
                payment_date=values["payment_date"],
                provider=values["provider"],
                patient=values["patient"],
                category=values["category"],
                description=values["description"],
                amount=values["amount"],
                receipt_s3_uri=values["receipt_s3_uri"],
                reimbursed=values["reimbursed"],
                created=values["created"],
                notes=values["notes"],
                dup=values["dup"],
            )
        )
    return rows


def render_ledger(rows: list[LedgerRow]) -> str:
    """Write rows as the CSV ledger."""
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(LEDGER_HEADERS)
    for row in rows:
        writer.writerow([str(getattr(row, name)) for name in _COLUMNS])
    return buf.getvalue()


def row_to_json(row: LedgerRow) -> dict[str, Any]:
    return {name: getattr(row, name) for name in _COLUMNS}


def reimbursable_total(rows: list[LedgerRow]) -> str:
    """Return the sum of the amounts that are not reimbursed yet, as a string with two decimals."""
    cents = 0
    for row in rows:
        if row.reimbursed == Reimbursed.NO and _AMOUNT_PATTERN.match(row.amount):
            cents += _to_cents(row.amount)
    return f"{cents / 100:.2f}"


def _to_cents(amount: str) -> int:
    negative = amount.startswith("-")
    whole, _, fraction = amount.lstrip("-").partition(".")
    cents = int(whole) * 100 + int((fraction + "00")[:2])
    return -cents if negative else cents


@dataclass(frozen=True)
class RowRules:
    """The values that a row can have. They depend on the stage, so the caller gives them."""

    patients: tuple[str, ...]
    is_receipt_uri: Callable[[str], bool]


def apply_ledger_edit(current: list[LedgerRow], submitted: Any, rules: RowRules, today: date) -> list[LedgerRow]:
    """Return the new ledger after a save from the page.

    `submitted` is the full list of rows that the page shows. A row with an ID changes that row. A
    row with a null ID is a new row, and it gets the next free ID. A current row that is absent is
    deleted. Raise `LedgerValidationError` with every problem.
    """
    if not isinstance(submitted, list):
        raise LedgerValidationError([FieldError(-1, None, "rows", "rows must be a list")])

    by_id = {row.id: row for row in current}
    seen: set[int] = set()
    errors: list[FieldError] = []
    kept: list[LedgerRow] = []
    added: list[dict[str, str]] = []

    for index, item in enumerate(submitted):
        if not isinstance(item, dict):
            errors.append(FieldError(index, None, "row", "Each row must be an object"))
            continue

        row_id = item.get("id")
        if row_id is not None and (not isinstance(row_id, int) or isinstance(row_id, bool)):
            errors.append(FieldError(index, None, "id", "The ID must be a whole number or null"))
            continue
        if row_id is not None and row_id not in by_id:
            errors.append(FieldError(index, row_id, "id", "No ledger row has this ID. Reload the ledger."))
            continue
        if row_id is not None and row_id in seen:
            errors.append(FieldError(index, row_id, "id", "This ID is in the request more than one time"))
            continue

        values, row_errors = _read_editable_values(item, rules)
        errors.extend(FieldError(index, row_id, field, message) for field, message in row_errors)
        if row_errors:
            continue

        if row_id is None:
            added.append(values)
        else:
            seen.add(row_id)
            kept.append(LedgerRow(id=row_id, dup=by_id[row_id].dup, **values))

    if errors:
        raise LedgerValidationError(errors)

    next_id = max((row.id for row in current), default=0) + 1
    for values in added:
        if not values["created"]:
            values["created"] = today.isoformat()
        kept.append(LedgerRow(id=next_id, dup="", **values))
        next_id += 1

    return sorted(kept, key=lambda row: row.id)


def _read_editable_values(item: dict[str, Any], rules: RowRules) -> tuple[dict[str, str], list[tuple[str, str]]]:
    """Read and check the editable fields of one submitted row."""
    values: dict[str, str] = {}
    errors: list[tuple[str, str]] = []
    for name in _EDITABLE_FIELDS:
        raw = item.get(name, "")
        if not isinstance(raw, str):
            errors.append((name, "The value must be text"))
            continue
        value = raw.strip()
        problem = check_field(name, value, rules)
        if problem:
            errors.append((name, problem))
        values[name] = value
    return values, errors


def check_field(name: str, value: str, rules: RowRules) -> str | None:
    """Return the problem with one field value, or None if the value is valid."""
    if _CONTROL_CHARACTERS.search(value):
        return "The value has a line break or another control character"
    if name in ("service_date", "payment_date", "created"):
        return None if value == "" or _is_date(value) else "Use a real date in the form YYYY-MM-DD"
    if name == "amount":
        return None if value == "" or _AMOUNT_PATTERN.match(value) else "Use a number with at most 2 decimals"
    if name == "patient":
        return None if value in rules.patients else f"Use one of: {', '.join(rules.patients)}"
    if name == "category":
        valid = value == "" or value in {c.value for c in Category}
        return None if valid else f"Use one of: {', '.join(c.value for c in Category)}, or leave it empty"
    if name == "reimbursed":
        return None if value in {r.value for r in Reimbursed} else "Use Yes or No"
    if name == "receipt_s3_uri":
        return None if value == "" or rules.is_receipt_uri(value) else "Use a receipt URI of this ledger's bucket"
    limit = MAX_TEXT_LENGTH.get(name)
    if limit is not None and len(value) > limit:
        return f"Use at most {limit} characters"
    return None


def _is_date(value: str) -> bool:
    if not _DATE_PATTERN.match(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True

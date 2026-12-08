from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field, fields
from datetime import date
from typing import Any

from corderohq.budget.treatment import BudgetTreatment, Classification, parse_classification
from corderohq.common import FieldChange, Keep, Remove, SetTo, parse_optional_str

NOTE_MAX_LENGTH = 200
DESCRIPTION_MAX_LENGTH = 500
_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@dataclass(frozen=True)
class CreateTransactionArgs:
    """The checked fields of a new transaction."""

    year_month: str
    transaction_date: str
    description: str
    amount: int
    classification: Classification
    account_id: str | None
    note: str | None
    fingerprint: str | None = None  # set by the CSV import, to find a row that was saved before

    def to_item(self) -> dict[str, Any]:
        """Converts an instance of CreateTransactionArgs to how it is stored in DynamoDB.

        The sort key and the creation time are not part of it.
        """

        item: dict[str, Any] = {
            "yearMonth": self.year_month,
            "transactionDate": self.transaction_date,
            "description": self.description,
            "amount": self.amount,
            "budgetTreatment": self.classification.treatment,
        }
        if self.classification.category_id is not None:
            item["categoryId"] = self.classification.category_id
        if self.account_id is not None:
            item["accountId"] = self.account_id
        if self.note is not None:
            item["note"] = self.note
        if self.fingerprint is not None:
            item["fingerprint"] = self.fingerprint
        return item


@dataclass(frozen=True)
class UpdateTransactionArgs:
    """The checked changes to a transaction. Each field that the request did not name is Keep()."""

    description: Keep | SetTo[str]
    amount: Keep | SetTo[int]
    budget_treatment: Keep | SetTo[BudgetTreatment]
    category_id: FieldChange[str]
    account_id: FieldChange[str]
    note: FieldChange[str]
    # A new date moves the transaction to a new item, because the sort key holds the date.
    transaction_date: Keep | SetTo[str] = field(default_factory=Keep)

    def changes_nothing(self) -> bool:
        """Return True if every field is Keep()."""

        return all(isinstance(getattr(self, item.name), Keep) for item in fields(self))


def parse_create_transaction_args(
    payload: Mapping[str, Any], *, year_month: str, require_category: bool = True
) -> CreateTransactionArgs:
    """Convert the body of a new transaction into checked fields. Raise ValueError for bad input.

    With `require_category=False`, a BUDGET_IMPACTING transaction with no category passes. It does not check
    that the account exists.
    """

    transaction_date = payload.get("transactionDate")
    if not isinstance(transaction_date, str) or not transaction_date.strip():
        raise ValueError("transactionDate is required")
    return CreateTransactionArgs(
        year_month=year_month,
        transaction_date=transaction_date.strip(),
        description=_parse_description(payload.get("description")),
        amount=_parse_amount(payload.get("amount")),
        classification=parse_classification(
            payload.get("budgetTreatment"), payload.get("categoryId"), require_category
        ),
        account_id=parse_optional_str(payload.get("accountId"), "accountId"),
        note=_parse_note(payload.get("note")),
        fingerprint=parse_optional_str(payload.get("fingerprint"), "fingerprint"),
    )


def parse_update_transaction_args(payload: Mapping[str, Any], existing: Mapping[str, Any]) -> UpdateTransactionArgs:
    """Convert the body of an update request into checked changes. Raise ValueError for bad input.

    `existing` is the stored transaction. A change to the budget treatment or the category is checked
    together with the stored value of the other one. The account and the note change on their own.
    A `transactionDate` must be a real date, as YYYY-MM-DD. The stored date is no change. It does not
    check that the account exists.
    """

    transaction_date: Keep | SetTo[str] = Keep()
    if "transactionDate" in payload:
        new_date = parse_transaction_date(payload["transactionDate"])
        if new_date != existing.get("transactionDate"):
            transaction_date = SetTo(new_date)

    description: Keep | SetTo[str] = Keep()
    if "description" in payload:
        description = SetTo(_parse_description(payload["description"]))

    amount: Keep | SetTo[int] = Keep()
    if "amount" in payload:
        amount = SetTo(_parse_amount(payload["amount"]))

    budget_treatment: Keep | SetTo[BudgetTreatment] = Keep()
    category_id: FieldChange[str] = Keep()
    if "budgetTreatment" in payload or "categoryId" in payload:
        classification = parse_classification(
            payload["budgetTreatment"] if "budgetTreatment" in payload else existing.get("budgetTreatment"),
            payload["categoryId"] if "categoryId" in payload else existing.get("categoryId"),
        )
        budget_treatment = SetTo(classification.treatment)
        category_id = _set_or_remove(classification.category_id)

    account_id: FieldChange[str] = Keep()
    if "accountId" in payload:
        account_id = _set_or_remove(parse_optional_str(payload["accountId"], "accountId"))

    note: FieldChange[str] = Keep()
    if "note" in payload:
        note = _set_or_remove(_parse_note(payload["note"]))

    return UpdateTransactionArgs(description, amount, budget_treatment, category_id, account_id, note, transaction_date)


def parse_transaction_date(value: Any) -> str:
    """Return the date of a transaction, as YYYY-MM-DD. Raise ValueError if it is not a real date in that form.

    The month of a transaction is the first seven characters of its date.
    """

    if not isinstance(value, str) or not _DATE_PATTERN.match(value.strip()):
        raise ValueError("transactionDate must be a date, as YYYY-MM-DD")
    try:
        date.fromisoformat(value.strip())
    except ValueError:
        raise ValueError(f"transactionDate '{value.strip()}' is not a real date") from None
    return value.strip()


def _parse_description(value: Any) -> str:
    """Return the description without outer white space. Raise ValueError if it is empty or too long."""

    if not isinstance(value, str) or not value.strip():
        raise ValueError("description must not be empty")
    description = value.strip()
    if len(description) > DESCRIPTION_MAX_LENGTH:
        raise ValueError(f"description must be at most {DESCRIPTION_MAX_LENGTH} characters")
    return description


def _parse_amount(value: Any) -> int:
    """Return the amount in millionths of a dollar. Raise ValueError if it is not an integer."""

    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("amount must be an integer (millionths of a dollar)")
    return value


def _parse_note(value: Any) -> str | None:
    """Return the note without outer white space, or None. Raise ValueError if it is too long."""

    note = parse_optional_str(value, "note")
    if note is not None and len(note) > NOTE_MAX_LENGTH:
        raise ValueError(f"note must be at most {NOTE_MAX_LENGTH} characters")
    return note


def _set_or_remove(value: str | None) -> FieldChange[str]:
    """Return SetTo(value), or Remove() for None."""

    return Remove() if value is None else SetTo(value)

"""The fixed values of the ledger fields: the categories, the patients, and the reimbursed flag."""

from __future__ import annotations

from enum import StrEnum

# The patient value for a receipt when Claude cannot tell who the patient is.
UNKNOWN_PATIENT = "UNKNOWN"


class Category(StrEnum):
    """The categories of a ledger row. A row can also have no category."""

    MEDICAL = "Medical"
    DENTAL = "Dental"
    VISION = "Vision"
    PHARMACY = "Pharmacy"
    MENTAL_HEALTH = "Mental Health"
    LAB_IMAGING = "Lab/Imaging"
    OTHER = "Other"


class Reimbursed(StrEnum):
    """The values of the Reimbursed column."""

    YES = "Yes"
    NO = "No"


def parse_patients(raw: str) -> tuple[str, ...]:
    """Read the patient list from its SSM value: names in capitals, separated by commas.

    The list always ends with `UNKNOWN`. The SSM value holds the real names, so that they stay out
    of the repo.
    """
    names: list[str] = []
    for part in raw.split(","):
        name = part.strip().upper()
        if name and name != UNKNOWN_PATIENT and name not in names:
            names.append(name)
    if not names:
        raise ValueError("The patient list must name at least one patient")
    return (*names, UNKNOWN_PATIENT)

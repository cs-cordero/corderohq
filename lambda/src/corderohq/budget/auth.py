"""Read the JWT claims for the admin override in the personal finance app.

Admins are members of a stage-specific Cognito group named `personal-finance-admin-{stage}`.
"""

from __future__ import annotations

from typing import Any

from corderohq.access import user_groups


def is_personal_finance_admin(event: dict[str, Any], stage: str) -> bool:
    """Return True if the request's JWT carries the `personal-finance-admin-{stage}` group claim."""
    return f"personal-finance-admin-{stage}" in user_groups(event)

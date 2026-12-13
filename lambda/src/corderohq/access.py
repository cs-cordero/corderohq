"""The access check that every API uses. The Cognito groups in the JWT decide what a user can open.

Two kinds of group give access to an app:

- `all-access-{stage}` gives every app of that stage.
- `{app}-{stage}`, for example `hsa-dev`, gives one app on one stage.

Each grant is for one stage only. A prod group gives nothing on dev, and a dev group gives nothing
on prod. A group only grants, so two groups can never conflict.
"""

from __future__ import annotations

import json
import re
from typing import Any

_ALL_ACCESS_GROUP_PREFIX = "all-access"


def user_groups(event: dict[str, Any]) -> frozenset[str]:
    """Return the Cognito groups of the user who sent the request.

    The `cognito:groups` claim comes in one of these shapes:
    - The HTTP API JWT authorizer of API Gateway: a list in brackets, separated by spaces, with no
      quotes (e.g., `"[hsa-dev other-group]"`)
    - A JSON-encoded list string (e.g., `'["hsa-dev", "other-group"]'`)
    - A comma-separated string (e.g., `"hsa-dev,other-group"`)
    - An actual list (when the test harness passes claims directly)

    A claim that cannot be read gives no groups.
    """
    claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
    groups_raw = claims.get("cognito:groups", "")

    if isinstance(groups_raw, list):
        return frozenset(str(g) for g in groups_raw)
    if not isinstance(groups_raw, str):
        return frozenset()

    stripped = groups_raw.strip()
    if stripped.startswith("{"):
        return frozenset()
    if stripped.startswith("["):
        try:
            parsed = json.loads(stripped)
        except json.JSONDecodeError:
            if not stripped.endswith("]"):
                return frozenset()
            return _split_names(stripped[1:-1])
        if not isinstance(parsed, list):
            return frozenset()
        return frozenset(str(g) for g in parsed)
    return _split_names(stripped)


def _split_names(text: str) -> frozenset[str]:
    """Split group names on commas and on spaces. A Cognito group name has no space and no comma."""
    return frozenset(name for name in re.split(r"[\s,]+", text) if name)


def groups_grant_access(groups: frozenset[str], app_name: str, stage: str) -> bool:
    """Return True if one of the groups opens the app `app_name` on the stage `stage`."""
    allowed = {f"{_ALL_ACCESS_GROUP_PREFIX}-{stage}", f"{app_name}-{stage}"}
    return not allowed.isdisjoint(groups)


def has_app_access(event: dict[str, Any], app_name: str, stage: str) -> bool:
    """Return True if the user who sent the request can open the app `app_name` on the stage `stage`."""
    return groups_grant_access(user_groups(event), app_name, stage)

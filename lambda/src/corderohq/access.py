"""The access check that every API uses. The Cognito groups in the JWT decide what a user can open.

Two kinds of group give access to an app:

- `all-access-{stage}` gives every app of that stage.
- `{app}-{stage}`, for example `hsa-dev`, gives one app on one stage.

Each grant is for one stage only. A prod group gives nothing on dev, and a dev group gives nothing
on prod. A group only grants, so two groups can never conflict.
"""

from __future__ import annotations

import json
from typing import Any

_ALL_ACCESS_GROUP_PREFIX = "all-access"


def user_groups(event: dict[str, Any]) -> frozenset[str]:
    """Return the Cognito groups of the user who sent the request.

    API Gateway sends the `cognito:groups` claim in one of three shapes:
    - A JSON-encoded list string (e.g., `'["hsa-dev", "other-group"]'`)
    - A comma-separated string (e.g., `"hsa-dev,other-group"`)
    - An actual list (when the test harness passes claims directly)

    All three shapes are handled. A claim that cannot be read gives no groups.
    """
    claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
    groups_raw = claims.get("cognito:groups", "")

    if isinstance(groups_raw, list):
        return frozenset(str(g) for g in groups_raw)

    if isinstance(groups_raw, str):
        stripped = groups_raw.strip()
        if not stripped:
            return frozenset()
        if stripped.startswith(("[", "{")):
            try:
                parsed = json.loads(stripped)
            except json.JSONDecodeError:
                return frozenset()
            if not isinstance(parsed, list):
                return frozenset()
            return frozenset(str(g) for g in parsed)
        return frozenset(g.strip() for g in stripped.split(",") if g.strip())

    return frozenset()


def has_app_access(event: dict[str, Any], app_name: str, stage: str) -> bool:
    """Return True if the user can open the app `app_name` on the stage `stage`."""
    allowed = {f"{_ALL_ACCESS_GROUP_PREFIX}-{stage}", f"{app_name}-{stage}"}
    return not allowed.isdisjoint(user_groups(event))

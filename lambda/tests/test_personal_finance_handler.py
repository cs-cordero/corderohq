import json
import os
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any, ClassVar
from unittest.mock import MagicMock, patch

import pytest

os.environ.setdefault("CATEGORY_GROUP_TABLE_NAME", "test-CategoryGroup")
os.environ.setdefault("CATEGORY_TABLE_NAME", "test-Category")
os.environ.setdefault("BUDGET_TABLE_NAME", "test-Budget")
os.environ.setdefault("BUDGET_AUDIT_LOG_TABLE_NAME", "test-BudgetAuditLog")
os.environ.setdefault("TRANSACTIONS_TABLE_NAME", "test-Transactions")
os.environ.setdefault("INCOME_SOURCE_TABLE_NAME", "test-IncomeSource")
os.environ.setdefault("PLANNED_INCOME_TABLE_NAME", "test-PlannedIncome")
os.environ.setdefault("PROFILE_TABLE_NAME", "test-Profile")
os.environ.setdefault("ACCOUNT_TABLE_NAME", "test-Account")
os.environ.setdefault("NETWORTH_SNAPSHOT_TABLE_NAME", "test-NetWorthSnapshot")
os.environ.setdefault("NOTE_TABLE_NAME", "test-Note")
os.environ.setdefault("USER_POOL_ID", "us-east-1_test")
os.environ.setdefault("SSM_API_KEY_PARAM", "/budget/anthropic-api-key")
os.environ.setdefault("STAGE", "test")
os.environ.setdefault("COGNITO_CLIENT_ID", "test-client")
os.environ.setdefault("COGNITO_HOSTED_ORIGIN", "https://auth.example.com")
os.environ.setdefault("APP_NAME", "personal-finance")

from corderohq.accounts import AccountType, CreateAccountArgs, FixedClassAccount
from corderohq.aws.dynamodb import BudgetTargetAmounts
from corderohq.budget.csv_import import assign_fingerprints
from corderohq.budget.transaction_args import UpdateTransactionArgs
from corderohq.budget.treatment import BudgetTreatment, Classification
from corderohq.common import Keep, SetTo
from corderohq.personal_finance_handler import NO_ROWS_MESSAGE, handler

# Stable "now" used across editability-sensitive tests: June 15, 2026 noon UTC.
# Relative to this:
#   - "2026-06" is current → EDITABLE
#   - "2026-07" .. "2027-06" are next 12 months → EDITABLE
#   - "2026-05" is the previous month and grace ended on 2026-06-08 → LOCKED
#   - "2026-03", "2026-04" → LOCKED (older)
_FROZEN_NOW = datetime(2026, 6, 15, 12, 0, 0, tzinfo=UTC)

_EDITABLE_MONTH = "2026-06"


@pytest.fixture(autouse=True)
def _known_categories() -> Iterator[MagicMock]:
    """Make each category id known and active, so that the transaction routes pass their category check.

    A test that patches `_CATEGORY_TABLE` itself gets its own mock instead.
    """

    with patch("corderohq.personal_finance_handler._CATEGORY_TABLE") as mock_ct:
        mock_ct.get_category_by_id.side_effect = lambda category_id: {"categoryId": category_id, "active": True}
        yield mock_ct


_LOCKED_MONTH = "2026-03"


@pytest.fixture(autouse=True)
def _freeze_now() -> "object":
    """Freeze `_now_utc` for every test so editability is deterministic."""

    with patch("corderohq.personal_finance_handler._now_utc", return_value=_FROZEN_NOW) as p:
        yield p


@pytest.fixture(autouse=True)
def _skip_hydration() -> "object":
    """Default lazy-hydration to a no-op for handler tests.

    Densification has its own test module (test_budget_densify.py); most handler
    tests don't care about densify writes and would otherwise need to mock
    `_BUDGET_TABLE.scan` + `_CATEGORY_TABLE.get_all_categories` everywhere. Tests that
    DO want to exercise the hydration path can re-patch this within their scope.
    """

    with patch("corderohq.personal_finance_handler._ensure_hydrated") as p:
        yield p


_ACCESS_GROUP = "all-access-test"


def _with_access_group(groups: str | list[str] | None) -> str | list[str]:
    """Add the access group to `groups`, in the same shape, so that the access check passes."""
    if groups is None:
        return [_ACCESS_GROUP]
    if isinstance(groups, list):
        return [*groups, _ACCESS_GROUP]
    stripped = groups.strip()
    if stripped.startswith("["):
        return json.dumps([*json.loads(stripped), _ACCESS_GROUP])
    return f"{groups},{_ACCESS_GROUP}" if stripped else _ACCESS_GROUP


def _make_event(
    method: str,
    path: str,
    body: dict | None = None,
    query: dict | None = None,
    groups: str | list[str] | None = None,
    access: bool = True,
) -> dict:
    claims: dict[str, object] = {"email": "test@example.com"}
    if access:
        claims["cognito:groups"] = _with_access_group(groups)
    elif groups is not None:
        claims["cognito:groups"] = groups
    event: dict = {
        "requestContext": {
            "http": {"method": method},
            "authorizer": {"jwt": {"claims": claims}},
        },
        "rawPath": path,
    }
    if body is not None:
        event["body"] = json.dumps(body)
    if query is not None:
        event["queryStringParameters"] = query
    return event


# Three movable groups and one system group, for the reorder checks.
_GROUPS = [
    {"groupId": "g1", "name": "Essentials", "order": 0, "system": False},
    {"groupId": "g2", "name": "Wants", "order": 1, "system": False},
    {"groupId": "g3", "name": "Savings", "order": 2, "system": False},
    {"groupId": "g-sys", "name": "Unassigned", "order": 3, "system": True},
]

# Group g1 holds c1, c2, and the inactive c3. c4 is in g2.
_CATEGORIES = [
    {"categoryId": "c1", "name": "Rent", "groupId": "g1", "active": True},
    {"categoryId": "c2", "name": "Power", "groupId": "g1", "active": True},
    {"categoryId": "c3", "name": "Phone", "groupId": "g1", "active": False},
    {"categoryId": "c4", "name": "Games", "groupId": "g2", "active": True},
]


class TestRequestBody:
    @pytest.mark.parametrize("raw", ["{not json", "[1, 2]", "5"])
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_a_body_that_is_not_a_json_object_gets_a_400(self, mock_cg: MagicMock, raw: str) -> None:
        event = _make_event("POST", "/api/category-groups")
        event["body"] = raw
        result = handler(event, None)
        assert result["statusCode"] == 400
        mock_cg.create_category_group.assert_not_called()


@patch("corderohq.personal_finance_handler._STAGE", "test")
@patch("corderohq.personal_finance_handler._APP_NAME", "personal-finance")
class TestAppAccess:
    @pytest.mark.parametrize(
        "groups",
        [
            None,
            [],
            ["all-access-prod"],
            ["personal-finance-prod"],
            ["hsa-test"],
            ["personal-finance-admin-test"],
        ],
    )
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_a_user_without_access_gets_a_403(self, mock_cg: MagicMock, groups: list[str] | None) -> None:
        result = handler(_make_event("GET", "/api/category-groups", groups=groups, access=False), None)
        assert result["statusCode"] == 403
        mock_cg.get_all_category_groups.assert_not_called()

    @patch("corderohq.personal_finance_handler.handle_auth", return_value={"statusCode": 200, "body": "{}"})
    def test_the_sign_in_routes_come_before_the_access_check(self, mock_auth: MagicMock) -> None:
        result = handler(_make_event("POST", "/api/auth/refresh", groups=[], access=False), None)

        assert result["statusCode"] == 200
        mock_auth.assert_called_once()

    @pytest.mark.parametrize("groups", [["all-access-test"], ["personal-finance-test"]])
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_a_user_with_access_gets_through(self, mock_cg: MagicMock, groups: list[str]) -> None:
        mock_cg.get_all_category_groups.return_value = []
        result = handler(_make_event("GET", "/api/category-groups", groups=groups, access=False), None)
        assert result["statusCode"] == 200


class TestGetCategories:
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_returns_categories(self, mock_ct: MagicMock) -> None:
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]
        result = handler(_make_event("GET", "/api/categories"), None)
        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert len(body) == 1
        assert body[0]["name"] == "Groceries"


class TestPostCategory:
    @pytest.mark.parametrize(
        ("body", "message"),
        [
            ({"name": 123, "groupId": "g1"}, "name is required"),
            ({"name": "  ", "groupId": "g1"}, "name is required"),
            ({"name": "x" * 101, "groupId": "g1"}, "name must be at most 100 characters"),
            ({"name": "Pets", "groupId": "g1", "initialTarget": True}, "initialTarget must be"),
        ],
    )
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_rejects_a_bad_body(
        self, mock_ct: MagicMock, mock_cg: MagicMock, mock_bt: MagicMock, body: dict[str, object], message: str
    ) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        result = handler(_make_event("POST", "/api/categories", body=body), None)
        assert result["statusCode"] == 400
        assert message in result["body"]
        mock_ct.create_category.assert_not_called()
        mock_bt.set_single_budget_target.assert_not_called()

    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_creates_category_with_initial_target(
        self, mock_ct: MagicMock, mock_cg: MagicMock, mock_bt: MagicMock
    ) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        mock_ct.create_category.return_value = {
            "categoryId": "cat1",
            "name": "Groceries",
            "active": True,
            "nameHistory": [],
            "groupId": "g1",
            "orderInGroup": 0,
        }

        result = handler(
            _make_event(
                "POST",
                "/api/categories",
                body={"name": "Groceries", "initialTarget": 50_000_000, "groupId": "g1"},
            ),
            None,
        )

        assert result["statusCode"] == 201
        mock_ct.create_category.assert_called_once_with("Groceries", "g1")
        mock_bt.set_single_budget_target.assert_called_once_with(
            _EDITABLE_MONTH, "cat1", BudgetTargetAmounts(carried_amount=50_000_000)
        )

    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_initial_target_defaults_to_zero_when_omitted(
        self, mock_ct: MagicMock, mock_cg: MagicMock, mock_bt: MagicMock
    ) -> None:
        # Spec 14: initialTarget is optional and defaults to $0.
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        mock_ct.create_category.return_value = {
            "categoryId": "cat1",
            "name": "Groceries",
            "active": True,
            "nameHistory": [],
            "groupId": "g1",
            "orderInGroup": 0,
        }
        result = handler(
            _make_event("POST", "/api/categories", body={"name": "Groceries", "groupId": "g1"}),
            None,
        )
        assert result["statusCode"] == 201
        mock_bt.set_single_budget_target.assert_called_once_with(
            _EDITABLE_MONTH, "cat1", BudgetTargetAmounts(carried_amount=0)
        )

    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_initial_target_zero_is_accepted(self, mock_ct: MagicMock, mock_cg: MagicMock, mock_bt: MagicMock) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        mock_ct.create_category.return_value = {
            "categoryId": "cat1",
            "name": "Groceries",
            "active": True,
            "nameHistory": [],
            "groupId": "g1",
            "orderInGroup": 0,
        }
        result = handler(
            _make_event(
                "POST",
                "/api/categories",
                body={"name": "Groceries", "initialTarget": 0, "groupId": "g1"},
            ),
            None,
        )
        assert result["statusCode"] == 201

    def test_returns_400_when_initial_target_negative(self) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/categories",
                body={"name": "Groceries", "initialTarget": -100, "groupId": "g1"},
            ),
            None,
        )
        assert result["statusCode"] == 400

    def test_returns_400_when_name_missing(self) -> None:
        result = handler(
            _make_event("POST", "/api/categories", body={"initialTarget": 100, "groupId": "g1"}),
            None,
        )
        assert result["statusCode"] == 400

    def test_returns_400_when_group_id_missing(self) -> None:
        result = handler(
            _make_event("POST", "/api/categories", body={"name": "Groceries", "initialTarget": 50}),
            None,
        )
        assert result["statusCode"] == 400
        assert "groupId" in result["body"]

    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_returns_400_when_group_id_unknown(self, mock_cg: MagicMock) -> None:
        mock_cg.get_category_group_by_id.return_value = None
        result = handler(
            _make_event(
                "POST",
                "/api/categories",
                body={"name": "Groceries", "initialTarget": 50, "groupId": "unknown"},
            ),
            None,
        )
        assert result["statusCode"] == 400


class TestPutCategory:
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_updates_category_name(self, mock_ct: MagicMock) -> None:
        mock_ct.update_category.return_value = {
            "categoryId": "cat1",
            "name": "New Name",
            "active": True,
            "nameHistory": [],
            "groupId": "g1",
            "orderInGroup": 0,
        }
        result = handler(_make_event("PUT", "/api/categories/cat1", body={"name": "New Name"}), None)
        assert result["statusCode"] == 200

    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_moves_category_to_new_group(self, mock_ct: MagicMock, mock_cg: MagicMock) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g2", "name": "Discretionary"}
        mock_ct.get_category_by_id.return_value = {"categoryId": "cat1", "name": "Coffee", "groupId": "g1"}
        mock_ct.move_to_group.return_value = {
            "categoryId": "cat1",
            "name": "Coffee",
            "groupId": "g2",
            "orderInGroup": 0,
        }
        result = handler(_make_event("PUT", "/api/categories/cat1", body={"groupId": "g2"}), None)
        assert result["statusCode"] == 200
        mock_ct.move_to_group.assert_called_once_with("cat1", "g2")

    def test_returns_400_when_neither_name_nor_group_id_given(self) -> None:
        result = handler(_make_event("PUT", "/api/categories/cat1", body={}), None)
        assert result["statusCode"] == 400

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_returns_404_when_not_found(self, mock_ct: MagicMock) -> None:
        mock_ct.update_category.return_value = None
        result = handler(_make_event("PUT", "/api/categories/cat1", body={"name": "New"}), None)
        assert result["statusCode"] == 404

    @pytest.mark.parametrize("name", [123, "", "   ", "x" * 101])
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_rejects_a_bad_name(self, mock_ct: MagicMock, name: object) -> None:
        result = handler(_make_event("PUT", "/api/categories/cat1", body={"name": name}), None)
        assert result["statusCode"] == 400
        mock_ct.update_category.assert_not_called()


class TestCategoryGroupEndpoints:
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_list_groups(self, mock_cg: MagicMock) -> None:
        mock_cg.get_all_category_groups.return_value = [{"groupId": "g1", "name": "Essentials", "order": 0}]
        result = handler(_make_event("GET", "/api/category-groups"), None)
        assert result["statusCode"] == 200

    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_create_group(self, mock_cg: MagicMock) -> None:
        mock_cg.create_category_group.return_value = {"groupId": "g_new", "name": "Income", "order": 2}
        result = handler(
            _make_event("POST", "/api/category-groups", body={"name": "Income"}),
            None,
        )
        assert result["statusCode"] == 201
        mock_cg.create_category_group.assert_called_once_with("Income")

    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_reorder_groups(self, mock_cg: MagicMock) -> None:
        mock_cg.get_all_category_groups.return_value = _GROUPS
        result = handler(
            _make_event("POST", "/api/category-groups/reorder", body={"order": ["g3", "g1", "g2"]}),
            None,
        )
        assert result["statusCode"] == 200
        mock_cg.reorder.assert_called_once_with(["g3", "g1", "g2"])

    @pytest.mark.parametrize(
        "order",
        [
            ["g3", "g1", "g2", "g-new"],  # an unknown id would create a group
            ["g3", "g1"],  # a group is missing
            ["g3", "g1", "g2", "g1"],  # a group comes twice
            ["g3", "g1", "g2", "g-sys"],  # a system group is never in the list
        ],
    )
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_reorder_groups_rejects_a_bad_list(self, mock_cg: MagicMock, order: list[str]) -> None:
        mock_cg.get_all_category_groups.return_value = _GROUPS
        result = handler(_make_event("POST", "/api/category-groups/reorder", body={"order": order}), None)
        assert result["statusCode"] == 400
        mock_cg.reorder.assert_not_called()

    @pytest.mark.parametrize(
        ("body", "message"),
        [
            ({"name": 123}, "name is required"),
            ({"name": "   "}, "name is required"),
            ({"name": "x" * 101}, "name must be at most 100 characters"),
        ],
    )
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_create_and_rename_group_reject_a_bad_name(
        self, mock_cg: MagicMock, body: dict[str, object], message: str
    ) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        created = handler(_make_event("POST", "/api/category-groups", body=body), None)
        renamed = handler(_make_event("PUT", "/api/category-groups/g1", body=body), None)
        for result in (created, renamed):
            assert result["statusCode"] == 400
            assert message in result["body"]
        mock_cg.create_category_group.assert_not_called()
        mock_cg.update_category_group.assert_not_called()

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_delete_group_blocked_by_active_categories(self, mock_cg: MagicMock, mock_ct: MagicMock) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        mock_ct.get_all_categories.return_value = [
            {"categoryId": "c1", "name": "Groceries", "groupId": "g1", "active": True}
        ]
        result = handler(_make_event("DELETE", "/api/category-groups/g1"), None)
        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        assert body["blockingCategories"][0]["categoryId"] == "c1"
        mock_cg.delete_category_group.assert_not_called()

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_delete_group_succeeds_when_empty(self, mock_cg: MagicMock, mock_ct: MagicMock) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        mock_ct.get_all_categories.return_value = []
        result = handler(_make_event("DELETE", "/api/category-groups/g1"), None)
        assert result["statusCode"] == 200
        mock_cg.delete_category_group.assert_called_once_with("g1")

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_delete_group_moves_deactivated_cats_to_unassigned(self, mock_cg: MagicMock, mock_ct: MagicMock) -> None:
        # Only inactive cats live in the group → delete succeeds and they migrate
        # to the Unassigned sentinel group.
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Old"}
        mock_ct.get_all_categories.return_value = [
            {"categoryId": "c1", "name": "Dead1", "groupId": "g1", "active": False},
            {"categoryId": "c2", "name": "Dead2", "groupId": "g1", "active": False},
        ]
        mock_cg.get_or_create_unassigned.return_value = {"groupId": "g-sys", "name": "Unassigned", "system": True}

        result = handler(_make_event("DELETE", "/api/category-groups/g1"), None)
        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body["movedDeactivatedCategories"] == 2
        # Each inactive cat is moved into Unassigned before the group is deleted.
        assert mock_ct.move_to_group.call_count == 2
        for call in mock_ct.move_to_group.call_args_list:
            assert call.args[1] == "g-sys"
        mock_cg.delete_category_group.assert_called_once_with("g1")

    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_delete_system_group_forbidden(self, mock_cg: MagicMock) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g-sys", "name": "Unassigned", "system": True}
        result = handler(_make_event("DELETE", "/api/category-groups/g-sys"), None)
        assert result["statusCode"] == 403
        mock_cg.delete_category_group.assert_not_called()

    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_rename_system_group_forbidden(self, mock_cg: MagicMock) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g-sys", "name": "Unassigned", "system": True}
        result = handler(
            _make_event("PUT", "/api/category-groups/g-sys", body={"name": "Renamed"}),
            None,
        )
        assert result["statusCode"] == 403
        mock_cg.update_category_group.assert_not_called()

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_reorder_categories(self, mock_cg: MagicMock, mock_ct: MagicMock) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        mock_ct.get_all_categories.return_value = _CATEGORIES
        # c3 is inactive, and it must be in the list. c4 comes from another group and moves to g1.
        order = ["c2", "c3", "c1", "c4"]
        result = handler(
            _make_event("POST", "/api/categories/reorder", body={"groupId": "g1", "order": order}),
            None,
        )
        assert result["statusCode"] == 200
        mock_ct.reorder_in_group.assert_called_once_with("g1", order)

    @pytest.mark.parametrize(
        ("order", "message"),
        [
            (["c2", "c3", "c1", "c-new"], "unknown categoryId"),
            (["c2", "c1"], "each category of the group"),
            (["c2", "c3", "c1", "c1"], "must not repeat"),
        ],
    )
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_GROUP_TABLE")
    def test_reorder_categories_rejects_a_bad_list(
        self, mock_cg: MagicMock, mock_ct: MagicMock, order: list[str], message: str
    ) -> None:
        mock_cg.get_category_group_by_id.return_value = {"groupId": "g1", "name": "Essentials"}
        mock_ct.get_all_categories.return_value = _CATEGORIES
        result = handler(
            _make_event("POST", "/api/categories/reorder", body={"groupId": "g1", "order": order}),
            None,
        )
        assert result["statusCode"] == 400
        assert message in result["body"]
        mock_ct.reorder_in_group.assert_not_called()


class TestDeactivateCategory:
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_deactivates_when_no_future_pins(self, mock_ct: MagicMock, mock_bt: MagicMock) -> None:
        mock_ct.get_category_by_id.return_value = {"categoryId": "cat1", "name": "Groceries", "active": True}
        mock_ct.deactivate.return_value = {"categoryId": "cat1", "name": "Groceries", "active": False}
        mock_bt.get_rows_for_category.return_value = [{"yearMonth": "2026-05", "categoryId": "cat1"}]

        result = handler(_make_event("POST", "/api/categories/cat1/deactivate", body={}), None)

        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body["affectedMonths"] == []
        mock_ct.deactivate.assert_called_once_with("cat1", _EDITABLE_MONTH)

    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_returns_409_when_future_pins_and_no_confirm(self, mock_ct: MagicMock, mock_bt: MagicMock) -> None:
        mock_ct.get_category_by_id.return_value = {"categoryId": "cat1", "name": "Groceries", "active": True}
        mock_bt.get_rows_for_category.return_value = [
            {"yearMonth": month, "categoryId": "cat1"} for month in ("2026-05", "2026-06", "2026-09", "2026-12")
        ]

        result = handler(_make_event("POST", "/api/categories/cat1/deactivate", body={}), None)

        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        assert body["affectedMonths"] == ["2026-09", "2026-12"]
        mock_ct.deactivate.assert_not_called()
        mock_bt.delete_single_budget_target.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_confirmed_deactivate_drops_pins_and_writes_unpin_audit(
        self,
        mock_ct: MagicMock,
        mock_bt: MagicMock,
        mock_audit: MagicMock,
        mock_tt: MagicMock,
    ) -> None:
        mock_ct.get_category_by_id.return_value = {"categoryId": "cat1", "name": "Groceries", "active": True}
        mock_ct.deactivate.return_value = {"categoryId": "cat1", "name": "Groceries", "active": False}
        mock_bt.get_rows_for_category.return_value = [
            {"yearMonth": month, "categoryId": "cat1"} for month in ("2026-05", "2026-06", "2026-09", "2026-12")
        ]
        mock_bt.get_budget_targets.side_effect = [
            [{"categoryId": "cat1", "carriedAmount": 800}],
            [{"categoryId": "cat1", "carriedAmount": 1200}],
        ]

        result = handler(
            _make_event(
                "POST",
                "/api/categories/cat1/deactivate",
                body={"confirm": True, "explanation": "Cleaning up unused category"},
            ),
            None,
        )

        assert result["statusCode"] == 200
        # One CLEAR audit entry for each dropped row, which holds only a carried amount.
        assert mock_audit.write_entry.call_count == 2
        assert {c.kwargs["action"] for c in mock_audit.write_entry.call_args_list} == {"CLEAR"}
        # The future rows are deleted from the Budget table.
        assert mock_bt.delete_single_budget_target.call_count == 2
        # Category is then deactivated last.
        mock_ct.deactivate.assert_called_once_with("cat1", _EDITABLE_MONTH)

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_returns_404_when_category_not_found(self, mock_ct: MagicMock) -> None:
        mock_ct.get_category_by_id.return_value = None
        result = handler(_make_event("POST", "/api/categories/nope/deactivate", body={}), None)
        assert result["statusCode"] == 404

    @pytest.mark.parametrize(
        ("body", "message"),
        [
            ({"confirm": "yes"}, "confirm must be true or false"),
            ({"confirm": True, "explanation": 5}, "explanation must be a string"),
            ({"confirm": True, "explanation": "x" * 1001}, "explanation must be at most 1000 characters"),
        ],
    )
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_rejects_a_bad_body(
        self, mock_ct: MagicMock, mock_bt: MagicMock, body: dict[str, object], message: str
    ) -> None:
        mock_ct.get_category_by_id.return_value = {"categoryId": "cat1", "name": "Groceries", "active": True}
        result = handler(_make_event("POST", "/api/categories/cat1/deactivate", body=body), None)
        assert result["statusCode"] == 400
        assert message in result["body"]
        mock_ct.deactivate.assert_not_called()
        mock_bt.delete_single_budget_target.assert_not_called()


_ADMIN_GROUP_FOR_HARD_DELETE = "personal-finance-admin-test"


class TestHardDeleteCategory:
    """DELETE /api/categories/{id}, the hard delete for admins only."""

    def test_non_admin_returns_403(self) -> None:
        result = handler(
            _make_event(
                "DELETE",
                "/api/categories/cat1",
                body={"confirm": True, "confirmName": "Groceries", "explanation": "cleanup"},
            ),
            None,
        )
        assert result["statusCode"] == 403

    def test_missing_confirm_returns_400(self) -> None:
        result = handler(
            _make_event(
                "DELETE",
                "/api/categories/cat1",
                body={"confirmName": "Groceries", "explanation": "cleanup"},
                groups=[_ADMIN_GROUP_FOR_HARD_DELETE],
            ),
            None,
        )
        assert result["statusCode"] == 400

    def test_missing_explanation_returns_400(self) -> None:
        result = handler(
            _make_event(
                "DELETE",
                "/api/categories/cat1",
                body={"confirm": True, "confirmName": "Groceries"},
                groups=[_ADMIN_GROUP_FOR_HARD_DELETE],
            ),
            None,
        )
        assert result["statusCode"] == 400

    @pytest.mark.parametrize("explanation", [5, "   ", "x" * 1001])
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_bad_explanation_returns_400(self, mock_ct: MagicMock, explanation: object) -> None:
        result = handler(
            _make_event(
                "DELETE",
                "/api/categories/cat1",
                body={"confirm": True, "confirmName": "Groceries", "explanation": explanation},
                groups=[_ADMIN_GROUP_FOR_HARD_DELETE],
            ),
            None,
        )
        assert result["statusCode"] == 400
        mock_ct.delete_category.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_mismatched_confirm_name_returns_400(
        self,
        mock_ct: MagicMock,
        mock_bt: MagicMock,
        mock_tt: MagicMock,
    ) -> None:
        mock_ct.get_category_by_id.return_value = {"categoryId": "cat1", "name": "Groceries"}
        result = handler(
            _make_event(
                "DELETE",
                "/api/categories/cat1",
                body={"confirm": True, "confirmName": "Grocery", "explanation": "cleanup"},
                groups=[_ADMIN_GROUP_FOR_HARD_DELETE],
            ),
            None,
        )
        assert result["statusCode"] == 400
        # Make sure no destructive call was issued.
        mock_bt.delete_all_for_category.assert_not_called()
        mock_tt.delete_all_transactions_for_category.assert_not_called()
        mock_ct.delete_category.assert_not_called()

    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_happy_path_cascades_and_writes_audit_entry(
        self,
        mock_ct: MagicMock,
        mock_bt: MagicMock,
        mock_tt: MagicMock,
        mock_audit: MagicMock,
    ) -> None:
        mock_ct.get_category_by_id.return_value = {"categoryId": "cat1", "name": "Groceries"}
        mock_bt.delete_all_for_category.return_value = 14
        mock_tt.delete_all_transactions_for_category.return_value = 32

        result = handler(
            _make_event(
                "DELETE",
                "/api/categories/cat1",
                body={"confirm": True, "confirmName": "Groceries", "explanation": "Spelling error"},
                groups=[_ADMIN_GROUP_FOR_HARD_DELETE],
            ),
            None,
        )

        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body == {
            "categoryId": "cat1",
            "name": "Groceries",
            "budgetRowsDeleted": 14,
            "transactionsDeleted": 32,
        }

        # Cascade order: budget → transactions → category → audit.
        mock_bt.delete_all_for_category.assert_called_once_with("cat1")
        mock_tt.delete_all_transactions_for_category.assert_called_once_with("cat1")
        mock_ct.delete_category.assert_called_once_with("cat1")
        kwargs = mock_audit.write_entry.call_args.kwargs
        assert kwargs["action"] == "CATEGORY_HARD_DELETE"
        assert kwargs["override"] is True
        assert kwargs["effective_year_month"] is None
        assert kwargs["changes"] == {
            "budgetRowsDeleted": 14,
            "transactionsDeleted": 32,
            "name": "Groceries",
        }


class TestGetCategoryDeletionPreview:
    def test_non_admin_returns_403(self) -> None:
        result = handler(
            _make_event(
                "GET",
                "/api/categories/cat1",
                query={"deletion_preview": "true"},
            ),
            None,
        )
        assert result["statusCode"] == 403

    def test_missing_query_param_returns_400(self) -> None:
        # Without ?deletion_preview=true, the GET route has no other purpose yet.
        result = handler(
            _make_event(
                "GET",
                "/api/categories/cat1",
                groups=[_ADMIN_GROUP_FOR_HARD_DELETE],
            ),
            None,
        )
        assert result["statusCode"] == 400

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_returns_counts_and_locked_months(
        self,
        mock_ct: MagicMock,
        mock_bt: MagicMock,
        mock_tt: MagicMock,
    ) -> None:
        mock_ct.get_category_by_id.return_value = {"categoryId": "cat1", "name": "Groceries"}
        mock_tt.get_rows_for_category.return_value = [{"yearMonth": "2026-03", "sortId": f"s{i}"} for i in range(17)]
        # Both 2026-03 and 2026-05 are LOCKED relative to _FROZEN_NOW (2026-06-15): grace for
        # 2026-05 ended on 2026-06-08. 2026-06 is the current month, and 2026-07 is in the future.
        mock_bt.get_rows_for_category.return_value = [
            {"yearMonth": month, "categoryId": "cat1"} for month in ("2026-03", "2026-05", "2026-06", "2026-07")
        ]

        result = handler(
            _make_event(
                "GET",
                "/api/categories/cat1",
                query={"deletion_preview": "true"},
                groups=[_ADMIN_GROUP_FOR_HARD_DELETE],
            ),
            None,
        )

        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body["deletionPreview"]["budgetRows"] == 4
        assert body["deletionPreview"]["transactions"] == 17
        assert body["deletionPreview"]["lockedMonthsAffected"] == ["2026-03", "2026-05"]


class TestGetBudget:
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_dense_month_returns_stored_rows_directly(self, mock_bt: MagicMock, mock_ct: MagicMock) -> None:
        # _EDITABLE_MONTH == current ym → dense, no walk-back.
        mock_bt.scan.return_value = [{"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}]
        mock_bt.get_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_ct.get_all_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]

        result = handler(_make_event("GET", f"/api/budget/{_EDITABLE_MONTH}"), None)

        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body == [{"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}]

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_future_month_returns_walkback_resolved_with_pinned_flag(
        self, mock_bt: MagicMock, mock_ct: MagicMock
    ) -> None:
        # Current = 2026-06, asking for 2026-09 (future). No own value at 09 → walk back to 06.
        mock_bt.scan.return_value = [{"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}]
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]

        result = handler(_make_event("GET", "/api/budget/2026-09"), None)

        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body == [{"yearMonth": "2026-09", "categoryId": "cat1", "carriedAmount": 500, "inherited": True}]

    def test_returns_400_for_invalid_month(self) -> None:
        result = handler(_make_event("GET", "/api/budget/invalid"), None)
        assert result["statusCode"] == 400


_FUTURE_MONTH = "2026-09"


class TestPostBudgetReplace:
    @pytest.mark.parametrize(
        ("target", "message"),
        [
            ({"categoryId": "cat1", "carriedAmount": -1}, "carriedAmount must be an integer of 0 or more"),
            (
                {"categoryId": "cat1", "carriedAmount": 500, "pinnedAmount": -1},
                "pinnedAmount must be an integer of 0 or more",
            ),
        ],
    )
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_rejects_a_negative_amount(
        self, mock_bt: MagicMock, mock_audit: MagicMock, target: dict[str, object], message: str
    ) -> None:
        body = {"targets": [{**target, "explanation": "Less"}]}

        result = handler(_make_event("POST", f"/api/budget/{_EDITABLE_MONTH}/replace", body=body), None)

        assert result["statusCode"] == 400
        assert message in result["body"]
        mock_bt.set_all_budget_targets.assert_not_called()
        mock_audit.write_entry.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_sets_targets_and_writes_audit(self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock) -> None:
        mock_bt.get_budget_targets.return_value = []
        mock_bt.set_all_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_tt.list_transactions_for_month.return_value = []
        mock_audit.write_entry.return_value = {}

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/replace",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "Initial budget setup"}],
                },
            ),
            None,
        )
        assert result["statusCode"] == 200
        mock_audit.write_entry.assert_called_once()
        # New row → CREATE entry.
        assert mock_audit.write_entry.call_args.kwargs["action"] == "CREATE"

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_emits_update_audit_when_amount_changes(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_bt.set_all_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 750}
        ]
        mock_tt.list_transactions_for_month.return_value = []
        mock_audit.write_entry.return_value = {}

        handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/replace",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 750, "explanation": "Bumping grocery target"}],
                },
            ),
            None,
        )
        kwargs = mock_audit.write_entry.call_args.kwargs
        assert kwargs["action"] == "UPDATE"
        assert kwargs["changes"] == {"carriedAmount": {"before": 500, "after": 750}}

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_skips_audit_for_unchanged_amount(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_bt.set_all_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_tt.list_transactions_for_month.return_value = []

        handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/replace",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "No-op resubmit"}],
                },
            ),
            None,
        )
        mock_audit.write_entry.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_returns_409_when_body_missing_existing_category(self, mock_bt: MagicMock, mock_tt: MagicMock) -> None:
        # cat2 has an existing row but isn't in the body → body-completeness violation.
        mock_bt.get_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500},
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat2", "carriedAmount": 300},
        ]
        mock_tt.list_transactions_for_month.return_value = []

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/replace",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 600, "explanation": "Forgot cat2"}],
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        assert body["missingCategoryIds"] == ["cat2"]
        mock_bt.set_all_budget_targets.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_returns_409_when_body_missing_category_with_nonzero_transaction(
        self, mock_bt: MagicMock, mock_tt: MagicMock
    ) -> None:
        # cat2 has a transaction but no existing row → still required in body.
        mock_bt.get_budget_targets.return_value = []
        mock_tt.list_transactions_for_month.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat2", "amount": 5000000},
        ]

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/replace",
                body={
                    "targets": [
                        {
                            "categoryId": "cat1",
                            "carriedAmount": 500,
                            "explanation": "Missing cat2 which has a transaction",
                        }
                    ],
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        assert body["missingCategoryIds"] == ["cat2"]

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_zero_amount_transaction_not_required_in_body(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = []
        mock_bt.set_all_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_tt.list_transactions_for_month.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat2", "amount": 0},
        ]
        mock_audit.write_entry.return_value = {}

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/replace",
                body={
                    "targets": [
                        {
                            "categoryId": "cat1",
                            "carriedAmount": 500,
                            "explanation": "cat2 only has a $0 transaction so it's not required",
                        }
                    ],
                },
            ),
            None,
        )
        assert result["statusCode"] == 200

    def test_returns_409_for_future_month(self) -> None:
        # /replace is for dense months only; future months go to /update.
        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_FUTURE_MONTH}/replace",
                body={
                    "targets": [
                        {
                            "categoryId": "cat1",
                            "carriedAmount": 500,
                            "explanation": "Trying to use replace for a future month",
                        }
                    ],
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        assert body["yearMonth"] == _FUTURE_MONTH
        assert "use /update" in body["error"]

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_each_changed_target_needs_an_explanation(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = [
            {"categoryId": "cat1", "carriedAmount": 500},
            {"categoryId": "cat2", "carriedAmount": 100},
            {"categoryId": "cat3", "carriedAmount": 300},
        ]
        mock_tt.list_transactions_for_month.return_value = []
        body = {
            "targets": [
                {"categoryId": "cat1", "carriedAmount": 600},
                {"categoryId": "cat2", "carriedAmount": 100},
                {"categoryId": "cat3", "carriedAmount": 400, "explanation": "   "},
            ],
        }

        result = handler(_make_event("POST", f"/api/budget/{_EDITABLE_MONTH}/replace", body=body), None)

        assert result["statusCode"] == 400
        response = json.loads(result["body"])
        assert response["entriesWithoutExplanation"] == [0, 2]
        assert "targets[0], targets[2]" in response["error"]
        mock_bt.set_all_budget_targets.assert_not_called()
        mock_audit.write_entry.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_each_audit_entry_uses_the_explanation_of_its_target(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = [
            {"categoryId": "cat1", "carriedAmount": 500},
            {"categoryId": "cat2", "carriedAmount": 100},
            {"categoryId": "cat3", "carriedAmount": 300},
        ]
        mock_bt.set_all_budget_targets.return_value = []
        mock_tt.list_transactions_for_month.return_value = []
        body = {
            "targets": [
                {"categoryId": "cat1", "carriedAmount": 600, "explanation": "More food"},
                {"categoryId": "cat2", "carriedAmount": 100},
                {"categoryId": "cat3", "carriedAmount": 200, "pinnedAmount": 250, "explanation": "Less fuel"},
            ],
        }

        result = handler(_make_event("POST", f"/api/budget/{_EDITABLE_MONTH}/replace", body=body), None)

        assert result["statusCode"] == 200
        entries = [
            (call.kwargs["category_id"], call.kwargs["action"], call.kwargs["explanation"])
            for call in mock_audit.write_entry.call_args_list
        ]
        assert entries == [
            ("cat1", "UPDATE", "More food"),
            ("cat3", "UPDATE", "Less fuel"),
            ("cat3", "PIN", "Less fuel"),
        ]

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_the_server_ignores_an_explanation_in_the_body(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = [{"categoryId": "cat1", "carriedAmount": 500}]
        mock_tt.list_transactions_for_month.return_value = []
        body = {"targets": [{"categoryId": "cat1", "carriedAmount": 600}], "explanation": "In the body"}

        result = handler(_make_event("POST", f"/api/budget/{_EDITABLE_MONTH}/replace", body=body), None)

        assert result["statusCode"] == 400
        mock_bt.set_all_budget_targets.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_a_target_with_no_stored_row_needs_an_explanation(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        # cat2 has a transaction and no row. The body must hold it, and its new row is a change.
        mock_bt.get_budget_targets.return_value = [{"categoryId": "cat1", "carriedAmount": 500}]
        mock_tt.list_transactions_for_month.return_value = [{"categoryId": "cat2", "amount": 5_000_000}]
        body = {"targets": [{"categoryId": "cat1", "carriedAmount": 500}, {"categoryId": "cat2", "carriedAmount": 0}]}

        result = handler(_make_event("POST", f"/api/budget/{_EDITABLE_MONTH}/replace", body=body), None)

        assert result["statusCode"] == 400
        assert json.loads(result["body"])["entriesWithoutExplanation"] == [1]
        mock_bt.set_all_budget_targets.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_a_category_with_no_row_and_no_transaction_can_stay_out_of_the_body(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        # A category made after this month has no row here. An edit of this month must not make one.
        mock_bt.get_budget_targets.return_value = [{"categoryId": "cat1", "carriedAmount": 500}]
        mock_bt.set_all_budget_targets.return_value = []
        mock_tt.list_transactions_for_month.return_value = []
        body = {"targets": [{"categoryId": "cat1", "carriedAmount": 550, "explanation": "A bit more"}]}

        result = handler(_make_event("POST", f"/api/budget/{_EDITABLE_MONTH}/replace", body=body), None)

        assert result["statusCode"] == 200
        written = mock_bt.set_all_budget_targets.call_args.args[1]
        assert set(written) == {"cat1"}

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_audit_entry_snapshots_jwt_user_identity(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        # The audit row's `user` is a {sub, email, username} snapshot drawn from
        # the JWT claims at request time — not just an email string. See the
        # "Audit user identity" section in docs/personal-finance-architecture.md.
        mock_bt.get_budget_targets.return_value = []
        mock_bt.set_all_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_tt.list_transactions_for_month.return_value = []
        mock_audit.write_entry.return_value = {}

        event = _make_event(
            "POST",
            f"/api/budget/{_EDITABLE_MONTH}/replace",
            body={
                "targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "Initial budget setup"}],
            },
        )
        event["requestContext"]["authorizer"]["jwt"]["claims"].update(
            {"sub": "user-sub-abc", "cognito:username": "alice"}
        )

        handler(event, None)

        kwargs = mock_audit.write_entry.call_args.kwargs
        assert kwargs["user"] == {
            "sub": "user-sub-abc",
            "email": "test@example.com",
            "username": "alice",
        }


class TestGetTransactions:
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_returns_transactions_for_month(self, mock_tt: MagicMock) -> None:
        mock_tt.list_transactions_for_month.return_value = [{"yearMonth": _EDITABLE_MONTH, "description": "Coffee"}]
        result = handler(_make_event("GET", "/api/transactions", query={"month": _EDITABLE_MONTH}), None)
        assert result["statusCode"] == 200

    def test_returns_400_when_month_missing(self) -> None:
        result = handler(_make_event("GET", "/api/transactions"), None)
        assert result["statusCode"] == 400


class TestPostTransactionsCommit:
    """Atomic CSV commit: all-or-nothing pre-flight validation."""

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_happy_path_batch_creates(self, mock_ct: MagicMock, mock_tt: MagicMock) -> None:
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]
        mock_tt.batch_create_transaction.return_value = [
            {
                "yearMonth": _EDITABLE_MONTH,
                "sortId": "2026-06-15#a",
                "amount": 50,
                "transactionDate": "2026-06-15",
                "description": "x",
                "categoryId": "cat1",
            },
        ]

        result = handler(
            _make_event(
                "POST",
                "/api/transactions/commit",
                body={
                    "rows": [
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-15",
                            "description": "Coffee",
                            "amount": 5_000_000,
                            "categoryId": "cat1",
                        },
                    ],
                },
            ),
            None,
        )

        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body["count"] == 1
        mock_tt.batch_create_transaction.assert_called_once()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_aborts_when_any_row_invalid_and_returns_full_validation_list(
        self, mock_ct: MagicMock, mock_tt: MagicMock
    ) -> None:
        # cat1 exists; row 1 has unknown categoryId; row 2 targets a locked month.
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]

        result = handler(
            _make_event(
                "POST",
                "/api/transactions/commit",
                body={
                    "rows": [
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-10",
                            "description": "good row",
                            "amount": 1_000_000,
                            "categoryId": "cat1",
                        },
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-12",
                            "description": "bad category",
                            "amount": 2_000_000,
                            "categoryId": "unknown",
                        },
                        {
                            "transactionDate": f"{_LOCKED_MONTH}-05",
                            "description": "locked month",
                            "amount": 3_000_000,
                            "categoryId": "cat1",
                        },
                    ],
                },
            ),
            None,
        )

        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        # Every row's status, including the good one, is in the list — no one-at-a-time.
        assert len(body["validations"]) == 3
        issues_by_index = {v["index"]: v["issues"] for v in body["validations"]}
        assert issues_by_index[0] == []
        assert "missing_category" in issues_by_index[1]
        assert "locked_month" in issues_by_index[2]
        mock_tt.batch_create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_override_with_admin_bypasses_locked_month_check(self, mock_ct: MagicMock, mock_tt: MagicMock) -> None:
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]
        mock_tt.batch_create_transaction.return_value = [
            {
                "yearMonth": _LOCKED_MONTH,
                "sortId": "x",
                "amount": 1,
                "transactionDate": "x",
                "description": "x",
                "categoryId": "cat1",
            },
        ]

        result = handler(
            _make_event(
                "POST",
                "/api/transactions/commit",
                body={
                    "rows": [
                        {
                            "transactionDate": f"{_LOCKED_MONTH}-05",
                            "description": "Locked-month commit",
                            "amount": 1_000_000,
                            "categoryId": "cat1",
                        },
                    ],
                    "override": True,
                },
                groups=[_ADMIN_GROUP_FOR_HARD_DELETE],
            ),
            None,
        )

        assert result["statusCode"] == 200
        mock_tt.batch_create_transaction.assert_called_once()

    def test_missing_rows_returns_400(self) -> None:
        result = handler(_make_event("POST", "/api/transactions/commit", body={}), None)
        assert result["statusCode"] == 400


class TestPostTransaction:
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_creates_transaction(self, mock_tt: MagicMock) -> None:
        mock_tt.create_transaction.return_value = {
            "yearMonth": _EDITABLE_MONTH,
            "sortId": "2026-06-15#abc",
            "description": "Coffee",
        }
        result = handler(
            _make_event(
                "POST",
                "/api/transactions",
                body={
                    "transactionDate": "2026-06-15",
                    "description": "Coffee",
                    "amount": 5000000,
                    "categoryId": "cat1",
                },
            ),
            None,
        )
        assert result["statusCode"] == 201
        assert mock_tt.create_transaction.call_args.args[0].year_month == _EDITABLE_MONTH

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_the_month_comes_from_the_date_and_not_from_the_body(self, mock_tt: MagicMock) -> None:
        mock_tt.create_transaction.return_value = {}
        body = {
            "yearMonth": _LOCKED_MONTH,
            "transactionDate": "2026-06-20",
            "description": "Coffee",
            "amount": 5,
            "categoryId": "cat1",
        }
        result = handler(_make_event("POST", "/api/transactions", body=body), None)
        assert result["statusCode"] == 201
        assert mock_tt.create_transaction.call_args.args[0].year_month == _EDITABLE_MONTH

    def test_an_invalid_date_returns_400(self) -> None:
        body = {"transactionDate": "2026-06-31", "description": "Coffee", "amount": 5, "categoryId": "cat1"}
        result = handler(_make_event("POST", "/api/transactions", body=body), None)
        assert result["statusCode"] == 400
        assert "transactionDate" in result["body"]

    def test_returns_400_when_field_missing(self) -> None:
        result = handler(
            _make_event("POST", "/api/transactions", body={"yearMonth": _EDITABLE_MONTH}),
            None,
        )
        assert result["statusCode"] == 400

    @pytest.mark.parametrize(
        ("category", "message"),
        [
            (None, "categoryId 'cat1' does not exist"),
            ({"categoryId": "cat1", "active": False}, "categoryId 'cat1' is deactivated"),
        ],
    )
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_rejects_an_unknown_or_inactive_category(
        self, mock_tt: MagicMock, _known_categories: MagicMock, category: dict[str, Any] | None, message: str
    ) -> None:
        _known_categories.get_category_by_id.side_effect = None
        _known_categories.get_category_by_id.return_value = category
        body = {"transactionDate": "2026-06-15", "description": "Coffee", "amount": 5, "categoryId": "cat1"}
        result = handler(_make_event("POST", "/api/transactions", body=body), None)
        assert result["statusCode"] == 400
        assert message in result["body"]
        mock_tt.create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_rejects_a_description_that_is_too_long(self, mock_tt: MagicMock) -> None:
        body = {"transactionDate": "2026-06-15", "description": "x" * 501, "amount": 5, "categoryId": "cat1"}
        result = handler(_make_event("POST", "/api/transactions", body=body), None)
        assert result["statusCode"] == 400
        assert "description must be at most 500 characters" in result["body"]
        mock_tt.create_transaction.assert_not_called()


class TestUpdateTransaction:
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_updates_transaction(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = {"yearMonth": _EDITABLE_MONTH, "sortId": "2026-06-15#abc"}
        mock_tt.update_transaction.return_value = {
            "yearMonth": _EDITABLE_MONTH,
            "sortId": "2026-06-15#abc",
            "description": "Updated",
        }
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/update",
                body={
                    "yearMonth": _EDITABLE_MONTH,
                    "sortId": "2026-06-15#abc",
                    "description": "Updated",
                },
            ),
            None,
        )
        assert result["statusCode"] == 200

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_returns_404_when_not_found(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = None
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/update",
                body={
                    "yearMonth": _EDITABLE_MONTH,
                    "sortId": "nonexistent",
                    "description": "X",
                },
            ),
            None,
        )
        assert result["statusCode"] == 404

    def test_returns_400_when_keys_missing(self) -> None:
        result = handler(
            _make_event("POST", "/api/transactions/update", body={"description": "X"}),
            None,
        )
        assert result["statusCode"] == 400

    @pytest.mark.parametrize(
        "keys",
        [
            {"yearMonth": 202606, "sortId": "s"},
            {"yearMonth": _EDITABLE_MONTH, "sortId": 5},
            {"yearMonth": "June", "sortId": "s"},
        ],
    )
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_returns_400_for_bad_keys(self, mock_tt: MagicMock, keys: dict[str, Any]) -> None:
        result = handler(_make_event("POST", "/api/transactions/update", body={**keys, "description": "X"}), None)
        assert result["statusCode"] == 400
        mock_tt.get_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_keeps_a_stored_inactive_category_but_refuses_a_new_one(
        self, mock_tt: MagicMock, _known_categories: MagicMock
    ) -> None:
        _known_categories.get_category_by_id.side_effect = lambda category_id: {
            "categoryId": category_id,
            "active": False,
        }
        mock_tt.get_transaction.return_value = {
            "yearMonth": _EDITABLE_MONTH,
            "sortId": "s",
            "budgetTreatment": "BUDGET_IMPACTING",
            "categoryId": "old",
        }
        mock_tt.update_transaction.return_value = {}
        keep = {"yearMonth": _EDITABLE_MONTH, "sortId": "s", "budgetTreatment": "BUDGET_IMPACTING", "categoryId": "old"}
        change = {**keep, "categoryId": "other"}
        assert handler(_make_event("POST", "/api/transactions/update", body=keep), None)["statusCode"] == 200
        result = handler(_make_event("POST", "/api/transactions/update", body=change), None)
        assert result["statusCode"] == 400
        assert "categoryId 'other' is deactivated" in result["body"]


class TestUpdateTransactionDate:
    _STORED: ClassVar[dict[str, object]] = {
        "yearMonth": _EDITABLE_MONTH,
        "sortId": "2026-06-15#A",
        "transactionDate": "2026-06-15",
        "description": "Coffee",
        "amount": 5,
    }

    def _update(self, **body: object) -> dict:
        full = {"yearMonth": _EDITABLE_MONTH, "sortId": "2026-06-15#A", **body}
        return handler(_make_event("POST", "/api/transactions/update", body=full), None)

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_a_date_in_the_same_month_moves_the_item(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = self._STORED
        mock_tt.move_transaction.return_value = {"yearMonth": _EDITABLE_MONTH, "sortId": "2026-06-20#B"}
        result = self._update(transactionDate="2026-06-20")
        assert result["statusCode"] == 200
        assert json.loads(result["body"])["sortId"] == "2026-06-20#B"
        existing, args, new_date = mock_tt.move_transaction.call_args.args
        assert (existing, new_date) == (self._STORED, "2026-06-20")
        assert args.description == Keep()
        mock_tt.update_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_a_date_in_a_different_month_with_a_second_field(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = self._STORED
        mock_tt.move_transaction.return_value = {"yearMonth": "2026-07", "sortId": "2026-07-01#B"}
        result = self._update(transactionDate="2026-07-01", description="Tea")
        assert result["statusCode"] == 200
        _, args, new_date = mock_tt.move_transaction.call_args.args
        assert new_date == "2026-07-01"
        assert args.description == SetTo("Tea")

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_the_same_date_runs_the_usual_update(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = self._STORED
        mock_tt.update_transaction.return_value = {**self._STORED, "description": "Tea"}
        result = self._update(transactionDate="2026-06-15", description="Tea")
        assert result["statusCode"] == 200
        mock_tt.move_transaction.assert_not_called()
        mock_tt.update_transaction.assert_called_once()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_an_invalid_date_returns_400(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = self._STORED
        result = self._update(transactionDate="June 20")
        assert result["statusCode"] == 400
        mock_tt.move_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_an_old_item_that_does_not_exist_returns_404(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = None
        assert self._update(transactionDate="2026-06-20")["statusCode"] == 404

        mock_tt.get_transaction.return_value = self._STORED
        mock_tt.move_transaction.return_value = None
        assert self._update(transactionDate="2026-06-20")["statusCode"] == 404

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_a_locked_new_month_returns_409(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = self._STORED
        result = self._update(transactionDate=f"{_LOCKED_MONTH}-10")
        assert result["statusCode"] == 409
        mock_tt.move_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_a_locked_old_month_returns_409(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = {**self._STORED, "yearMonth": _LOCKED_MONTH}
        body = {"yearMonth": _LOCKED_MONTH, "sortId": "2026-03-15#A", "transactionDate": "2026-06-20"}
        result = handler(_make_event("POST", "/api/transactions/update", body=body), None)
        assert result["statusCode"] == 409
        mock_tt.move_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_the_override_permits_a_locked_new_month(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = self._STORED
        mock_tt.move_transaction.return_value = {"yearMonth": _LOCKED_MONTH}
        body = {
            "yearMonth": _EDITABLE_MONTH,
            "sortId": "2026-06-15#A",
            "transactionDate": f"{_LOCKED_MONTH}-10",
            "override": True,
        }
        event = _make_event("POST", "/api/transactions/update", body=body, groups=[_ADMIN_GROUP])
        assert handler(event, None)["statusCode"] == 200


class TestDeleteTransactions:
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_batch_deletes_transactions(self, mock_tt: MagicMock) -> None:
        mock_tt.batch_delete_transaction.return_value = 2
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/delete",
                body={
                    "items": [
                        {"yearMonth": _EDITABLE_MONTH, "sortId": "2026-06-15#abc"},
                        {"yearMonth": _EDITABLE_MONTH, "sortId": "2026-06-16#def"},
                    ],
                },
            ),
            None,
        )
        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body["deleted"] == 2

    def test_returns_400_when_items_missing(self) -> None:
        result = handler(_make_event("POST", "/api/transactions/delete", body={}), None)
        assert result["statusCode"] == 400

    def test_returns_400_when_items_empty(self) -> None:
        result = handler(_make_event("POST", "/api/transactions/delete", body={"items": []}), None)
        assert result["statusCode"] == 400

    @pytest.mark.parametrize(
        "item",
        [
            "2026-06#abc",
            {"yearMonth": 202606, "sortId": "s"},
            {"yearMonth": "June", "sortId": "s"},
            {"yearMonth": _EDITABLE_MONTH},
        ],
    )
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_returns_400_for_a_bad_item(self, mock_tt: MagicMock, item: object) -> None:
        result = handler(_make_event("POST", "/api/transactions/delete", body={"items": [item]}), None)
        assert result["statusCode"] == 400
        mock_tt.batch_delete_transaction.assert_not_called()


class TestGetSummary:
    @patch("corderohq.personal_finance_handler.compute_income_plan")
    @patch("corderohq.personal_finance_handler.compute_summary")
    def test_returns_summary(self, mock_summary: MagicMock, mock_income: MagicMock) -> None:
        mock_summary.return_value = {
            "yearMonth": _EDITABLE_MONTH,
            "categories": [],
            "totals": {"budgeted": 0, "actual": 0, "delta": 0},
        }
        mock_income.return_value = {"plannedNetIncome": 0}
        result = handler(_make_event("GET", "/api/summary", query={"month": _EDITABLE_MONTH}), None)
        assert result["statusCode"] == 200

    @patch("corderohq.personal_finance_handler.compute_income_plan")
    @patch("corderohq.personal_finance_handler.compute_summary")
    def test_left_to_assign_is_planned_income_minus_targets(
        self, mock_summary: MagicMock, mock_income: MagicMock
    ) -> None:
        mock_summary.return_value = {
            "yearMonth": _EDITABLE_MONTH,
            "categories": [],
            "totals": {"budgeted": 7_000_000_000, "actual": 6_000_000_000, "delta": 1_000_000_000},
        }
        mock_income.return_value = {"plannedNetIncome": 8_000_000_000}
        result = handler(_make_event("GET", "/api/summary", query={"month": _EDITABLE_MONTH}), None)
        body = json.loads(result["body"])
        assert body["income"] == {"plannedNetIncome": 8_000_000_000, "leftToAssign": 1_000_000_000}

    def test_returns_400_when_month_missing(self) -> None:
        result = handler(_make_event("GET", "/api/summary"), None)
        assert result["statusCode"] == 400


class TestMonthThatDoesNotExist:
    """Each route with a month refuses a month such as 2026-13. The shared YEAR_MONTH_PATTERN holds the rule."""

    @pytest.mark.parametrize(
        ("method", "path", "query", "body"),
        [
            ("GET", "/api/budget/2026-13", None, None),
            ("POST", "/api/budget/2026-00/update", None, {"targets": []}),
            ("GET", "/api/summary", {"month": "2026-13"}, None),
            ("GET", "/api/transactions", {"month": "2026-13"}, None),
            ("GET", "/api/income/2026-13", None, None),
        ],
    )
    def test_returns_400(
        self, method: str, path: str, query: dict[str, str] | None, body: dict[str, object] | None
    ) -> None:
        result = handler(_make_event(method, path, query=query, body=body), None)
        assert result["statusCode"] == 400


class TestGetAuditLog:
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    def test_returns_audit_entries(self, mock_audit: MagicMock) -> None:
        mock_audit.read_recent_entries.return_value = [{"sortId": "01AAA", "action": "CREATE"}]
        result = handler(_make_event("GET", "/api/audit-log"), None)
        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert len(body) == 1

    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    def test_respects_limit_param(self, mock_audit: MagicMock) -> None:
        mock_audit.read_recent_entries.return_value = []
        handler(_make_event("GET", "/api/audit-log", query={"limit": "10"}), None)
        mock_audit.read_recent_entries.assert_called_once_with(10)

    @pytest.mark.parametrize("limit", ["abc", "0", "201", "-5", "2.5", ""])
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    def test_a_bad_limit_returns_400(self, mock_audit: MagicMock, limit: str) -> None:
        result = handler(_make_event("GET", "/api/audit-log", query={"limit": limit}), None)
        assert result["statusCode"] == 400
        mock_audit.read_recent_entries.assert_not_called()


class TestPostBudgetUpdate:
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_rejects_an_explanation_that_is_too_long(self, mock_bt: MagicMock, mock_audit: MagicMock) -> None:
        body = {"targets": [{"categoryId": "cat1", "carriedAmount": 5, "explanation": "x" * 1001}]}

        result = handler(_make_event("POST", f"/api/budget/{_FUTURE_MONTH}/update", body=body), None)

        assert result["statusCode"] == 400
        assert "explanation must be at most 1000 characters" in result["body"]
        mock_bt.set_single_budget_target.assert_not_called()
        mock_audit.write_entry.assert_not_called()

    @pytest.mark.parametrize("field", ["carriedAmount", "pinnedAmount"])
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_rejects_a_negative_amount(self, mock_bt: MagicMock, mock_audit: MagicMock, field: str) -> None:
        body = {"targets": [{"categoryId": "cat1", field: -1, "explanation": "Less"}]}

        result = handler(_make_event("POST", f"/api/budget/{_FUTURE_MONTH}/update", body=body), None)

        assert result["statusCode"] == 400
        assert f"{field} must be an integer of 0 or more" in result["body"]
        mock_bt.set_single_budget_target.assert_not_called()
        mock_audit.write_entry.assert_not_called()

    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_a_changed_target_needs_an_explanation(
        self, mock_bt: MagicMock, mock_ct: MagicMock, mock_audit: MagicMock
    ) -> None:
        mock_bt.scan.return_value = [{"yearMonth": _FUTURE_MONTH, "categoryId": "cat2", "carriedAmount": 300}]
        body = {
            "targets": [
                {"categoryId": "cat2", "carriedAmount": 300},
                {"categoryId": "cat1", "carriedAmount": 500},
            ],
            "explanation": "In the body",
        }

        result = handler(_make_event("POST", f"/api/budget/{_FUTURE_MONTH}/update", body=body), None)

        assert result["statusCode"] == 400
        assert json.loads(result["body"])["entriesWithoutExplanation"] == [1]
        mock_bt.set_single_budget_target.assert_not_called()
        mock_audit.write_entry.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_sets_an_own_value_in_a_future_month(
        self,
        mock_bt: MagicMock,
        mock_ct: MagicMock,
        mock_audit: MagicMock,
        mock_tt: MagicMock,
    ) -> None:
        # No own value yet; current=2026-06, set 2026-09 cat1=500.
        mock_bt.scan.return_value = []
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_FUTURE_MONTH}/update",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "Holiday spending bump"}],
                },
            ),
            None,
        )
        assert result["statusCode"] == 200
        mock_bt.set_single_budget_target.assert_called_once_with(
            _FUTURE_MONTH, "cat1", BudgetTargetAmounts(carried_amount=500)
        )

        audit_kwargs = mock_audit.write_entry.call_args.kwargs
        assert audit_kwargs["action"] == "UPDATE"
        assert audit_kwargs["changes"] == {"carriedAmount": {"before": None, "after": 500}}

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_null_carried_amount_writes_a_clear_entry(
        self,
        mock_bt: MagicMock,
        mock_ct: MagicMock,
        mock_audit: MagicMock,
        mock_tt: MagicMock,
    ) -> None:
        mock_bt.scan.return_value = [
            {"yearMonth": _FUTURE_MONTH, "categoryId": "cat1", "carriedAmount": 800},
        ]
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]

        handler(
            _make_event(
                "POST",
                f"/api/budget/{_FUTURE_MONTH}/update",
                body={
                    "targets": [
                        {"categoryId": "cat1", "carriedAmount": None, "explanation": "Remove the holiday value"}
                    ],
                },
            ),
            None,
        )

        mock_bt.delete_single_budget_target.assert_called_once_with(_FUTURE_MONTH, "cat1")
        kwargs = mock_audit.write_entry.call_args.kwargs
        assert kwargs["action"] == "CLEAR"
        assert kwargs["changes"] == {"carriedAmount": {"before": 800, "after": None}}

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_same_value_is_a_no_op(
        self,
        mock_bt: MagicMock,
        mock_ct: MagicMock,
        mock_audit: MagicMock,
        mock_tt: MagicMock,
    ) -> None:
        # Re-submitting the same value should not write or audit.
        mock_bt.scan.return_value = [
            {"yearMonth": _FUTURE_MONTH, "categoryId": "cat1", "carriedAmount": 500},
        ]
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]

        handler(
            _make_event(
                "POST",
                f"/api/budget/{_FUTURE_MONTH}/update",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "Resubmit the same value"}],
                },
            ),
            None,
        )
        mock_bt.set_single_budget_target.assert_not_called()
        mock_audit.write_entry.assert_not_called()

    def test_rejects_dense_month(self) -> None:
        # Current month → /replace territory.
        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/update",
                body={
                    "targets": [
                        {"categoryId": "cat1", "carriedAmount": 500, "explanation": "Wrong endpoint for current month"}
                    ],
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        assert "use /replace" in body["error"]

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_matches_inherited_value_warning(
        self,
        mock_bt: MagicMock,
        mock_ct: MagicMock,
        mock_audit: MagicMock,
        mock_tt: MagicMock,
    ) -> None:
        # Current=06 with cat1=500. Setting 2026-09=500 → 2026-09 inherits 500 already.
        mock_bt.scan.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500},
        ]
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_FUTURE_MONTH}/update",
                body={
                    "targets": [
                        {
                            "categoryId": "cat1",
                            "carriedAmount": 500,
                            "explanation": "Pin to the value that would have carried forward anyway",
                        }
                    ],
                },
            ),
            None,
        )
        body = json.loads(result["body"])
        assert "cat1" in body["warnings"]["matchesInheritedValue"]

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_later_carried_changes_warning(
        self,
        mock_bt: MagicMock,
        mock_ct: MagicMock,
        mock_audit: MagicMock,
        mock_tt: MagicMock,
    ) -> None:
        # 2026-12 holds its own value (after the 2026-09 change). Should appear in warnings.
        # scan_all called twice: before writes (no 2026-12 cat1) and after (still has the
        # untouched 2026-12 cat1 value).
        later_state = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500},
            {"yearMonth": "2026-12", "categoryId": "cat1", "carriedAmount": 999},
        ]
        mock_bt.scan.return_value = later_state
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_FUTURE_MONTH}/update",
                body={
                    "targets": [
                        {
                            "categoryId": "cat1",
                            "carriedAmount": 700,
                            "explanation": "Change a month before a month with its own value",
                        }
                    ],
                },
            ),
            None,
        )
        body = json.loads(result["body"])
        assert body["warnings"]["laterCarriedChanges"] == [{"categoryId": "cat1", "yearMonth": "2026-12"}]


class TestGetBudgetLaterChanges:
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_future_month_lists_each_later_own_carried_amount(self, mock_bt: MagicMock) -> None:
        mock_bt.scan.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500},
            {"yearMonth": _FUTURE_MONTH, "categoryId": "cat1", "carriedAmount": 600},
            {"yearMonth": "2027-01", "categoryId": "cat2", "carriedAmount": 300},
            {"yearMonth": "2026-12", "categoryId": "cat1", "carriedAmount": 999},
        ]

        result = handler(_make_event("GET", f"/api/budget/{_FUTURE_MONTH}/later-changes"), None)

        assert result["statusCode"] == 200
        assert json.loads(result["body"]) == [
            {"categoryId": "cat1", "yearMonth": "2026-12", "carriedAmount": 999},
            {"categoryId": "cat2", "yearMonth": "2027-01", "carriedAmount": 300},
        ]

    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_a_pinned_amount_does_not_count(self, mock_bt: MagicMock) -> None:
        mock_bt.scan.return_value = [
            {"yearMonth": "2026-12", "categoryId": "cat1", "pinnedAmount": 800},
            {"yearMonth": "2027-01", "categoryId": "cat1", "carriedAmount": 300, "pinnedAmount": 50},
        ]

        result = handler(_make_event("GET", f"/api/budget/{_FUTURE_MONTH}/later-changes"), None)

        assert json.loads(result["body"]) == [{"categoryId": "cat1", "yearMonth": "2027-01", "carriedAmount": 300}]

    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_a_past_month_lists_only_the_months_after_the_current_month(self, mock_bt: MagicMock) -> None:
        # Each dense month holds a carried amount, so the months up to the current month never count.
        mock_bt.scan.return_value = [
            {"yearMonth": "2026-04", "categoryId": "cat1", "carriedAmount": 400},
            {"yearMonth": "2026-05", "categoryId": "cat1", "carriedAmount": 500},
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500},
            {"yearMonth": "2026-08", "categoryId": "cat1", "carriedAmount": 700},
        ]

        result = handler(_make_event("GET", f"/api/budget/{_LOCKED_MONTH}/later-changes"), None)

        assert json.loads(result["body"]) == [{"categoryId": "cat1", "yearMonth": "2026-08", "carriedAmount": 700}]

    def test_returns_400_for_invalid_month(self) -> None:
        result = handler(_make_event("GET", "/api/budget/2026-6/later-changes"), None)
        assert result["statusCode"] == 400


_ADMIN_GROUP = "personal-finance-admin-test"


class TestEditabilityEnforcement:
    """The lock/grace state machine wired into every mutation endpoint."""

    # --- _post_budget_replace ---

    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_replace_locked_month_returns_409(self, mock_bt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_LOCKED_MONTH}/replace",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "Adjusting past month"}],
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        assert body["yearMonth"] == _LOCKED_MONTH
        assert body["state"] == "LOCKED"
        mock_bt.set_all_budget_targets.assert_not_called()

    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_replace_override_without_admin_returns_403(self, mock_bt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_LOCKED_MONTH}/replace",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "Adjusting past month"}],
                    "override": True,
                },
            ),
            None,
        )
        assert result["statusCode"] == 403
        mock_bt.set_all_budget_targets.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_replace_override_with_admin_succeeds_and_audit_flagged(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = []
        mock_bt.set_all_budget_targets.return_value = [
            {"yearMonth": _LOCKED_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_tt.list_transactions_for_month.return_value = []
        mock_audit.write_entry.return_value = {}

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_LOCKED_MONTH}/replace",
                body={
                    "targets": [
                        {
                            "categoryId": "cat1",
                            "carriedAmount": 500,
                            "explanation": "Backdated correction for an old month",
                        }
                    ],
                    "override": True,
                },
                groups=[_ADMIN_GROUP],
            ),
            None,
        )
        assert result["statusCode"] == 200
        mock_audit.write_entry.assert_called_once()
        kwargs = mock_audit.write_entry.call_args.kwargs
        assert kwargs["override"] is True

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_replace_editable_month_audit_override_is_false(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = []
        mock_bt.set_all_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_tt.list_transactions_for_month.return_value = []
        mock_audit.write_entry.return_value = {}

        handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/replace",
                body={
                    "targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "Setting initial budget"}],
                },
            ),
            None,
        )
        kwargs = mock_audit.write_entry.call_args.kwargs
        assert kwargs["override"] is False

    # --- _post_transaction ---

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_post_transaction_locked_month_returns_409(self, mock_tt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/transactions",
                body={
                    "yearMonth": _LOCKED_MONTH,
                    "transactionDate": f"{_LOCKED_MONTH}-15",
                    "description": "Coffee",
                    "amount": 5000000,
                    "categoryId": "cat1",
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        mock_tt.create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_post_transaction_override_with_admin_succeeds(self, mock_tt: MagicMock) -> None:
        mock_tt.create_transaction.return_value = {"yearMonth": _LOCKED_MONTH, "sortId": "2026-03-15#abc"}
        result = handler(
            _make_event(
                "POST",
                "/api/transactions",
                body={
                    "yearMonth": _LOCKED_MONTH,
                    "transactionDate": f"{_LOCKED_MONTH}-15",
                    "description": "Backdated coffee",
                    "amount": 5000000,
                    "categoryId": "cat1",
                    "override": True,
                },
                groups=[_ADMIN_GROUP],
            ),
            None,
        )
        assert result["statusCode"] == 201

    # --- _put_transaction (update) ---

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_update_transaction_locked_month_returns_409(self, mock_tt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/update",
                body={
                    "yearMonth": _LOCKED_MONTH,
                    "sortId": "2026-03-15#abc",
                    "description": "Updated",
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        mock_tt.update_transaction.assert_not_called()

    # --- _delete_transaction (batch) ---

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_delete_transactions_locked_month_returns_409_with_all_offending(self, mock_tt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/delete",
                body={
                    "items": [
                        {"yearMonth": _LOCKED_MONTH, "sortId": "2026-03-15#abc"},
                        {"yearMonth": _EDITABLE_MONTH, "sortId": "2026-06-15#def"},
                        {"yearMonth": _LOCKED_MONTH, "sortId": "2026-03-20#ghi"},
                    ],
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        # Both locked items should appear in the offending list, with their indices.
        offending = body["items"]
        assert len(offending) == 2
        assert {item["index"] for item in offending} == {0, 2}
        mock_tt.batch_delete_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_delete_transactions_override_with_admin_succeeds(self, mock_tt: MagicMock) -> None:
        mock_tt.batch_delete_transaction.return_value = 1
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/delete",
                body={
                    "items": [{"yearMonth": _LOCKED_MONTH, "sortId": "2026-03-15#abc"}],
                    "override": True,
                },
                groups=[_ADMIN_GROUP],
            ),
            None,
        )
        assert result["statusCode"] == 200

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_delete_transactions_override_without_admin_returns_403(self, mock_tt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/delete",
                body={
                    "items": [{"yearMonth": _LOCKED_MONTH, "sortId": "2026-03-15#abc"}],
                    "override": True,
                },
            ),
            None,
        )
        assert result["statusCode"] == 403
        mock_tt.batch_delete_transaction.assert_not_called()


class TestNotFound:
    def test_unknown_path_returns_404(self) -> None:
        result = handler(_make_event("GET", "/api/unknown"), None)
        assert result["statusCode"] == 404


class TestErrorHandling:
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_unhandled_error_returns_500(self, mock_ct: MagicMock) -> None:
        mock_ct.get_active_categories.side_effect = RuntimeError("boom")
        result = handler(_make_event("GET", "/api/categories"), None)
        assert result["statusCode"] == 500
        assert result["body"] == "Internal server error"


# --- Household profile (net worth) ---


class TestGetProfile:
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_returns_people(self, mock_pt: MagicMock) -> None:
        mock_pt.list_profiles.return_value = [{"personId": "p1", "name": "Jordan", "birthYearMonth": "1985-07"}]
        result = handler(_make_event("GET", "/api/profiles"), None)
        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body[0]["name"] == "Jordan"


class TestPostPerson:
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_creates_person(self, mock_pt: MagicMock) -> None:
        mock_pt.create_profile.return_value = {"personId": "p1", "name": "Jordan", "birthYearMonth": "1985-07"}
        result = handler(
            _make_event("POST", "/api/profiles", body={"name": "Jordan", "birthYearMonth": "1985-07"}),
            None,
        )
        assert result["statusCode"] == 201
        mock_pt.create_profile.assert_called_once_with("Jordan", "1985-07")

    def test_requires_name(self) -> None:
        result = handler(_make_event("POST", "/api/profiles", body={"birthYearMonth": "1985-07"}), None)
        assert result["statusCode"] == 400

    def test_requires_birth_year_month(self) -> None:
        result = handler(_make_event("POST", "/api/profiles", body={"name": "Jordan"}), None)
        assert result["statusCode"] == 400

    @pytest.mark.parametrize(
        "body",
        [
            {"name": "Jordan", "birthYearMonth": "bad"},
            {"name": "Jordan", "birthYearMonth": "1985-13"},
            {"name": "Jordan", "birthYearMonth": "2026-07"},
            {"name": 5, "birthYearMonth": "1985-07"},
            {"name": "   ", "birthYearMonth": "1985-07"},
            {"name": "x" * 101, "birthYearMonth": "1985-07"},
        ],
    )
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_bad_values_return_400(self, mock_pt: MagicMock, body: dict[str, object]) -> None:
        mock_pt.list_profiles.return_value = []
        result = handler(_make_event("POST", "/api/profiles", body=body), None)
        assert result["statusCode"] == 400
        mock_pt.create_profile.assert_not_called()

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_the_current_month_is_a_valid_birth_month(self, mock_pt: MagicMock) -> None:
        mock_pt.list_profiles.return_value = []
        mock_pt.create_profile.return_value = {"personId": "p1", "name": "Baby", "birthYearMonth": "2026-06"}
        result = handler(_make_event("POST", "/api/profiles", body={"name": "Baby", "birthYearMonth": "2026-06"}), None)
        assert result["statusCode"] == 201

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_a_name_that_exists_returns_400(self, mock_pt: MagicMock) -> None:
        mock_pt.list_profiles.return_value = [{"personId": "p1", "name": "Jordan", "birthYearMonth": "1985-07"}]
        result = handler(
            _make_event("POST", "/api/profiles", body={"name": " jordan ", "birthYearMonth": "1990-01"}), None
        )
        assert result["statusCode"] == 400
        assert "already has" in result["body"]
        mock_pt.create_profile.assert_not_called()


class TestPutPerson:
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_updates_person(self, mock_pt: MagicMock) -> None:
        mock_pt.update_profile.return_value = {"personId": "p1", "name": "New", "birthYearMonth": "1985-07"}
        result = handler(_make_event("PUT", "/api/profiles/p1", body={"name": "New"}), None)
        assert result["statusCode"] == 200
        mock_pt.update_profile.assert_called_once_with("p1", name="New", birth_year_month=None)

    def test_requires_a_field(self) -> None:
        result = handler(_make_event("PUT", "/api/profiles/p1", body={}), None)
        assert result["statusCode"] == 400

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_a_name_of_another_person_returns_400_but_the_own_name_passes(self, mock_pt: MagicMock) -> None:
        mock_pt.list_profiles.return_value = [
            {"personId": "p1", "name": "You", "birthYearMonth": "1985-07"},
            {"personId": "p2", "name": "Spouse", "birthYearMonth": "1986-02"},
        ]
        mock_pt.update_profile.return_value = {"personId": "p1", "name": "YOU", "birthYearMonth": "1985-07"}
        taken = handler(_make_event("PUT", "/api/profiles/p1", body={"name": "spouse"}), None)
        assert taken["statusCode"] == 400
        mock_pt.update_profile.assert_not_called()
        own = handler(_make_event("PUT", "/api/profiles/p1", body={"name": "YOU"}), None)
        assert own["statusCode"] == 200

    @pytest.mark.parametrize(
        "body", [{"name": None}, {"name": 5}, {"birthYearMonth": "2026-07"}, {"birthYearMonth": 1}]
    )
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_bad_values_return_400(self, mock_pt: MagicMock, body: dict[str, object]) -> None:
        mock_pt.list_profiles.return_value = []
        result = handler(_make_event("PUT", "/api/profiles/p1", body=body), None)
        assert result["statusCode"] == 400
        mock_pt.update_profile.assert_not_called()

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_missing_person_returns_404(self, mock_pt: MagicMock) -> None:
        mock_pt.update_profile.return_value = None
        result = handler(_make_event("PUT", "/api/profiles/nope", body={"name": "New"}), None)
        assert result["statusCode"] == 404


class TestDeletePerson:
    @patch("corderohq.personal_finance_handler._INCOME_SOURCE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_deletes_when_unreferenced(self, mock_pt: MagicMock, mock_at: MagicMock, mock_ist: MagicMock) -> None:
        mock_pt.get_profile.return_value = {"personId": "p1", "name": "Jordan"}
        mock_at.accounts_with_owner.return_value = []
        mock_ist.sources_with_owner.return_value = []
        result = handler(_make_event("POST", "/api/profiles/p1/delete"), None)
        assert result["statusCode"] == 200
        mock_pt.delete_profile.assert_called_once_with("p1")

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_missing_person_returns_404(self, mock_pt: MagicMock) -> None:
        mock_pt.get_profile.return_value = None
        result = handler(_make_event("POST", "/api/profiles/nope/delete"), None)
        assert result["statusCode"] == 404

    @patch("corderohq.personal_finance_handler._INCOME_SOURCE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_blocked_when_owner_of_accounts(self, mock_pt: MagicMock, mock_at: MagicMock, mock_ist: MagicMock) -> None:
        mock_pt.get_profile.return_value = {"personId": "p1", "name": "Jordan"}
        mock_at.accounts_with_owner.return_value = [{"accountId": "a1", "name": "His 401k"}]
        mock_ist.sources_with_owner.return_value = []
        result = handler(_make_event("POST", "/api/profiles/p1/delete"), None)
        assert result["statusCode"] == 409
        body = json.loads(result["body"])
        assert body["blockingAccounts"][0]["accountId"] == "a1"
        mock_pt.delete_profile.assert_not_called()

    @patch("corderohq.personal_finance_handler._INCOME_SOURCE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_blocked_when_owner_of_an_income_source(
        self, mock_pt: MagicMock, mock_at: MagicMock, mock_ist: MagicMock
    ) -> None:
        mock_pt.get_profile.return_value = {"personId": "p1", "name": "Jordan"}
        mock_at.accounts_with_owner.return_value = []
        mock_ist.sources_with_owner.return_value = [{"incomeSourceId": "s1", "label": "Employer A"}]
        result = handler(_make_event("POST", "/api/profiles/p1/delete"), None)
        assert result["statusCode"] == 409
        assert json.loads(result["body"])["blockingIncomeSources"][0]["incomeSourceId"] == "s1"
        mock_pt.delete_profile.assert_not_called()


# --- Accounts (net worth) ---


class TestGetAccounts:
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_returns_active_by_default(self, mock_at: MagicMock) -> None:
        mock_at.get_active_accounts.return_value = [{"accountId": "a1", "name": "Chase Checking"}]
        result = handler(_make_event("GET", "/api/accounts"), None)
        assert result["statusCode"] == 200
        mock_at.get_active_accounts.assert_called_once()
        mock_at.get_all_accounts.assert_not_called()

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_include_inactive_lists_all(self, mock_at: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = []
        result = handler(_make_event("GET", "/api/accounts", query={"include_inactive": "true"}), None)
        assert result["statusCode"] == 200
        mock_at.get_all_accounts.assert_called_once()


class TestPostAccount:
    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_creates_asset_account(self, mock_at: MagicMock, mock_pt: MagicMock) -> None:
        mock_pt.get_profile.return_value = {"personId": "p1", "name": "Jordan"}
        mock_at.create_account.return_value = {"accountId": "a1", "name": "Chase Checking"}
        result = handler(
            _make_event(
                "POST",
                "/api/accounts",
                body={
                    "name": "Chase Checking",
                    "accountType": "checking",
                    "assetClasses": ["cash"],
                    "owners": ["p1"],
                },
            ),
            None,
        )
        assert result["statusCode"] == 201
        mock_at.create_account.assert_called_once_with(
            CreateAccountArgs(
                name="Chase Checking",
                owners=["p1"],
                excluded_from_net_worth=False,
                notes=None,
                account=FixedClassAccount(AccountType.CHECKING),
            )
        )

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_creates_excluded_account(self, mock_at: MagicMock, mock_pt: MagicMock) -> None:
        mock_pt.get_profile.return_value = {"personId": "p1", "name": "Jordan"}
        mock_at.create_account.return_value = {"accountId": "a1", "name": "529"}
        result = handler(
            _make_event(
                "POST",
                "/api/accounts",
                body={
                    "name": "529",
                    "accountType": "529",
                    "assetClasses": ["us_equity_large_cap"],
                    "owners": ["p1"],
                    "excludedFromNetWorth": True,
                },
            ),
            None,
        )
        assert result["statusCode"] == 201
        assert mock_at.create_account.call_args.args[0].excluded_from_net_worth is True

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_creates_with_multiple_owners(self, mock_at: MagicMock, mock_pt: MagicMock) -> None:
        # Every personId resolves; a jointly-held account is just two owners.
        mock_pt.get_profile.return_value = {"personId": "x", "name": "Someone"}
        mock_at.create_account.return_value = {"accountId": "a1", "name": "Joint Checking"}
        result = handler(
            _make_event(
                "POST",
                "/api/accounts",
                body={
                    "name": "Joint Checking",
                    "accountType": "checking",
                    "assetClasses": ["cash"],
                    "owners": ["p1", "p2"],
                },
            ),
            None,
        )
        assert result["statusCode"] == 201
        assert mock_at.create_account.call_args.args[0].owners == ["p1", "p2"]

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    def test_unknown_owner_returns_400(self, mock_pt: MagicMock) -> None:
        mock_pt.get_profile.return_value = None
        result = handler(
            _make_event(
                "POST",
                "/api/accounts",
                body={
                    "name": "Ghost",
                    "accountType": "checking",
                    "assetClasses": ["cash"],
                    "owners": ["ghost"],
                },
            ),
            None,
        )
        assert result["statusCode"] == 400

    def test_missing_owners_returns_400(self) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/accounts",
                body={"name": "X", "accountType": "checking", "assetClasses": ["cash"]},
            ),
            None,
        )
        assert result["statusCode"] == 400

    def test_missing_name_returns_400(self) -> None:
        result = handler(
            _make_event("POST", "/api/accounts", body={"accountType": "checking", "owners": ["p1"]}),
            None,
        )
        assert result["statusCode"] == 400

    def test_missing_account_type_returns_400(self) -> None:
        result = handler(
            _make_event("POST", "/api/accounts", body={"name": "X", "owners": ["p1"]}),
            None,
        )
        assert result["statusCode"] == 400

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_invalid_asset_class_returns_400(self, mock_at: MagicMock, mock_pt: MagicMock) -> None:
        # A bad asset class fails when the handler converts the request, before any write.
        mock_pt.get_profile.return_value = {"personId": "p1", "name": "Jordan"}
        result = handler(
            _make_event(
                "POST",
                "/api/accounts",
                body={
                    "name": "X",
                    "accountType": "brokerage",
                    "assetClasses": ["stocks"],
                    "owners": ["p1"],
                },
            ),
            None,
        )
        assert result["statusCode"] == 400
        mock_at.create_account.assert_not_called()

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_non_bool_excluded_flag_returns_400(self, mock_at: MagicMock, mock_pt: MagicMock) -> None:
        mock_pt.get_profile.return_value = {"personId": "p1", "name": "Jordan"}
        body = {"name": "X", "accountType": "checking", "owners": ["p1"], "excludedFromNetWorth": "false"}
        result = handler(_make_event("POST", "/api/accounts", body=body), None)
        assert result["statusCode"] == 400
        mock_at.create_account.assert_not_called()


_STORED_CHECKING = {"accountId": "a1", "name": "A", "accountType": "checking", "assetClasses": ["cash"]}


class TestPutAccount:
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_a_removed_class_gets_the_current_month(self, mock_at: MagicMock) -> None:
        mock_at.get_account_by_id.return_value = {
            "accountId": "a2",
            "name": "B",
            "accountType": "brokerage",
            "assetClasses": ["cash", "bonds"],
        }
        mock_at.update_account.return_value = {"accountId": "a2"}
        result = handler(_make_event("PUT", "/api/accounts/a2", body={"assetClasses": ["cash"]}), None)
        assert result["statusCode"] == 200
        _, args = mock_at.update_account.call_args.args
        assert args.removed_asset_classes == SetTo({"bonds": _EDITABLE_MONTH})

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_updates_fields(self, mock_at: MagicMock) -> None:
        mock_at.get_account_by_id.return_value = _STORED_CHECKING
        mock_at.update_account.return_value = {"accountId": "a1", "name": "Renamed"}
        result = handler(
            _make_event("PUT", "/api/accounts/a1", body={"name": "Renamed", "sortOrder": 3}),
            None,
        )
        assert result["statusCode"] == 200
        account_id, args = mock_at.update_account.call_args.args
        assert account_id == "a1"
        assert args.name == SetTo("Renamed")
        assert args.sort_order == SetTo(3)
        assert args.owners == Keep()

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_account_type_and_liability_are_ignored(self, mock_at: MagicMock) -> None:
        # accountType and liability cannot change, so only `name` becomes a change.
        mock_at.get_account_by_id.return_value = _STORED_CHECKING
        mock_at.update_account.return_value = {"accountId": "a1", "name": "X"}
        result = handler(
            _make_event("PUT", "/api/accounts/a1", body={"name": "X", "accountType": "mortgage", "liability": True}),
            None,
        )
        assert result["statusCode"] == 200
        _, args = mock_at.update_account.call_args.args
        assert args.name == SetTo("X")

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_empty_body_returns_400(self, mock_at: MagicMock) -> None:
        mock_at.get_account_by_id.return_value = _STORED_CHECKING
        result = handler(_make_event("PUT", "/api/accounts/a1", body={}), None)
        assert result["statusCode"] == 400
        mock_at.update_account.assert_not_called()

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_bad_value_returns_400(self, mock_at: MagicMock) -> None:
        mock_at.get_account_by_id.return_value = _STORED_CHECKING
        result = handler(_make_event("PUT", "/api/accounts/a1", body={"assetClasses": ["bonds"]}), None)
        assert result["statusCode"] == 400
        mock_at.update_account.assert_not_called()

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_updates_owners(self, mock_at: MagicMock, mock_pt: MagicMock) -> None:
        mock_pt.get_profile.return_value = {"personId": "x", "name": "Someone"}
        mock_at.get_account_by_id.return_value = _STORED_CHECKING
        mock_at.update_account.return_value = {"accountId": "a1", "name": "A"}
        result = handler(_make_event("PUT", "/api/accounts/a1", body={"owners": ["p1", "p2"]}), None)
        assert result["statusCode"] == 200
        _, args = mock_at.update_account.call_args.args
        assert args.owners == SetTo(["p1", "p2"])

    @patch("corderohq.personal_finance_handler._PROFILE_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_unknown_owner_returns_400(self, mock_at: MagicMock, mock_pt: MagicMock) -> None:
        mock_pt.get_profile.return_value = None
        mock_at.get_account_by_id.return_value = _STORED_CHECKING
        result = handler(_make_event("PUT", "/api/accounts/a1", body={"owners": ["ghost"]}), None)
        assert result["statusCode"] == 400
        mock_at.update_account.assert_not_called()

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_missing_account_returns_404(self, mock_at: MagicMock) -> None:
        mock_at.get_account_by_id.return_value = None
        result = handler(_make_event("PUT", "/api/accounts/nope", body={"name": "X"}), None)
        assert result["statusCode"] == 404
        mock_at.update_account.assert_not_called()


class TestAccountLifecycle:
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_deactivate(self, mock_at: MagicMock) -> None:
        mock_at.deactivate.return_value = {"accountId": "a1", "active": False}
        result = handler(_make_event("POST", "/api/accounts/a1/deactivate"), None)
        assert result["statusCode"] == 200
        mock_at.deactivate.assert_called_once_with("a1", _EDITABLE_MONTH)

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_deactivate_missing_returns_404(self, mock_at: MagicMock) -> None:
        mock_at.deactivate.return_value = None
        result = handler(_make_event("POST", "/api/accounts/nope/deactivate"), None)
        assert result["statusCode"] == 404

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_reactivate(self, mock_at: MagicMock) -> None:
        mock_at.reactivate.return_value = {"accountId": "a1", "active": True}
        result = handler(_make_event("POST", "/api/accounts/a1/reactivate"), None)
        assert result["statusCode"] == 200
        mock_at.reactivate.assert_called_once_with("a1")

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_reorder(self, mock_at: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [{"accountId": "a1"}, {"accountId": "a2"}]
        result = handler(_make_event("POST", "/api/accounts/reorder", body={"order": ["a2", "a1"]}), None)
        assert result["statusCode"] == 200
        mock_at.reorder.assert_called_once_with(["a2", "a1"])

    @pytest.mark.parametrize("order", [["a1"], ["a1", "a2", "a3"], ["a1", "a2", "a2"], ["a1", "zz"], []])
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_reorder_must_list_each_account_once(self, mock_at: MagicMock, order: list[str]) -> None:
        mock_at.get_all_accounts.return_value = [{"accountId": "a1"}, {"accountId": "a2", "active": False}]
        result = handler(_make_event("POST", "/api/accounts/reorder", body={"order": order}), None)
        assert result["statusCode"] == 400
        mock_at.reorder.assert_not_called()

    def test_reorder_bad_body_returns_400(self) -> None:
        result = handler(_make_event("POST", "/api/accounts/reorder", body={"order": "nope"}), None)
        assert result["statusCode"] == 400


# --- Net worth snapshots ---


def _acct(account_id: str, asset_classes: list[str]) -> dict[str, object]:
    return {"accountId": account_id, "name": account_id, "active": True, "sortOrder": 0, "assetClasses": asset_classes}


# _FROZEN_NOW is 2026-06-15, so 2026-06 is the current month (recordable) and 2026-07 is the future (rejected).
class TestGetNetWorthMonth:
    @patch("corderohq.personal_finance_handler._NETWORTH_SNAPSHOT_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_returns_per_class_rows_with_prefill(self, mock_at: MagicMock, mock_st: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [_acct("a1", ["cash"])]
        mock_st.get_snapshot_for_month.return_value = []
        mock_st.scan.return_value = [{"yearMonth": "2026-05", "accountId": "a1", "byAssetClass": {"cash": 100}}]
        result = handler(_make_event("GET", "/api/net-worth/2026-06"), None)
        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body["yearMonth"] == "2026-06"
        cash = body["rows"][0]["classes"][0]
        assert cash["assetClass"] == "cash"
        assert cash["value"] is None
        assert cash["prefill"] == {"value": 100, "fromYearMonth": "2026-05"}

    def test_future_month_rejected(self) -> None:
        result = handler(_make_event("GET", "/api/net-worth/2026-07"), None)
        assert result["statusCode"] == 400

    def test_malformed_month_rejected(self) -> None:
        result = handler(_make_event("GET", "/api/net-worth/2026-6"), None)
        assert result["statusCode"] == 400


class TestPostNetWorthMonth:
    @patch("corderohq.personal_finance_handler._NETWORTH_SNAPSHOT_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_upserts_per_class_merge_rows(self, mock_at: MagicMock, mock_st: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [_acct("a1", ["us_equity_large_cap", "cash"]), _acct("a2", ["bonds"])]
        mock_st.get_snapshot_for_month.return_value = []
        mock_st.scan.return_value = []
        rows = [
            {
                "accountId": "a1",
                "classes": [
                    {"assetClass": "us_equity_large_cap", "value": 500},
                    {"assetClass": "cash", "value": None},  # clear
                ],
            },
            {"accountId": "a2", "classes": [{"assetClass": "bonds", "value": 400}]},
        ]
        result = handler(_make_event("POST", "/api/net-worth/2026-06", body={"rows": rows}), None)
        assert result["statusCode"] == 200
        mock_st.upsert_snapshot_record.assert_called_once_with(
            "2026-06",
            [
                {"accountId": "a1", "classes": {"us_equity_large_cap": 500, "cash": None}},
                {"accountId": "a2", "classes": {"bonds": 400}},
            ],
        )

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_unknown_account_rejected(self, mock_at: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [_acct("a1", ["cash"])]
        result = handler(
            _make_event(
                "POST",
                "/api/net-worth/2026-06",
                body={"rows": [{"accountId": "ghost", "classes": [{"assetClass": "cash", "value": 1}]}]},
            ),
            None,
        )
        assert result["statusCode"] == 400
        assert json.loads(result["body"])["unknownAccountIds"] == ["ghost"]

    @patch("corderohq.personal_finance_handler._NETWORTH_SNAPSHOT_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_note_passed_through(self, mock_at: MagicMock, mock_st: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [_acct("a1", ["cash"])]
        mock_st.get_snapshot_for_month.return_value = []
        mock_st.scan.return_value = []
        rows = [{"accountId": "a1", "note": "quarterly bonus", "classes": [{"assetClass": "cash", "value": 500}]}]
        result = handler(_make_event("POST", "/api/net-worth/2026-06", body={"rows": rows}), None)
        assert result["statusCode"] == 200
        mock_st.upsert_snapshot_record.assert_called_once_with(
            "2026-06", [{"accountId": "a1", "classes": {"cash": 500}, "note": "quarterly bonus"}]
        )

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_invalid_asset_class_rejected(self, mock_at: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [_acct("a1", ["cash"])]
        result = handler(
            _make_event(
                "POST",
                "/api/net-worth/2026-06",
                body={"rows": [{"accountId": "a1", "classes": [{"assetClass": "stonks", "value": 1}]}]},
            ),
            None,
        )
        assert result["statusCode"] == 400

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_negative_value_rejected(self, mock_at: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [_acct("a1", ["cash"])]
        result = handler(
            _make_event(
                "POST",
                "/api/net-worth/2026-06",
                body={"rows": [{"accountId": "a1", "classes": [{"assetClass": "cash", "value": -5}]}]},
            ),
            None,
        )
        assert result["statusCode"] == 400

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_non_integer_value_rejected(self, mock_at: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [_acct("a1", ["cash"])]
        result = handler(
            _make_event(
                "POST",
                "/api/net-worth/2026-06",
                body={"rows": [{"accountId": "a1", "classes": [{"assetClass": "cash", "value": 5.5}]}]},
            ),
            None,
        )
        assert result["statusCode"] == 400

    def test_missing_rows_rejected(self) -> None:
        result = handler(_make_event("POST", "/api/net-worth/2026-06", body={}), None)
        assert result["statusCode"] == 400

    def test_future_month_rejected(self) -> None:
        result = handler(_make_event("POST", "/api/net-worth/2026-07", body={"rows": []}), None)
        assert result["statusCode"] == 400

    @pytest.mark.parametrize("month", ["2025-13", "2025-00"])
    def test_a_month_that_does_not_exist_is_rejected(self, month: str) -> None:
        result = handler(_make_event("POST", f"/api/net-worth/{month}", body={"rows": []}), None)
        assert result["statusCode"] == 400

    @pytest.mark.parametrize(
        "rows",
        [
            # An accountId that is not a string.
            [{"accountId": ["a1"], "classes": []}],
            # The same account in two rows.
            [
                {"accountId": "a1", "classes": [{"assetClass": "cash", "value": 1}]},
                {"accountId": "a1", "classes": [{"assetClass": "cash", "value": 2}]},
            ],
            # The same class two times in one row.
            [{"accountId": "a1", "classes": [{"assetClass": "cash", "value": 1}, {"assetClass": "cash", "value": 2}]}],
            # A value above the limit.
            [{"accountId": "a1", "classes": [{"assetClass": "cash", "value": 10**18 + 1}]}],
            # A note that is too long after the outer spaces go.
            [{"accountId": "a1", "note": " " + "x" * 1001, "classes": []}],
        ],
    )
    @patch("corderohq.personal_finance_handler._NETWORTH_SNAPSHOT_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_bad_rows_are_rejected(self, mock_at: MagicMock, mock_st: MagicMock, rows: list[object]) -> None:
        mock_at.get_all_accounts.return_value = [_acct("a1", ["cash"])]
        mock_st.get_snapshot_for_month.return_value = []
        result = handler(_make_event("POST", "/api/net-worth/2026-06", body={"rows": rows}), None)
        assert result["statusCode"] == 400
        mock_st.upsert_snapshot_record.assert_not_called()

    @patch("corderohq.personal_finance_handler._NETWORTH_SNAPSHOT_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_a_class_needs_to_belong_to_the_account(self, mock_at: MagicMock, mock_st: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [
            {**_acct("a1", ["cash"]), "removedAssetClasses": {"bonds": "2026-03"}},
            _acct("a2", ["cash"]),
        ]
        mock_st.get_snapshot_for_month.return_value = [
            {"yearMonth": "2026-06", "accountId": "a2", "byAssetClass": {"intl_equity": 5}}
        ]
        mock_st.scan.return_value = []

        def post(account_id: str, asset_class: str) -> int:
            rows = [{"accountId": account_id, "classes": [{"assetClass": asset_class, "value": 7}]}]
            return handler(_make_event("POST", "/api/net-worth/2026-06", body={"rows": rows}), None)["statusCode"]

        # A class that the account holds now, held before, or has a value for this month is fine.
        assert post("a1", "cash") == 200
        assert post("a1", "bonds") == 200
        assert post("a2", "intl_equity") == 200
        # Any other class is refused, also "debt" on an asset account.
        assert post("a1", "us_equity_large_cap") == 400
        assert post("a1", "debt") == 400

    @patch("corderohq.personal_finance_handler._NETWORTH_SNAPSHOT_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_an_inactive_account_takes_no_value_after_its_last_month(
        self, mock_at: MagicMock, mock_st: MagicMock
    ) -> None:
        closed = {**_acct("a1", ["cash"]), "active": False, "deactivatedYearMonth": "2026-04"}
        mock_at.get_all_accounts.return_value = [closed]
        mock_st.get_snapshot_for_month.return_value = []
        mock_st.scan.return_value = []
        rows = [{"accountId": "a1", "classes": [{"assetClass": "cash", "value": 7}]}]
        after = handler(_make_event("POST", "/api/net-worth/2026-05", body={"rows": rows}), None)
        assert after["statusCode"] == 400
        within = handler(_make_event("POST", "/api/net-worth/2026-04", body={"rows": rows}), None)
        assert within["statusCode"] == 200
        # A clear is still fine after the last month.
        clear = [{"accountId": "a1", "classes": [{"assetClass": "cash", "value": None}]}]
        assert handler(_make_event("POST", "/api/net-worth/2026-05", body={"rows": clear}), None)["statusCode"] == 200
        # An old record after the last month stays editable.
        mock_st.get_snapshot_for_month.return_value = [
            {"yearMonth": "2026-05", "accountId": "a1", "byAssetClass": {"cash": 3}}
        ]
        stored = handler(_make_event("POST", "/api/net-worth/2026-05", body={"rows": rows}), None)
        assert stored["statusCode"] == 200


class TestGetNetWorthHistory:
    @patch("corderohq.personal_finance_handler._NETWORTH_SNAPSHOT_TABLE")
    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    def test_returns_history_shape(self, mock_at: MagicMock, mock_st: MagicMock) -> None:
        mock_at.get_all_accounts.return_value = [
            {"accountId": "a1", "name": "Checking", "active": True, "liability": False, "sortOrder": 0},
        ]
        mock_st.scan.return_value = [{"yearMonth": "2026-05", "accountId": "a1", "byAssetClass": {"cash": 1000}}]
        result = handler(_make_event("GET", "/api/net-worth/history"), None)
        assert result["statusCode"] == 200
        body = json.loads(result["body"])
        assert body["months"] == ["2026-05"]
        assert body["totals"]["2026-05"]["netWorth"] == 1000
        # /history must not be parsed as a {YYYY-MM} — the month handler never runs.
        mock_st.get_snapshot_for_month.assert_not_called()


class TestTransactionBudgetTreatments:
    """The budget treatment, the note, and the account on the transaction routes."""

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_create_skip_row_without_category(self, mock_tt: MagicMock) -> None:
        mock_tt.create_transaction.return_value = {"yearMonth": _EDITABLE_MONTH, "sortId": "s"}
        result = handler(
            _make_event(
                "POST",
                "/api/transactions",
                body={
                    "yearMonth": _EDITABLE_MONTH,
                    "transactionDate": "2026-06-15",
                    "description": "Payroll",
                    "amount": -5_000_000,
                    "budgetTreatment": "SKIP",
                    "categoryId": "cat1",
                    "note": " paycheck ",
                },
            ),
            None,
        )
        assert result["statusCode"] == 201
        new = mock_tt.create_transaction.call_args.args[0]
        assert new.classification == Classification(BudgetTreatment.SKIP, None)
        assert new.note == "paycheck"

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_create_budget_row_without_category_returns_400(self, mock_tt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/transactions",
                body={
                    "yearMonth": _EDITABLE_MONTH,
                    "transactionDate": "2026-06-15",
                    "description": "Coffee",
                    "amount": 5_000_000,
                },
            ),
            None,
        )
        assert result["statusCode"] == 400
        mock_tt.create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_create_with_unknown_budget_treatment_returns_400(self, mock_tt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/transactions",
                body={
                    "yearMonth": _EDITABLE_MONTH,
                    "transactionDate": "2026-06-15",
                    "description": "Coffee",
                    "amount": 5_000_000,
                    "categoryId": "cat1",
                    "budgetTreatment": "EXPENSED",
                },
            ),
            None,
        )
        assert result["statusCode"] == 400
        mock_tt.create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_create_with_unknown_account_returns_400(self, mock_tt: MagicMock, mock_at: MagicMock) -> None:
        mock_at.get_account_by_id.return_value = None
        result = handler(
            _make_event(
                "POST",
                "/api/transactions",
                body={
                    "yearMonth": _EDITABLE_MONTH,
                    "transactionDate": "2026-06-15",
                    "description": "Coffee",
                    "amount": 5_000_000,
                    "categoryId": "cat1",
                    "accountId": "nope",
                },
            ),
            None,
        )
        assert result["statusCode"] == 400
        mock_tt.create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_update_passes_budget_treatment_and_note(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = {"yearMonth": _EDITABLE_MONTH, "sortId": "s", "categoryId": "cat1"}
        mock_tt.update_transaction.return_value = {"yearMonth": _EDITABLE_MONTH, "sortId": "s"}
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/update",
                body={"yearMonth": _EDITABLE_MONTH, "sortId": "s", "budgetTreatment": "OFF_BUDGET", "note": "trip"},
            ),
            None,
        )
        assert result["statusCode"] == 200
        mock_tt.update_transaction.assert_called_once_with(
            _EDITABLE_MONTH,
            "s",
            UpdateTransactionArgs(
                description=Keep(),
                amount=Keep(),
                budget_treatment=SetTo(BudgetTreatment.OFF_BUDGET),
                category_id=SetTo("cat1"),
                account_id=Keep(),
                note=SetTo("trip"),
            ),
        )

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_update_rule_failure_returns_400(self, mock_tt: MagicMock) -> None:
        mock_tt.get_transaction.return_value = {"yearMonth": _EDITABLE_MONTH, "sortId": "s", "budgetTreatment": "SKIP"}
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/update",
                body={"yearMonth": _EDITABLE_MONTH, "sortId": "s", "budgetTreatment": "BUDGET_IMPACTING"},
            ),
            None,
        )
        assert result["statusCode"] == 400
        mock_tt.update_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._ACCOUNT_TABLE")
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_update_with_unknown_account_returns_400(self, mock_tt: MagicMock, mock_at: MagicMock) -> None:
        mock_tt.get_transaction.return_value = {"yearMonth": _EDITABLE_MONTH, "sortId": "s", "categoryId": "cat1"}
        mock_at.get_account_by_id.return_value = None
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/update",
                body={"yearMonth": _EDITABLE_MONTH, "sortId": "s", "accountId": "nope"},
            ),
            None,
        )
        assert result["statusCode"] == 400
        mock_tt.update_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_commit_stores_budget_treatments(self, mock_ct: MagicMock, mock_tt: MagicMock) -> None:
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]
        mock_tt.batch_create_transaction.return_value = []
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/commit",
                body={
                    "rows": [
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-10",
                            "description": "Payroll",
                            "amount": -5_000_000,
                            "categoryId": "",
                            "budgetTreatment": "SKIP",
                        },
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-11",
                            "description": "Hotel",
                            "amount": 9_000_000,
                            "budgetTreatment": "OFF_BUDGET",
                            "note": "work trip",
                        },
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-12",
                            "description": "Groceries",
                            "amount": 1_000_000,
                            "categoryId": "cat1",
                        },
                    ],
                },
            ),
            None,
        )
        assert result["statusCode"] == 200
        items = [new.to_item() for new in mock_tt.batch_create_transaction.call_args.args[0]]
        assert items[0] == {
            "yearMonth": _EDITABLE_MONTH,
            "transactionDate": f"{_EDITABLE_MONTH}-10",
            "description": "Payroll",
            "amount": -5_000_000,
            "budgetTreatment": "SKIP",
        }
        assert items[1]["budgetTreatment"] == "OFF_BUDGET"
        assert items[1]["note"] == "work trip"
        assert "categoryId" not in items[1]
        assert items[2]["budgetTreatment"] == "BUDGET_IMPACTING"
        assert items[2]["categoryId"] == "cat1"

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_commit_flags_missing_and_unknown_categories(self, mock_ct: MagicMock, mock_tt: MagicMock) -> None:
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Groceries", "active": True}]
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/commit",
                body={
                    "rows": [
                        {"transactionDate": f"{_EDITABLE_MONTH}-10", "description": "No category", "amount": 1},
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-11",
                            "description": "Unknown category",
                            "amount": 1,
                            "budgetTreatment": "OFF_BUDGET",
                            "categoryId": "unknown",
                        },
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-12",
                            "description": "No category is fine",
                            "amount": 1,
                            "budgetTreatment": "OFF_BUDGET",
                        },
                    ],
                },
            ),
            None,
        )
        assert result["statusCode"] == 409
        issues_by_index = {v["index"]: v["issues"] for v in json.loads(result["body"])["validations"]}
        assert issues_by_index == {0: ["missing_category"], 1: ["missing_category"], 2: []}
        mock_tt.batch_create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_commit_with_unknown_budget_treatment_returns_400(self, mock_ct: MagicMock, mock_tt: MagicMock) -> None:
        result = handler(
            _make_event(
                "POST",
                "/api/transactions/commit",
                body={
                    "rows": [
                        {
                            "transactionDate": f"{_EDITABLE_MONTH}-10",
                            "description": "x",
                            "amount": 1,
                            "categoryId": "cat1",
                            "budgetTreatment": "IGNORED",
                        }
                    ]
                },
            ),
            None,
        )
        assert result["statusCode"] == 400
        mock_tt.batch_create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_replace_does_not_require_categories_of_non_budget_rows(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = []
        mock_bt.set_all_budget_targets.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat1", "carriedAmount": 500}
        ]
        mock_tt.list_transactions_for_month.return_value = [
            {"yearMonth": _EDITABLE_MONTH, "amount": -5_000_000, "budgetTreatment": "SKIP"},
            {"yearMonth": _EDITABLE_MONTH, "categoryId": "cat2", "amount": 1_000, "budgetTreatment": "OFF_BUDGET"},
        ]
        mock_audit.write_entry.return_value = {}

        result = handler(
            _make_event(
                "POST",
                f"/api/budget/{_EDITABLE_MONTH}/replace",
                body={"targets": [{"categoryId": "cat1", "carriedAmount": 500, "explanation": "x"}]},
            ),
            None,
        )
        assert result["statusCode"] == 200


class TestUploadAndCommitWithAccount:
    """The upload needs an account with a cash flow role. Fingerprints mark rows that exist already."""

    _CSV = "Date,Description,Amount\n2026-06-10,Coffee,5.00\n2026-06-10,Coffee,5.00\n"

    def _upload(self, account: dict | None, existing: list[dict], csv_data: object = _CSV, **extra: object) -> dict:
        with (
            patch("corderohq.personal_finance_handler._ACCOUNT_TABLE") as mock_at,
            patch("corderohq.personal_finance_handler._CATEGORY_TABLE") as mock_ct,
            patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE") as mock_tt,
            patch("corderohq.personal_finance_handler.map_columns") as mock_map,
            patch("corderohq.personal_finance_handler.categorize_transactions") as mock_categorize,
        ):
            mock_at.get_account_by_id.return_value = account
            mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Food", "active": True}]
            mock_tt.list_transactions_for_month.return_value = existing
            mock_map.return_value = {"date": "Date", "description": "Description", "amount": "Amount"}
            mock_categorize.return_value = [
                {"index": 0, "kind": "expense", "categoryId": "cat1", "categoryName": "Food"},
                {"index": 1, "kind": "expense", "categoryId": "cat1", "categoryName": "Food"},
            ]
            body = {"csvData": csv_data, "accountId": "acct1", **extra}
            return handler(_make_event("POST", "/api/transactions/upload", body=body), None)

    def test_upload_needs_an_account_id(self) -> None:
        result = handler(_make_event("POST", "/api/transactions/upload", body={"csvData": self._CSV}), None)
        assert result["statusCode"] == 400

    def test_upload_needs_a_cash_flow_role(self) -> None:
        result = self._upload({"accountId": "acct1", "accountType": "mortgage"}, [])
        assert result["statusCode"] == 400

    def test_upload_returns_fingerprints_and_marks_duplicates(self) -> None:
        first = json.loads(self._upload({"accountId": "acct1", "accountType": "checking"}, [])["body"])
        rows = first["transactions"]
        assert first["accountId"] == "acct1"
        assert [r["duplicate"] for r in rows] == [False, False]
        assert rows[0]["fingerprint"] != rows[1]["fingerprint"]
        assert {r["budgetTreatment"] for r in rows} == {"BUDGET_IMPACTING"}
        assert first["validations"][0]["review"] == []

        saved = [{"fingerprint": rows[0]["fingerprint"]}]
        second = json.loads(self._upload({"accountId": "acct1", "accountType": "checking"}, saved)["body"])
        assert [r["duplicate"] for r in second["transactions"]] == [True, False]

    def test_upload_converts_dates_and_keeps_the_file_date_in_the_fingerprint(self) -> None:
        csv_data = "Date,Description,Amount\n06/10/2026,Coffee,5.00\nnot a date,Tea,3.00\n2026-06-11,Cake,4.00\n"
        result = self._upload({"accountId": "acct1", "accountType": "checking"}, [], csv_data)
        assert result["statusCode"] == 200
        rows = json.loads(result["body"])["transactions"]
        assert [(r["transactionDate"], r["description"]) for r in rows] == [
            ("2026-06-10", "Coffee"),
            ("2026-06-11", "Cake"),
        ]
        file_rows = [
            {"transactionDate": "06/10/2026", "description": "Coffee", "amount": rows[0]["amount"]},
            {"transactionDate": "2026-06-11", "description": "Cake", "amount": rows[1]["amount"]},
        ]
        assert [r["fingerprint"] for r in rows] == assign_fingerprints(file_rows, "acct1")

    @pytest.mark.parametrize(
        "csv_data",
        ["Date,Description,Amount\n", "Date,Description,Amount\nnot a date,Coffee,5.00\n2026-06-10,Tea,abc\n"],
    )
    def test_upload_of_a_file_with_no_rows_returns_the_no_rows_message(self, csv_data: str) -> None:
        result = self._upload({"accountId": "acct1", "accountType": "checking"}, [], csv_data)
        assert result["statusCode"] == 400
        assert result["body"] == NO_ROWS_MESSAGE

    @pytest.mark.parametrize(
        ("csv_data", "extra"),
        [(5, {}), ("", {}), (_CSV, {"flipSigns": "yes"})],
    )
    def test_upload_with_bad_values_returns_400(self, csv_data: object, extra: dict[str, object]) -> None:
        result = self._upload({"accountId": "acct1", "accountType": "checking"}, [], csv_data, **extra)
        assert result["statusCode"] == 400

    @pytest.mark.parametrize("transaction_date", ["10/30/2026", f"{_EDITABLE_MONTH}-32", ""])
    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_commit_with_a_bad_date_returns_400(self, mock_tt: MagicMock, transaction_date: str) -> None:
        row = {"transactionDate": transaction_date, "description": "a", "amount": 1, "categoryId": "cat1"}
        result = handler(_make_event("POST", "/api/transactions/commit", body={"rows": [row]}), None)
        assert result["statusCode"] == 400
        mock_tt.batch_create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    def test_commit_with_a_repeated_fingerprint_returns_400(self, mock_tt: MagicMock) -> None:
        row = {"transactionDate": f"{_EDITABLE_MONTH}-10", "description": "a", "amount": 1, "fingerprint": "f1"}
        result = handler(_make_event("POST", "/api/transactions/commit", body={"rows": [row, dict(row)]}), None)
        assert result["statusCode"] == 400
        assert "fingerprint" in result["body"]
        mock_tt.batch_create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_commit_flags_a_deactivated_category(self, mock_ct: MagicMock, mock_tt: MagicMock) -> None:
        # Only the active categories count. "old" is a deactivated category, so it is not in the list.
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Food", "active": True}]
        mock_ct.get_all_categories.return_value = [
            {"categoryId": "cat1", "name": "Food", "active": True},
            {"categoryId": "old", "name": "Old", "active": False},
        ]
        row = {"transactionDate": f"{_EDITABLE_MONTH}-10", "description": "a", "amount": 1, "categoryId": "old"}
        result = handler(_make_event("POST", "/api/transactions/commit", body={"rows": [row]}), None)
        assert result["statusCode"] == 409
        assert json.loads(result["body"])["validations"] == [{"index": 0, "issues": ["missing_category"]}]
        mock_tt.batch_create_transaction.assert_not_called()

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    def test_commit_drops_rows_that_exist_already(self, mock_ct: MagicMock, mock_tt: MagicMock) -> None:
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Food", "active": True}]
        mock_tt.list_transactions_for_month.return_value = [{"fingerprint": "f-old"}]
        mock_tt.batch_create_transaction.return_value = [{"yearMonth": _EDITABLE_MONTH}]
        rows = [
            {"transactionDate": f"{_EDITABLE_MONTH}-10", "description": "a", "amount": 1, "categoryId": "cat1"},
            {"transactionDate": f"{_EDITABLE_MONTH}-11", "description": "b", "amount": 2, "categoryId": "cat1"},
        ]
        rows[0]["fingerprint"] = "f-old"
        rows[1]["fingerprint"] = "f-new"
        result = handler(_make_event("POST", "/api/transactions/commit", body={"rows": rows}), None)
        assert result["statusCode"] == 200
        assert json.loads(result["body"])["skippedDuplicates"] == [0]
        written = mock_tt.batch_create_transaction.call_args.args[0]
        assert [w.fingerprint for w in written] == ["f-new"]


class TestPinnedBudgetAmounts:
    """A pinned amount changes one month only. It never carries forward."""

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_update_sets_a_pinned_amount(self, mock_bt: MagicMock, mock_audit: MagicMock, mock_ct: MagicMock) -> None:
        mock_bt.scan.return_value = [{"yearMonth": "2026-06", "categoryId": "cat1", "carriedAmount": 500}]
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Gifts", "active": True}]
        body = {"targets": [{"categoryId": "cat1", "pinnedAmount": 800, "explanation": "December gifts"}]}

        result = handler(_make_event("POST", "/api/budget/2026-09/update", body=body), None)

        assert result["statusCode"] == 200
        mock_bt.set_single_budget_target.assert_called_once_with(
            "2026-09", "cat1", BudgetTargetAmounts(pinned_amount=800)
        )
        audit = mock_audit.write_entry.call_args.kwargs
        assert audit["action"] == "PIN"
        assert audit["changes"] == {"pinnedAmount": {"before": None, "after": 800}}

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_update_removes_only_the_pinned_amount(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_ct: MagicMock
    ) -> None:
        mock_bt.scan.return_value = [
            {"yearMonth": "2026-09", "categoryId": "cat1", "carriedAmount": 600, "pinnedAmount": 800},
        ]
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Gifts", "active": True}]
        body = {"targets": [{"categoryId": "cat1", "pinnedAmount": None, "explanation": "undo"}]}

        handler(_make_event("POST", "/api/budget/2026-09/update", body=body), None)

        mock_bt.set_single_budget_target.assert_called_once_with(
            "2026-09", "cat1", BudgetTargetAmounts(carried_amount=600)
        )
        assert mock_audit.write_entry.call_args.kwargs["action"] == "UNPIN"

    @patch("corderohq.personal_finance_handler._CATEGORY_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_a_later_pinned_amount_is_not_a_later_carried_change(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_ct: MagicMock
    ) -> None:
        mock_bt.scan.return_value = [
            {"yearMonth": "2026-06", "categoryId": "cat1", "carriedAmount": 500},
            {"yearMonth": "2026-12", "categoryId": "cat1", "pinnedAmount": 900},
        ]
        mock_ct.get_active_categories.return_value = [{"categoryId": "cat1", "name": "Gifts", "active": True}]
        body = {"targets": [{"categoryId": "cat1", "carriedAmount": 700, "explanation": "raise"}]}

        result = handler(_make_event("POST", "/api/budget/2026-09/update", body=body), None)

        assert json.loads(result["body"])["warnings"]["laterCarriedChanges"] == []

    @patch("corderohq.personal_finance_handler._TRANSACTIONS_TABLE")
    @patch("corderohq.personal_finance_handler._AUDIT_LOG_TABLE")
    @patch("corderohq.personal_finance_handler._BUDGET_TABLE")
    def test_replace_sets_and_keeps_pinned_amounts(
        self, mock_bt: MagicMock, mock_audit: MagicMock, mock_tt: MagicMock
    ) -> None:
        mock_bt.get_budget_targets.return_value = [
            {"categoryId": "cat1", "carriedAmount": 500},
            {"categoryId": "cat2", "carriedAmount": 100, "pinnedAmount": 150},
        ]
        mock_bt.set_all_budget_targets.side_effect = lambda ym, targets: [
            {"yearMonth": ym, "categoryId": cat_id, **amounts.to_item()} for cat_id, amounts in targets.items()
        ]
        mock_tt.list_transactions_for_month.return_value = []
        body = {
            "targets": [
                {"categoryId": "cat1", "carriedAmount": 500, "pinnedAmount": 900, "explanation": "October only"},
                {"categoryId": "cat2", "carriedAmount": 100, "explanation": "October only"},
            ],
        }

        result = handler(_make_event("POST", f"/api/budget/{_EDITABLE_MONTH}/replace", body=body), None)

        assert result["statusCode"] == 200
        written = mock_bt.set_all_budget_targets.call_args.args[1]
        assert written["cat1"].pinned_amount == 900
        assert written["cat2"].pinned_amount == 150  # no key in the body: the stored one stays
        audit = mock_audit.write_entry.call_args.kwargs
        assert audit["action"] == "PIN"
        assert audit["changes"] == {"pinnedAmount": {"before": None, "after": 900}}


_NOTE_ITEM = {
    "noteId": "HOUSEHOLD",
    "version": 3,
    "body": "# Plan",
    "updatedAt": "2026-06-14T12:00:00+00:00",
    "updatedBy": {"sub": "sub-1", "name": "Chris"},
}


class TestNote:
    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_get_before_the_first_save_returns_an_empty_note(self, mock_nt: MagicMock) -> None:
        mock_nt.get_latest.return_value = None

        result = handler(_make_event("GET", "/api/notes"), None)

        assert result["statusCode"] == 200
        assert json.loads(result["body"]) == {"body": "", "version": 0, "updatedAt": None, "updatedBy": None}

    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_get_returns_the_newest_version(self, mock_nt: MagicMock) -> None:
        mock_nt.get_latest.return_value = _NOTE_ITEM

        result = handler(_make_event("GET", "/api/notes"), None)

        assert json.loads(result["body"]) == {
            "body": "# Plan",
            "version": 3,
            "updatedAt": "2026-06-14T12:00:00+00:00",
            "updatedBy": {"sub": "sub-1", "name": "Chris"},
        }

    @patch("corderohq.personal_finance_handler.get_user_display_name", return_value="Chris")
    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_put_writes_the_next_version(self, mock_nt: MagicMock, mock_name: MagicMock) -> None:
        mock_nt.get_latest.return_value = _NOTE_ITEM
        mock_nt.put_version.return_value = {**_NOTE_ITEM, "version": 4, "body": "# New plan"}
        event = _make_event("PUT", "/api/notes", body={"body": "# New plan", "baseVersion": 3})
        event["requestContext"]["authorizer"]["jwt"]["claims"].update({"sub": "sub-1", "username": "user-1"})

        result = handler(event, None)

        assert result["statusCode"] == 200
        assert json.loads(result["body"])["version"] == 4
        mock_nt.put_version.assert_called_once_with(4, "# New plan", {"sub": "sub-1", "name": "Chris"})
        mock_name.assert_called_once_with("us-east-1_test", "user-1", "test@example.com")

    @patch("corderohq.personal_finance_handler.get_user_display_name", return_value="Chris")
    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_first_save_writes_version_one(self, mock_nt: MagicMock, _mock_name: MagicMock) -> None:
        mock_nt.get_latest.return_value = None
        mock_nt.put_version.return_value = {**_NOTE_ITEM, "version": 1}

        result = handler(_make_event("PUT", "/api/notes", body={"body": "Hello", "baseVersion": 0}), None)

        assert result["statusCode"] == 200
        assert mock_nt.put_version.call_args.args[:2] == (1, "Hello")

    @patch("corderohq.personal_finance_handler.get_user_display_name", return_value="Chris")
    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_an_empty_note_is_a_correct_save(self, mock_nt: MagicMock, _mock_name: MagicMock) -> None:
        mock_nt.get_latest.return_value = _NOTE_ITEM
        mock_nt.put_version.return_value = {**_NOTE_ITEM, "version": 4, "body": ""}

        result = handler(_make_event("PUT", "/api/notes", body={"body": "", "baseVersion": 3}), None)

        assert result["statusCode"] == 200

    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_put_from_an_old_version_returns_409_with_the_newest_note(self, mock_nt: MagicMock) -> None:
        mock_nt.get_latest.return_value = _NOTE_ITEM

        result = handler(_make_event("PUT", "/api/notes", body={"body": "Mine", "baseVersion": 2}), None)

        assert result["statusCode"] == 409
        assert json.loads(result["body"])["note"]["version"] == 3
        mock_nt.put_version.assert_not_called()

    @patch("corderohq.personal_finance_handler.get_user_display_name", return_value="Chris")
    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_put_that_loses_the_race_returns_409(self, mock_nt: MagicMock, _mock_name: MagicMock) -> None:
        from corderohq.aws.dynamodb import NoteVersionConflictError

        newer = {**_NOTE_ITEM, "version": 4, "body": "Theirs"}
        mock_nt.get_latest.side_effect = [_NOTE_ITEM, newer]
        mock_nt.put_version.side_effect = NoteVersionConflictError

        result = handler(_make_event("PUT", "/api/notes", body={"body": "Mine", "baseVersion": 3}), None)

        assert result["statusCode"] == 409
        assert json.loads(result["body"])["note"] == {
            "body": "Theirs",
            "version": 4,
            "updatedAt": "2026-06-14T12:00:00+00:00",
            "updatedBy": {"sub": "sub-1", "name": "Chris"},
        }

    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_put_with_no_change_returns_400(self, mock_nt: MagicMock) -> None:
        mock_nt.get_latest.return_value = _NOTE_ITEM

        result = handler(_make_event("PUT", "/api/notes", body={"body": "# Plan", "baseVersion": 3}), None)

        assert result["statusCode"] == 400
        mock_nt.put_version.assert_not_called()

    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_put_over_the_limit_returns_400(self, mock_nt: MagicMock) -> None:
        result = handler(_make_event("PUT", "/api/notes", body={"body": "a" * 50_001, "baseVersion": 3}), None)

        assert result["statusCode"] == 400
        mock_nt.get_latest.assert_not_called()

    @patch("corderohq.personal_finance_handler.get_user_display_name", return_value="Chris")
    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_the_limit_counts_code_points(self, mock_nt: MagicMock, _mock_name: MagicMock) -> None:
        # Each emoji is one code point, so 50,000 of them is at the limit. JavaScript `.length` counts each as 2.
        mock_nt.get_latest.return_value = _NOTE_ITEM
        mock_nt.put_version.return_value = {**_NOTE_ITEM, "version": 4}

        result = handler(_make_event("PUT", "/api/notes", body={"body": "😀" * 50_000, "baseVersion": 3}), None)

        assert result["statusCode"] == 200

    @pytest.mark.parametrize(
        "body",
        [
            {"baseVersion": 3},
            {"body": 5, "baseVersion": 3},
            {"body": "x"},
            {"body": "x", "baseVersion": "3"},
            {"body": "x", "baseVersion": True},
            {"body": "x", "baseVersion": -1},
        ],
    )
    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_put_with_a_bad_body_returns_400(self, mock_nt: MagicMock, body: dict[str, object]) -> None:
        result = handler(_make_event("PUT", "/api/notes", body=body), None)

        assert result["statusCode"] == 400
        mock_nt.put_version.assert_not_called()

    @patch("corderohq.personal_finance_handler._NOTE_TABLE")
    def test_put_with_no_body_returns_400(self, mock_nt: MagicMock) -> None:
        result = handler(_make_event("PUT", "/api/notes"), None)

        assert result["statusCode"] == 400

import base64
import csv
import io
import json
import logging
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any, assert_never
from zoneinfo import ZoneInfo

from corderohq.access import has_app_access
from corderohq.accounts import (
    CashFlowRole,
    parse_create_account_args,
    parse_update_account_args,
    resolve_removed_asset_classes,
    validate_asset_class,
)
from corderohq.auth_routes import AuthSettings, handle_auth, is_auth_path
from corderohq.aws.cognito import get_user_display_name
from corderohq.aws.dynamodb import (
    NOTE_MAX_LENGTH,
    AccountTable,
    AuditAction,
    BudgetAuditLogTable,
    BudgetDensifyAdapter,
    BudgetTable,
    BudgetTargetAmounts,
    CategoryGroupTable,
    CategoryTable,
    IncomeSourceTable,
    NetWorthSnapshotTable,
    NoteTable,
    NoteVersionConflictError,
    PlannedIncomeTable,
    ProfileTable,
    RecurringIncomeDensifyAdapter,
    RecurringIncomeValues,
    TransactionsTable,
    compute_income_plan,
    compute_summary,
    get_budget_treatment,
    get_cash_flow_role,
    new_recurring_income_id,
)
from corderohq.budget.auth import is_personal_finance_admin
from corderohq.budget.csv_import import (
    assign_fingerprints,
    bank_category_hint,
    categorize_transactions,
    detect_column_types,
    map_columns,
    parse_amount,
    parse_date,
    spending_account_needs_flip,
    suggest_budget_treatments,
)
from corderohq.budget.densify import (
    carry_map,
    densify,
    next_year_month,
    prev_year_month,
    resolve_future_targets,
    value_at_or_before,
    walk_back_for,
)
from corderohq.budget.editability import EditabilityState, editability
from corderohq.budget.income import (
    ClearPin,
    ClearRecurringIncome,
    CreateOneTimeIncomeArgs,
    DeleteOneTimeIncomeArgs,
    OneTimeIncome,
    RecurringIncome,
    RecurringIncomeChange,
    RecurringIncomeEntry,
    SetPin,
    SetRecurringIncome,
    UpdateOneTimeIncomeArgs,
    parse_create_income_source_args,
    parse_one_time_income,
    parse_one_time_income_args,
    parse_recurring_income_entries,
    parse_update_income_source_args,
)
from corderohq.budget.targets import parse_replace_targets, parse_update_targets
from corderohq.budget.transaction_args import (
    CreateTransactionArgs,
    parse_create_transaction_args,
    parse_update_transaction_args,
)
from corderohq.budget.treatment import BudgetTreatment, Classification, parse_classification
from corderohq.common import Keep, Remove, SetTo, parse_explanation, parse_name, resolve_change
from corderohq.networth.models import validate_birth_year_month
from corderohq.networth.snapshots import build_history, build_month_view, compute_prefill
from corderohq.util import YEAR_MONTH_PATTERN, get_env_var

LOGGER = logging.getLogger(__name__)

# The Lambda runtime shows only WARNING and higher by default. INFO on the package logger shows the INFO lines of
# every corderohq module, such as the model selection and the CSV import steps.
logging.getLogger("corderohq").setLevel(logging.INFO)

_CATEGORY_GROUP_TABLE = CategoryGroupTable(get_env_var("CATEGORY_GROUP_TABLE_NAME"))
_CATEGORY_TABLE = CategoryTable(get_env_var("CATEGORY_TABLE_NAME"))
_BUDGET_TABLE = BudgetTable(get_env_var("BUDGET_TABLE_NAME"))
_TRANSACTIONS_TABLE = TransactionsTable(get_env_var("TRANSACTIONS_TABLE_NAME"))
_INCOME_SOURCE_TABLE = IncomeSourceTable(get_env_var("INCOME_SOURCE_TABLE_NAME"))
_PLANNED_INCOME_TABLE = PlannedIncomeTable(get_env_var("PLANNED_INCOME_TABLE_NAME"))
_AUDIT_LOG_TABLE = BudgetAuditLogTable(get_env_var("BUDGET_AUDIT_LOG_TABLE_NAME"))
_PROFILE_TABLE = ProfileTable(get_env_var("PROFILE_TABLE_NAME"))
_ACCOUNT_TABLE = AccountTable(get_env_var("ACCOUNT_TABLE_NAME"))
_NETWORTH_SNAPSHOT_TABLE = NetWorthSnapshotTable(get_env_var("NETWORTH_SNAPSHOT_TABLE_NAME"))
_NOTE_TABLE = NoteTable(get_env_var("NOTE_TABLE_NAME"))
_USER_POOL_ID = get_env_var("USER_POOL_ID")
_STAGE = get_env_var("STAGE")
_APP_NAME = get_env_var("APP_NAME")
_AUTH_SETTINGS = AuthSettings(
    client_id=get_env_var("COGNITO_CLIENT_ID"),
    hosted_origin=get_env_var("COGNITO_HOSTED_ORIGIN"),
    app_name=_APP_NAME,
    stage=_STAGE,
)
# The text of the 400 for a CSV file with no row that the upload can read. The Import page then shows its empty state.
NO_ROWS_MESSAGE = "The file has no transactions"

_SECURITY_HEADERS = {
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
}


def _now_utc() -> datetime:
    """Return the real UTC time. This sits in its own function so a test can replace it."""

    return datetime.now(tz=UTC)


_BUDGET_TZ = ZoneInfo("America/New_York")


def _year_month_of(now: datetime) -> str:
    """Return the year-month of `now` in ET, because the budget month changes at midnight ET."""

    et = now.astimezone(_BUDGET_TZ)
    return f"{et.year:04d}-{et.month:02d}"


def _resolve_now(event: dict[str, Any]) -> datetime:
    """Return the "now" of this request.

    Outside prod, the `X-Simulated-Date` header can set a future date, as an ISO-8601 date or datetime. A date gets the
    time noon UTC. A past or invalid value is ignored, because a past date would write wrong rows.
    """

    if _STAGE != "prod":
        headers = event.get("headers") or {}
        raw = headers.get("x-simulated-date") or headers.get("X-Simulated-Date")
        if raw:
            parsed: datetime | None = None
            # Try a date on its own first. In Python 3.11 and later,
            # `datetime.fromisoformat` accepts a bare date such as "2026-08-01", and it
            # returns midnight. But midnight UTC falls on the day before in any zone west
            # of UTC, and ET is UTC-4 or UTC-5. _year_month_of would then give the wrong
            # month. Noon UTC falls inside the chosen day in every zone from UTC-11 to
            # UTC+11, so a date on its own goes to noon.
            try:
                parsed = datetime.strptime(raw, "%Y-%m-%d").replace(hour=12, tzinfo=UTC)
            except ValueError:
                try:
                    parsed = datetime.fromisoformat(raw)
                except ValueError:
                    LOGGER.error("Ignoring invalid X-Simulated-Date header: %s", raw)
            if parsed is not None:
                if parsed.tzinfo is None:
                    parsed = parsed.replace(tzinfo=UTC)
                real_now = _now_utc()
                if parsed < real_now:
                    LOGGER.error(
                        "Ignoring X-Simulated-Date in the past: %s (real now: %s)",
                        parsed.isoformat(),
                        real_now.isoformat(),
                    )
                    return real_now
                LOGGER.info("X-Simulated-Date applied: %s", parsed.isoformat())
                return parsed
    return _now_utc()


def _ensure_hydrated(now: datetime) -> None:
    """Make each month dense, up to and including the year-month of `now`.

    Call this before any work that needs the dense rows of past and current months.
    """

    current_ym = _year_month_of(now)
    densify(
        BudgetDensifyAdapter(_BUDGET_TABLE),
        [c["categoryId"] for c in _CATEGORY_TABLE.get_active_categories()],
        current_ym,
        cold_start_value=0,
    )
    recurring_incomes = RecurringIncomeDensifyAdapter(_PLANNED_INCOME_TABLE)
    densify(recurring_incomes, recurring_incomes.recurring_income_ids(), current_ym, cold_start_value=None)


def handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Route API Gateway HTTP API requests."""

    try:
        # Work out the effective "now" one time here, and pass it to every handler that
        # needs it. In dev it obeys the X-Simulated-Date header. In prod it always uses the
        # real time.
        now = _resolve_now(event)

        method = event["requestContext"]["http"]["method"]
        path = event["rawPath"]

        user = _extract_user(event)
        LOGGER.info("Request from %s: %s %s", user["email"] or user["sub"] or "unknown", method, path)

        # The sign-in routes have no token yet. They check the access themselves before they set the cookie.
        if is_auth_path(path):
            return handle_auth(event, _AUTH_SETTINGS)

        # The access check comes before the route, so that a new route cannot skip it.
        if not has_app_access(event, _APP_NAME, _STAGE):
            return _response(403, "No access to this app")

        # Category groups
        if path == "/api/category-groups" and method == "GET":
            return _get_category_groups()
        elif path == "/api/category-groups" and method == "POST":
            return _post_category_group(event)
        elif path == "/api/category-groups/reorder" and method == "POST":
            return _post_category_groups_reorder(event)
        elif path.startswith("/api/category-groups/") and method == "PUT":
            group_id = path.split("/")[-1]
            return _put_category_group(event, group_id)
        elif path.startswith("/api/category-groups/") and method == "DELETE":
            group_id = path.split("/")[-1]
            return _delete_category_group(group_id)

        # Categories
        elif path == "/api/categories" and method == "GET":
            return _get_categories(event)
        elif path == "/api/categories" and method == "POST":
            return _post_category(event, now)
        elif path == "/api/categories/reorder" and method == "POST":
            return _post_categories_reorder(event)
        elif path.startswith("/api/categories/") and method == "GET":
            category_id = path.split("/")[-1]
            return _get_category(event, category_id, now)
        elif path.startswith("/api/categories/") and method == "PUT":
            category_id = path.split("/")[-1]
            return _put_category(event, category_id)
        elif path.startswith("/api/categories/") and path.endswith("/reactivate") and method == "POST":
            category_id = path.split("/")[-2]
            return _reactivate_category(category_id)
        elif path.startswith("/api/categories/") and path.endswith("/deactivate") and method == "POST":
            category_id = path.split("/")[-2]
            return _deactivate_category(event, category_id, user, now)
        elif path.startswith("/api/categories/") and method == "DELETE":
            category_id = path.split("/")[-1]
            return _hard_delete_category(event, category_id, user)

        # Budget. The /later-changes path comes before the /{YYYY-MM} pattern, so that the app does not read
        # "later-changes" as a year-month.
        elif path.startswith("/api/budget/") and path.endswith("/later-changes") and method == "GET":
            year_month = path.split("/")[-2]
            return _get_budget_later_changes(year_month, now)
        elif path.startswith("/api/budget/") and method == "GET":
            year_month = path.split("/")[-1]
            return _get_budget(year_month, now)
        elif path.startswith("/api/budget/") and path.endswith("/replace") and method == "POST":
            year_month = path.split("/")[-2]
            return _post_budget_replace(event, year_month, user, now)
        elif path.startswith("/api/budget/") and path.endswith("/update") and method == "POST":
            year_month = path.split("/")[-2]
            return _post_budget_update(event, year_month, user, now)

        # Transactions
        elif path == "/api/transactions/upload" and method == "POST":
            return _post_transactions_upload(event, now)
        elif path == "/api/transactions/commit" and method == "POST":
            return _post_transactions_commit(event, now)
        elif path == "/api/transactions" and method == "POST":
            return _post_transaction(event, now)
        elif path == "/api/transactions" and method == "GET":
            return _get_transactions(event)
        elif path == "/api/transactions/update" and method == "POST":
            return _put_transaction(event, now)
        elif path == "/api/transactions/delete" and method == "POST":
            return _delete_transaction(event, now)

        # Income sources
        elif path == "/api/income-sources" and method == "GET":
            return _get_income_sources(event)
        elif path == "/api/income-sources" and method == "POST":
            return _post_income_source(event)
        elif path == "/api/income-sources/reorder" and method == "POST":
            return _post_income_sources_reorder(event)
        elif path.startswith("/api/income-sources/") and path.endswith("/deactivate") and method == "POST":
            income_source_id = path.split("/")[-2]
            return _deactivate_income_source(event, income_source_id, user, now)
        elif path.startswith("/api/income-sources/") and path.endswith("/reactivate") and method == "POST":
            income_source_id = path.split("/")[-2]
            return _reactivate_income_source(income_source_id)
        elif path.startswith("/api/income-sources/") and method == "PUT":
            income_source_id = path.split("/")[-1]
            return _put_income_source(event, income_source_id)

        # The income plan of a month
        elif path.startswith("/api/income/") and method == "GET":
            year_month = path.split("/")[-1]
            return _get_income(year_month, now)
        elif path.startswith("/api/income/") and path.endswith("/replace") and method == "POST":
            year_month = path.split("/")[-2]
            return _post_income_replace(event, year_month, user, now)
        elif path.startswith("/api/income/") and path.endswith("/update") and method == "POST":
            year_month = path.split("/")[-2]
            return _post_income_update(event, year_month, user, now)
        elif path.startswith("/api/income/") and path.endswith("/one-time") and method == "POST":
            year_month = path.split("/")[-2]
            return _post_one_time(event, year_month, user, now)

        # Summary
        elif path == "/api/summary" and method == "GET":
            return _get_summary(event, now)

        # Audit log
        elif path == "/api/audit-log" and method == "GET":
            return _get_audit_log(event)

        # Household profile (net worth)
        elif path == "/api/profiles" and method == "GET":
            return _get_profiles()
        elif path == "/api/profiles" and method == "POST":
            return _post_profile(event, now)
        elif path.startswith("/api/profiles/") and path.endswith("/delete") and method == "POST":
            profile_id = path.split("/")[-2]
            return _delete_profile(profile_id)
        elif path.startswith("/api/profiles/") and method == "PUT":
            profile_id = path.split("/")[-1]
            return _put_profile(event, profile_id, now)

        # Accounts (net worth)
        elif path == "/api/accounts" and method == "GET":
            return _get_accounts(event)
        elif path == "/api/accounts" and method == "POST":
            return _post_account(event)
        elif path == "/api/accounts/reorder" and method == "POST":
            return _post_accounts_reorder(event)
        elif path.startswith("/api/accounts/") and path.endswith("/deactivate") and method == "POST":
            account_id = path.split("/")[-2]
            return _deactivate_account(account_id, now)
        elif path.startswith("/api/accounts/") and path.endswith("/reactivate") and method == "POST":
            account_id = path.split("/")[-2]
            return _reactivate_account(account_id)
        elif path.startswith("/api/accounts/") and method == "PUT":
            account_id = path.split("/")[-1]
            return _put_account(event, account_id, now)

        # The net worth snapshots. The fixed /history path comes before the /{YYYY-MM}
        # pattern, so that the app does not read "history" as a year-month.
        elif path == "/api/net-worth/history" and method == "GET":
            return _get_networth_history()
        elif path.startswith("/api/net-worth/") and method == "GET":
            year_month = path.split("/")[-1]
            return _get_networth_month(year_month, now)
        elif path.startswith("/api/net-worth/") and method == "POST":
            year_month = path.split("/")[-1]
            return _post_networth_month(event, year_month, now)

        # The shared household note
        elif path == "/api/notes" and method == "GET":
            return _get_note()
        elif path == "/api/notes" and method == "PUT":
            return _put_note(event)

        else:
            return _response(404, "Not found")
    except _BadRequestError as e:
        return _response(400, str(e))
    except Exception:
        LOGGER.exception("Unhandled error in personal finance handler")
        return _response(500, "Internal server error")


# --- Categories ---


def _get_categories(event: dict[str, Any]) -> dict[str, Any]:
    include_inactive = (event.get("queryStringParameters") or {}).get("include_inactive", "")
    if include_inactive.lower() == "true":
        categories = _CATEGORY_TABLE.get_all_categories()
    else:
        categories = _CATEGORY_TABLE.get_active_categories()
    return _json_response(200, json.dumps(categories, default=_json_default))


def _post_category(event: dict[str, Any], now: datetime) -> dict[str, Any]:
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    try:
        name = parse_name(body.get("name"), "name")
    except ValueError as e:
        return _response(400, str(e))

    # initialTarget is 0 by default, which means "no spend this month". A given value must be an
    # integer in millionths of a dollar, and it must not be negative.
    initial_target = body.get("initialTarget", 0)
    if not isinstance(initial_target, int) or isinstance(initial_target, bool) or initial_target < 0:
        return _response(400, "initialTarget must be a non-negative integer (millionths of a dollar)")

    group_id = body.get("groupId")
    if not isinstance(group_id, str) or not group_id:
        return _response(400, "groupId is required")
    if _CATEGORY_GROUP_TABLE.get_category_group_by_id(group_id) is None:
        return _response(400, f"groupId '{group_id}' does not exist")

    # Densify first. The new category then goes into a current month that is dense.
    _ensure_hydrated(now)

    try:
        item = _CATEGORY_TABLE.create_category(name, group_id)
    except ValueError as e:
        return _response(400, str(e))

    # A new category appears in the current month at once, so that a summary of the kind
    # Spec 1 describes shows it. A walk-back from a later month then finds initialTarget,
    # until the user pins a different amount. See "Category lifecycle" in the architecture.
    _BUDGET_TABLE.set_single_budget_target(
        _year_month_of(now), item["categoryId"], BudgetTargetAmounts(carried_amount=initial_target)
    )

    return _json_response(201, json.dumps(item, default=_json_default))


def _put_category(event: dict[str, Any], category_id: str) -> dict[str, Any]:
    """Rename a category, move it to a different group, or do both.

    The body is `{name?, groupId?}`, with at least one key. A moved category goes to the end of its new group.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    name = body.get("name")
    new_group_id = body.get("groupId")
    if name is None and new_group_id is None:
        return _response(400, "name and/or groupId is required")

    item: dict[str, Any] | None
    if name is not None:
        try:
            name = parse_name(name, "name")
            item = _CATEGORY_TABLE.update_category(category_id, name)
        except ValueError as e:
            return _response(400, str(e))
        if item is None:
            return _response(404, "Category not found")
    else:
        item = _CATEGORY_TABLE.get_category_by_id(category_id)
        if item is None:
            return _response(404, "Category not found")

    if new_group_id is not None:
        if not isinstance(new_group_id, str) or not new_group_id:
            return _response(400, "groupId must be a non-empty string")
        if _CATEGORY_GROUP_TABLE.get_category_group_by_id(new_group_id) is None:
            return _response(400, f"groupId '{new_group_id}' does not exist")
        item = _CATEGORY_TABLE.move_to_group(category_id, new_group_id)

    return _json_response(200, json.dumps(item, default=_json_default))


def _deactivate_category(
    event: dict[str, Any], category_id: str, user: dict[str, str], now: datetime
) -> dict[str, Any]:
    """Set a category to inactive.

    Without `confirm: true`, return the future months that have their own values for the category, and change
    nothing. With `confirm: true`, deactivate it, and delete those rows. Each deleted row writes one CLEAR audit entry
    for its carried amount, and one UNPIN entry for its pinned amount. The current month in ET becomes the
    `deactivatedYearMonth` of the category.
    """

    body = _parse_json_body(event) or {}
    confirm = body.get("confirm", False)
    if not isinstance(confirm, bool):
        return _response(400, "confirm must be true or false")
    try:
        # No explanation is an empty string. The check below then refuses it when future values exist.
        explanation = parse_explanation(body.get("explanation")) or ""
    except ValueError as e:
        return _response(400, str(e))

    if _CATEGORY_TABLE.get_category_by_id(category_id) is None:
        return _response(404, "Category not found")

    current_month = _year_month_of(now)
    rows = _BUDGET_TABLE.get_rows_for_category(category_id)
    affected_months = sorted({row["yearMonth"] for row in rows if row["yearMonth"] > current_month})

    if affected_months and not confirm:
        # Return affectedMonths, so that the UI can show a confirmation box. Change nothing yet.
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "Category has future months with their own values; confirm to drop them",
                    "categoryId": category_id,
                    "affectedMonths": affected_months,
                }
            ),
        )

    if affected_months and not explanation:
        return _response(400, "explanation is required when dropping future values")

    # Delete the rows and write the audit entries before the active flag changes. The audit
    # trail then holds the amounts that were there before.
    for month in affected_months:
        existing = _BUDGET_TABLE.get_budget_targets(month)
        old = next((BudgetTargetAmounts.from_item(t) for t in existing if t["categoryId"] == category_id), None)
        _BUDGET_TABLE.delete_single_budget_target(month, category_id)
        if old is None:
            continue
        for action, name, before in (
            (AuditAction.CLEAR, "carriedAmount", old.carried_amount),
            (AuditAction.UNPIN, "pinnedAmount", old.pinned_amount),
        ):
            if before is None:
                continue
            _AUDIT_LOG_TABLE.write_entry(
                effective_year_month=month,
                category_id=category_id,
                action=action,
                explanation=explanation,
                user=user,
                changes={name: {"before": before, "after": None}},
            )

    item = _CATEGORY_TABLE.deactivate(category_id, current_month)
    return _json_response(
        200,
        json.dumps({"category": item, "affectedMonths": affected_months}, default=_json_default),
    )


def _reactivate_category(category_id: str) -> dict[str, Any]:
    item = _CATEGORY_TABLE.reactivate(category_id)
    if item is None:
        return _response(404, "Category not found")
    return _json_response(200, json.dumps(item, default=_json_default))


def _get_category(event: dict[str, Any], category_id: str, now: datetime) -> dict[str, Any]:
    """Answer GET /api/categories/{id}?deletion_preview=true, for admins only.

    Return the number of Budget rows, transactions, and locked months that a hard delete would erase.
    """

    query = event.get("queryStringParameters") or {}
    if query.get("deletion_preview", "").lower() != "true":
        return _response(400, "GET /api/categories/{id} requires ?deletion_preview=true")

    if not is_personal_finance_admin(event, _STAGE):
        return _response(403, "Admin-only endpoint")

    item = _CATEGORY_TABLE.get_category_by_id(category_id)
    if item is None:
        return _response(404, "Category not found")

    budget_rows = _BUDGET_TABLE.get_rows_for_category(category_id)
    transaction_rows = _TRANSACTIONS_TABLE.get_rows_for_category(category_id)

    # A locked month is a past month with a Budget row for this category, where
    # year_month is at or before current_ym less the grace period. A month in grace is still
    # open to change, so we count it as not locked. This matches the editability function.
    current_ym = _year_month_of(now)
    past_months = sorted({row["yearMonth"] for row in budget_rows if row["yearMonth"] < current_ym})
    locked_months = [ym for ym in past_months if editability(ym, now) == EditabilityState.LOCKED]

    return _json_response(
        200,
        json.dumps(
            {
                "category": item,
                "deletionPreview": {
                    "budgetRows": len(budget_rows),
                    "transactions": len(transaction_rows),
                    "lockedMonthsAffected": locked_months,
                },
            },
            default=_json_default,
        ),
    )


def _hard_delete_category(event: dict[str, Any], category_id: str, user: dict[str, str]) -> dict[str, Any]:
    """Delete a category, and every row that names it, for ever. Admins only.

    The body needs `confirm: true`, a `confirmName` that matches the name, and an `explanation`. Write one
    CATEGORY_HARD_DELETE audit entry.
    """

    if not is_personal_finance_admin(event, _STAGE):
        return _response(403, "Admin-only endpoint")

    body = _parse_json_body(event) or {}
    if body.get("confirm") is not True:
        return _response(400, "confirm: true is required for hard delete")
    confirm_name = body.get("confirmName")
    try:
        explanation = parse_explanation(body.get("explanation"))
    except ValueError as e:
        return _response(400, str(e))
    if not explanation:
        return _response(400, "explanation is required")

    item = _CATEGORY_TABLE.get_category_by_id(category_id)
    if item is None:
        return _response(404, "Category not found")
    if confirm_name != item["name"]:
        return _response(400, f"confirmName must match the current category name exactly ('{item['name']}')")

    budget_rows_deleted = _BUDGET_TABLE.delete_all_for_category(category_id)
    transaction_rows_deleted = _TRANSACTIONS_TABLE.delete_all_transactions_for_category(category_id)
    _CATEGORY_TABLE.delete_category(category_id)

    # Write the audit entry last. The cascade then either finished in full, or it left
    # nothing in the log to explain. effectiveYearMonth is null, as the spec states.
    _AUDIT_LOG_TABLE.write_entry(
        effective_year_month=None,
        category_id=category_id,
        action=AuditAction.CATEGORY_HARD_DELETE,
        explanation=explanation,
        user=user,
        changes={
            "budgetRowsDeleted": budget_rows_deleted,
            "transactionsDeleted": transaction_rows_deleted,
            "name": item["name"],
        },
        override=True,
    )

    return _json_response(
        200,
        json.dumps(
            {
                "categoryId": category_id,
                "name": item["name"],
                "budgetRowsDeleted": budget_rows_deleted,
                "transactionsDeleted": transaction_rows_deleted,
            }
        ),
    )


# --- Category groups ---


def _get_category_groups() -> dict[str, Any]:
    return _json_response(200, json.dumps(_CATEGORY_GROUP_TABLE.get_all_category_groups(), default=_json_default))


def _post_category_group(event: dict[str, Any]) -> dict[str, Any]:
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        name = parse_name(body.get("name"), "name")
        item = _CATEGORY_GROUP_TABLE.create_category_group(name)
    except ValueError as e:
        return _response(400, str(e))
    return _json_response(201, json.dumps(item, default=_json_default))


def _put_category_group(event: dict[str, Any], group_id: str) -> dict[str, Any]:
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        name = parse_name(body.get("name"), "name")
    except ValueError as e:
        return _response(400, str(e))
    existing = _CATEGORY_GROUP_TABLE.get_category_group_by_id(group_id)
    if existing is None:
        return _response(404, "Group not found")
    if existing.get("system"):
        return _response(403, "System groups cannot be renamed")
    try:
        item = _CATEGORY_GROUP_TABLE.update_category_group(group_id, name)
    except ValueError as e:
        return _response(400, str(e))
    return _json_response(200, json.dumps(item, default=_json_default))


def _delete_category_group(group_id: str) -> dict[str, Any]:
    """Delete a group for ever.

    A system group cannot be deleted. An active category in the group blocks the delete with a 409. Each inactive
    category in the group moves to the Unassigned group.
    """

    existing = _CATEGORY_GROUP_TABLE.get_category_group_by_id(group_id)
    if existing is None:
        return _response(404, "Group not found")
    if existing.get("system"):
        return _response(403, "System groups cannot be deleted")

    cats_in_group = [c for c in _CATEGORY_TABLE.get_all_categories() if c.get("groupId") == group_id]
    active_blockers = [
        {"categoryId": c["categoryId"], "name": c["name"]} for c in cats_in_group if c.get("active", True)
    ]
    if active_blockers:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "Group has active categories — move them to another group first",
                    "blockingCategories": active_blockers,
                }
            ),
        )

    inactive_cats = [c for c in cats_in_group if not c.get("active", True)]
    if inactive_cats:
        unassigned = _CATEGORY_GROUP_TABLE.get_or_create_unassigned()
        for cat in inactive_cats:
            _CATEGORY_TABLE.move_to_group(cat["categoryId"], unassigned["groupId"])

    _CATEGORY_GROUP_TABLE.delete_category_group(group_id)
    return _json_response(
        200,
        json.dumps({"groupId": group_id, "movedDeactivatedCategories": len(inactive_cats)}),
    )


def _post_category_groups_reorder(event: dict[str, Any]) -> dict[str, Any]:
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    order = body.get("order")
    if not isinstance(order, list) or not all(isinstance(g, str) for g in order):
        return _response(400, "'order' must be a list of groupId strings")
    # A write with an unknown id would create an item, so the list must name each group that is not a system group,
    # once. A system group always comes last, so it is not in the list.
    movable = {g["groupId"] for g in _CATEGORY_GROUP_TABLE.get_all_category_groups() if not g.get("system")}
    if len(set(order)) != len(order) or set(order) != movable:
        return _response(400, "'order' must hold each group that is not a system group, once")
    _CATEGORY_GROUP_TABLE.reorder(order)
    return _json_response(200, json.dumps(_CATEGORY_GROUP_TABLE.get_all_category_groups(), default=_json_default))


def _post_categories_reorder(event: dict[str, Any]) -> dict[str, Any]:
    """Set the order of the categories in a group.

    The body is `{groupId, order: [categoryId, ...]}`. A category from a different group moves to `groupId`.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    group_id = body.get("groupId")
    order = body.get("order")
    if not isinstance(group_id, str) or not group_id:
        return _response(400, "'groupId' is required")
    if not isinstance(order, list) or not all(isinstance(c, str) for c in order):
        return _response(400, "'order' must be a list of categoryId strings")
    if _CATEGORY_GROUP_TABLE.get_category_group_by_id(group_id) is None:
        return _response(404, "Group not found")
    # A write with an unknown id would create an item. The list must also hold each category of the group, active or
    # not, so that no two categories of the group end with the same position.
    categories = _CATEGORY_TABLE.get_all_categories()
    known = {c["categoryId"] for c in categories}
    in_group = {c["categoryId"] for c in categories if c.get("groupId") == group_id}
    if len(set(order)) != len(order):
        return _response(400, "'order' must not repeat a categoryId")
    if not set(order) <= known:
        return _response(400, "'order' holds an unknown categoryId")
    if not in_group <= set(order):
        return _response(400, "'order' must hold each category of the group")
    _CATEGORY_TABLE.reorder_in_group(group_id, order)
    return _json_response(200, json.dumps(_CATEGORY_TABLE.get_all_categories(), default=_json_default))


# --- Budget ---


def _get_budget(year_month: str, now: datetime) -> dict[str, Any]:
    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")

    _ensure_hydrated(now)

    current_ym = _year_month_of(now)
    if year_month <= current_ym:
        # Dense month (past, grace, current). Stored rows are authoritative;
        # no walk-back needed.
        return _json_response(200, json.dumps(_BUDGET_TABLE.get_budget_targets(year_month), default=_json_default))

    # Future month: resolve effective values via per-category walk-back,
    # attaching a `pinned` flag so the UI can distinguish explicit pins from
    # carried values.
    active_ids = [c["categoryId"] for c in _CATEGORY_TABLE.get_active_categories()]
    targets = resolve_future_targets(BudgetDensifyAdapter(_BUDGET_TABLE), active_ids, year_month)
    return _json_response(200, json.dumps(targets, default=_json_default))


def _get_budget_later_changes(year_month: str, now: datetime) -> dict[str, Any]:
    """Return the later months that hold their own carried amount, as `[{categoryId, yearMonth, carriedAmount}]`.

    The list holds each month after `year_month` and after the current month, in the editable range. A change from
    `year_month` on stops at each one. A dense month holds a carried amount for each category, so a month up to the
    current month is never in the list.
    """

    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")
    after = max(year_month, _year_month_of(now))
    changes = _later_carried_changes(_BUDGET_TABLE.scan(), after, now)
    return _json_response(200, json.dumps(changes, default=_json_default))


def _later_carried_changes(rows: list[dict[str, Any]], after: str, now: datetime) -> list[dict[str, Any]]:
    """Return each Budget row after `after`, in the editable range, that holds its own carried amount.

    Each result is `{categoryId, yearMonth, carriedAmount}`, in order of month and then category. Only an own carried
    amount stops a change from moving forward. A pinned amount does not, so a row with only a pinned amount is not in
    the list.
    """

    return sorted(
        (
            {"categoryId": r["categoryId"], "yearMonth": r["yearMonth"], "carriedAmount": r["carriedAmount"]}
            for r in rows
            if r["yearMonth"] > after
            and "carriedAmount" in r
            and editability(r["yearMonth"], now) == EditabilityState.EDITABLE
        ),
        key=lambda change: (change["yearMonth"], change["categoryId"]),
    )


def _post_budget_replace(event: dict[str, Any], year_month: str, user: dict[str, str], now: datetime) -> dict[str, Any]:
    """Replace all budget targets of a dense month.

    A dense month is the current month, the grace month, or a locked month with an override. A future month is rejected;
    use /update for it. The body must hold each category that has a row, or a transaction that is not zero, in the
    month. Else a 409 lists the missing categories. A new or changed carried amount writes one CREATE or UPDATE audit
    entry. A set or removed pinned amount writes one PIN or UNPIN entry.

    Each target is `{categoryId, carriedAmount, pinnedAmount?, explanation?}`. Each amount is an integer of 0 or
    more. A `pinnedAmount` key sets the pinned amount or clears it (null). A target without the key keeps the stored
    pinned amount. A target that changes a stored value needs an explanation, and its audit entries use it. A target
    with no stored row is a change. A target that changes nothing needs no explanation.
    """

    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        targets = parse_replace_targets(body)
    except ValueError as e:
        return _response(400, str(e))

    override_active, err = _resolve_override(event, body)
    if err:
        return err
    err = _check_year_month_editable(year_month, override_active, now)
    if err:
        return err

    _ensure_hydrated(now)

    if year_month > _year_month_of(now):
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "/replace is for dense months only; use /update for future months",
                    "yearMonth": year_month,
                }
            ),
        )

    by_category = {target.category_id: target for target in targets}
    existing = _BUDGET_TABLE.get_budget_targets(year_month)
    existing_cat_ids = {t["categoryId"] for t in existing}
    transactions = _TRANSACTIONS_TABLE.list_transactions_for_month(year_month)
    transaction_category_ids = {
        t["categoryId"]
        for t in transactions
        if get_budget_treatment(t) == BudgetTreatment.BUDGET_IMPACTING and t.get("amount") != 0
    }
    required_cat_ids = existing_cat_ids | transaction_category_ids

    missing = sorted(required_cat_ids - set(by_category))
    if missing:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": (
                        "body must include every category with an existing row or non-zero transaction in this month"
                    ),
                    "yearMonth": year_month,
                    "missingCategoryIds": missing,
                }
            ),
        )

    old_by_category = {t["categoryId"]: BudgetTargetAmounts.from_item(t) for t in existing}
    new_by_category = {
        cat_id: BudgetTargetAmounts(
            carried_amount=target.carried_amount,
            pinned_amount=resolve_change(
                target.pinned_amount, old.pinned_amount if (old := old_by_category.get(cat_id)) is not None else None
            ),
        )
        for cat_id, target in by_category.items()
    }

    explanations: dict[str, str] = {}
    without_explanation: list[int] = []
    for cat_id, target in by_category.items():
        if old_by_category.get(cat_id) == new_by_category[cat_id]:
            continue
        if target.explanation is None:
            without_explanation.append(target.index)
        else:
            explanations[cat_id] = target.explanation
    if without_explanation:
        return _missing_explanation_response("targets", without_explanation)

    items = _BUDGET_TABLE.set_all_budget_targets(year_month, new_by_category)

    for cat_id, explanation in explanations.items():
        new = new_by_category[cat_id]
        old = old_by_category.get(cat_id)
        old_carried = old.carried_amount if old is not None else None
        old_pinned = old.pinned_amount if old is not None else None
        entries: list[tuple[AuditAction, str, int | None, int | None]] = []
        if old_carried != new.carried_amount:
            action = AuditAction.CREATE if old_carried is None else AuditAction.UPDATE
            entries.append((action, "carriedAmount", old_carried, new.carried_amount))
        if old_pinned != new.pinned_amount:
            action = AuditAction.PIN if new.pinned_amount is not None else AuditAction.UNPIN
            entries.append((action, "pinnedAmount", old_pinned, new.pinned_amount))
        for action, name, before, after in entries:
            _AUDIT_LOG_TABLE.write_entry(
                effective_year_month=year_month,
                category_id=cat_id,
                action=action,
                explanation=explanation,
                user=user,
                changes={name: {"before": before, "after": after}},
                override=override_active,
            )

    return _json_response(200, json.dumps(items, default=_json_default))


def _post_budget_update(event: dict[str, Any], year_month: str, user: dict[str, str], now: datetime) -> dict[str, Any]:
    """Change some budget targets of a future month.

    The body is `{targets: [{categoryId, carriedAmount?: number | null, pinnedAmount?: number | null, explanation?}]}`.
    Each target needs `carriedAmount`, `pinnedAmount`, or both. A category that is not in `targets` does not change,
    and neither does a key that a target leaves out. Only a future month is accepted, also with an override.
    - `carriedAmount` is the month's own carried amount: a number sets it (UPDATE), and null removes it (CLEAR), so
      that the month inherits again. Later months carry it forward.
    - `pinnedAmount` is the amount of this month only: a number sets it (PIN), and null removes it (UNPIN). It never
      carries forward.
    A row with neither value left is deleted. The same value again does nothing, and writes no audit entry. A target
    that changes a value needs an explanation, and its audit entries use it.

    Return `{targets, warnings: {laterCarriedChanges, matchesInheritedValue}}`, where `targets` holds the resolved
    values of the month.
    """

    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        targets = parse_update_targets(body)
    except ValueError as e:
        return _response(400, str(e))

    current_ym = _year_month_of(now)
    if year_month <= current_ym:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "/update is for future months only; use /replace for current/grace/locked months",
                    "yearMonth": year_month,
                }
            ),
        )
    state = editability(year_month, now)
    if state != EditabilityState.EDITABLE:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": f"/update requires an editable future month; year-month is {state}",
                    "yearMonth": year_month,
                    "state": state,
                }
            ),
        )

    _ensure_hydrated(now)

    # Snapshot table state before any writes so walk-back warnings are computed
    # against the pre-write world.
    rows_before = {(r["yearMonth"], r["categoryId"]): BudgetTargetAmounts.from_item(r) for r in _BUDGET_TABLE.scan()}
    carried_before: dict[tuple[str, str], Any] = {
        key: amounts.carried_amount for key, amounts in rows_before.items() if amounts.carried_amount is not None
    }

    by_category = {target.category_id: target for target in targets}
    writes: list[tuple[str, str, int | None, int | None, int | None, int | None]] = []
    without_explanation: list[int] = []
    for cat_id, target in by_category.items():
        old = rows_before.get((year_month, cat_id))
        old_carried = old.carried_amount if old is not None else None
        old_pinned = old.pinned_amount if old is not None else None
        new_carried = resolve_change(target.carried_amount, old_carried)
        new_pinned = resolve_change(target.pinned_amount, old_pinned)
        if (new_carried, new_pinned) == (old_carried, old_pinned):
            continue
        if target.explanation is None:
            without_explanation.append(target.index)
        else:
            writes.append((cat_id, target.explanation, old_carried, new_carried, old_pinned, new_pinned))
    if without_explanation:
        return _missing_explanation_response("targets", without_explanation)

    matches_inherited: list[str] = []

    for cat_id, explanation, old_carried, new_carried, old_pinned, new_pinned in writes:
        if new_carried is None and new_pinned is None:
            _BUDGET_TABLE.delete_single_budget_target(year_month, cat_id)
        else:
            _BUDGET_TABLE.set_single_budget_target(
                year_month, cat_id, BudgetTargetAmounts(carried_amount=new_carried, pinned_amount=new_pinned)
            )

        for name, before, after, set_action, removed_action in (
            ("carriedAmount", old_carried, new_carried, AuditAction.UPDATE, AuditAction.CLEAR),
            ("pinnedAmount", old_pinned, new_pinned, AuditAction.PIN, AuditAction.UNPIN),
        ):
            if before == after:
                continue
            if name == "carriedAmount" and after is not None:
                # Warning: would the month inherit this same value without its own value?
                inherited = {k: v for k, v in carried_before.items() if k != (year_month, cat_id)}
                if walk_back_for(inherited, year_month, cat_id) == after:
                    matches_inherited.append(cat_id)
            _AUDIT_LOG_TABLE.write_entry(
                effective_year_month=year_month,
                category_id=cat_id,
                action=set_action if after is not None else removed_action,
                explanation=explanation,
                user=user,
                changes={name: {"before": before, "after": after}},
            )

    # Read the table again, then find the later months with their own carried amount, and the resolved month.
    later_carried_changes = [
        {"categoryId": change["categoryId"], "yearMonth": change["yearMonth"]}
        for change in _later_carried_changes(_BUDGET_TABLE.scan(), year_month, now)
        if change["categoryId"] in by_category
    ]

    active_ids = [c["categoryId"] for c in _CATEGORY_TABLE.get_active_categories()]
    resolved = resolve_future_targets(BudgetDensifyAdapter(_BUDGET_TABLE), active_ids, year_month)

    return _json_response(
        200,
        json.dumps(
            {
                "targets": resolved,
                "warnings": {
                    "laterCarriedChanges": later_carried_changes,
                    "matchesInheritedValue": sorted(matches_inherited),
                },
            },
            default=_json_default,
        ),
    )


def _missing_explanation_response(list_name: str, indices: list[int]) -> dict[str, Any]:
    """Return the 400 response for the entries of `list_name` that change a value and have no explanation."""

    entries = ", ".join(f"{list_name}[{index}]" for index in indices)
    return _json_response(
        400,
        json.dumps(
            {
                "error": f"explanation is required for each entry that changes a value: {entries}",
                "entriesWithoutExplanation": indices,
            }
        ),
    )


# --- Income sources and the income plan ---


def _get_income_sources(event: dict[str, Any]) -> dict[str, Any]:
    include_inactive = (event.get("queryStringParameters") or {}).get("include_inactive") == "true"
    sources = _INCOME_SOURCE_TABLE.get_all_income_sources()
    if not include_inactive:
        sources = [s for s in sources if s.get("active", False)]
    return _json_response(200, json.dumps(sources, default=_json_default))


def _post_income_source(event: dict[str, Any]) -> dict[str, Any]:
    """Create an income source. Body: `{owners, label}`.

    `owners` is one or more personIds, the same as on an account. A source holds no money, so this makes no audit
    entry. Its recurring and one-time incomes come through the income plan routes.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        args = parse_create_income_source_args(body)
    except ValueError as e:
        return _response(400, str(e))
    err = _check_owners_exist(args.owners)
    if err:
        return err
    source = _INCOME_SOURCE_TABLE.create_income_source(args)
    return _json_response(201, json.dumps(source, default=_json_default))


def _put_income_source(event: dict[str, Any], income_source_id: str) -> dict[str, Any]:
    """Change the label or the owners. This has no editability check, and no audit entry."""

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        args = parse_update_income_source_args(body)
    except ValueError as e:
        return _response(400, str(e))
    match args.owners:
        case SetTo(value=owners):
            err = _check_owners_exist(owners)
            if err:
                return err
        case Keep():
            pass

    item = _INCOME_SOURCE_TABLE.update_income_source(income_source_id, args)
    if item is None:
        return _response(404, "Income source not found")
    return _json_response(200, json.dumps(item, default=_json_default))


def _post_income_sources_reorder(event: dict[str, Any]) -> dict[str, Any]:
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    order = body.get("order")
    if not isinstance(order, list) or not all(isinstance(i, str) for i in order):
        return _response(400, "'order' must be a list of incomeSourceId strings")
    # A write with an unknown id would create an item, so the list must name each income source, active or not, once.
    known = {s["incomeSourceId"] for s in _INCOME_SOURCE_TABLE.get_all_income_sources()}
    if len(set(order)) != len(order) or set(order) != known:
        return _response(400, "'order' must hold each income source once")
    _INCOME_SOURCE_TABLE.reorder(order)
    return _json_response(200, json.dumps(_INCOME_SOURCE_TABLE.get_all_income_sources(), default=_json_default))


def _deactivate_income_source(
    event: dict[str, Any], income_source_id: str, user: dict[str, str], now: datetime
) -> dict[str, Any]:
    """Set an income source to inactive, and end each of its recurring incomes in the current month.

    Each recurring income of the source that has not ended gets the current month as its end month, with one
    RECURRING_INCOME_UPDATE entry. The current and past months do not change, so they keep their plan. Its own values in
    later months are deleted, with one RECURRING_INCOME_CLEAR entry for a carried value and one RECURRING_INCOME_UNPIN
    entry for a pinned value. Without `confirm: true`, a source with such values gets a 409 that lists them.
    """

    body = _parse_json_body(event) or {}
    confirm = body.get("confirm", False)
    if not isinstance(confirm, bool):
        return _response(400, "confirm must be true or false")
    try:
        # No explanation is an empty string. The check below then refuses it when incomes end.
        explanation = parse_explanation(body.get("explanation")) or ""
    except ValueError as e:
        return _response(400, str(e))

    if _INCOME_SOURCE_TABLE.get_income_source_by_id(income_source_id) is None:
        return _response(404, "Income source not found")

    current_ym = _year_month_of(now)
    store = RecurringIncomeDensifyAdapter(_PLANNED_INCOME_TABLE)
    carried = carry_map(store.scan_stored_values())
    pinned = carry_map(store.scan_pinned_values())
    keys = {key for (_, key), income in carried.items() if income.income_source_id == income_source_id}
    to_end = sorted(
        key
        for key in keys
        if (value := value_at_or_before(carried, current_ym, key)) is not None
        and (value.end_month is None or value.end_month > current_ym)
    )
    later_values = sorted(
        {(year_month, key) for (year_month, key) in [*carried, *pinned] if key in keys and year_month > current_ym}
    )
    if later_values and not confirm:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "Income source has recurring incomes with values in future months; confirm to drop them",
                    "incomeSourceId": income_source_id,
                    "futureValues": [{"yearMonth": ym, "plannedIncomeId": key} for ym, key in later_values],
                }
            ),
        )
    if (to_end or later_values) and not explanation:
        return _response(400, "explanation is required to end the recurring incomes of this source")

    for year_month, key in later_values:
        _PLANNED_INCOME_TABLE.delete_recurring_income(year_month, key)
        for action, field, before in (
            (AuditAction.RECURRING_INCOME_CLEAR, "recurringIncome", carried.get((year_month, key))),
            (AuditAction.RECURRING_INCOME_UNPIN, "pinnedRecurringIncome", pinned.get((year_month, key))),
        ):
            if before is None:
                continue
            _write_recurring_income_audit(
                year_month, action, key, income_source_id, before, None, explanation, user, False, field=field
            )
    for key in to_end:
        before = value_at_or_before(carried, current_ym, key)
        ended = replace(before, end_month=current_ym)
        _PLANNED_INCOME_TABLE.put_recurring_income(
            current_ym, key, RecurringIncomeValues(carried=ended, pinned=pinned.get((current_ym, key)))
        )
        _write_recurring_income_audit(
            current_ym,
            AuditAction.RECURRING_INCOME_UPDATE,
            key,
            income_source_id,
            before,
            ended,
            explanation,
            user,
            False,
        )

    item = _INCOME_SOURCE_TABLE.set_active(income_source_id, False)
    return _json_response(
        200,
        json.dumps(
            {
                "incomeSource": item,
                "endedRecurringIncomes": to_end,
                "deletedFutureValues": [{"yearMonth": ym, "plannedIncomeId": key} for ym, key in later_values],
            },
            default=_json_default,
        ),
    )


def _reactivate_income_source(income_source_id: str) -> dict[str, Any]:
    """Make an income source active again. Its ended recurring incomes stay ended."""

    item = _INCOME_SOURCE_TABLE.set_active(income_source_id, True)
    if item is None:
        return _response(404, "Income source not found")
    return _json_response(200, json.dumps(item, default=_json_default))


def _income_plan_response(year_month: str, now: datetime) -> dict[str, Any]:
    return compute_income_plan(_PLANNED_INCOME_TABLE, _INCOME_SOURCE_TABLE, year_month, now)


def _get_income(year_month: str, now: datetime) -> dict[str, Any]:
    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")
    _ensure_hydrated(now)
    return _json_response(200, json.dumps(_income_plan_response(year_month, now), default=_json_default))


def _check_recurring_income_changes(
    changes: list[RecurringIncomeChange],
    carried: dict[tuple[str, str], RecurringIncome],
    year_month: str,
    override_active: bool,
) -> dict[str, Any] | None:
    """Return a 400 response if a change names an unknown recurring income or income source, else None.

    A new recurring income, or a move to a different income source, cannot name an inactive income source. A
    recurring income can keep its inactive income source. The admin override permits an inactive income source.
    """

    for index, change in enumerate(changes):
        planned_income_id = change.planned_income_id
        previous: RecurringIncome | None = None
        if planned_income_id is not None:
            previous = value_at_or_before(carried, year_month, planned_income_id) or next(
                (value for (_, key), value in carried.items() if key == planned_income_id), None
            )
            if previous is None:
                return _response(400, f"recurring[{index}]: recurring income '{planned_income_id}' does not exist")
        match change:
            case SetRecurringIncome(income=income) | SetPin(income=income):
                previous_source_id = previous.income_source_id if previous is not None else None
                err = _check_income_source(income.income_source_id, previous_source_id, override_active)
                if err:
                    return _response(400, f"recurring[{index}]: {err}")
            case ClearRecurringIncome() | ClearPin():
                pass
            case _:
                assert_never(change)
    return None


def _check_income_source(income_source_id: str, previous_source_id: str | None, override_active: bool) -> str | None:
    """Return an error message if the income source does not exist, else None.

    An inactive income source is an error too, if it is not `previous_source_id` and the admin override is off.
    """

    source = _INCOME_SOURCE_TABLE.get_income_source_by_id(income_source_id)
    if source is None:
        return f"income source '{income_source_id}' does not exist"
    if not source.get("active", True) and income_source_id != previous_source_id and not override_active:
        return f"income source '{income_source_id}' is inactive"
    return None


def _check_end_month_rules(
    changes: list[RecurringIncomeChange],
    carried: dict[tuple[str, str], RecurringIncome],
    year_month: str,
    now: datetime,
    override_active: bool,
) -> dict[str, Any] | None:
    """Return a 400 response if a change breaks a rule of the end month, else None.

    An end month before the current month or before `year_month` cannot be set, and a recurring income whose end
    month has passed cannot change. The admin override permits both. A SET of the value that the month holds already
    changes nothing, so the rules skip it. `/replace` sends each recurring income of the month, also one that ended.
    """

    if override_active:
        return None
    current_ym = _year_month_of(now)
    floor = max(current_ym, year_month)
    for index, change in enumerate(changes):
        if (
            isinstance(change, SetRecurringIncome)
            and change.planned_income_id is not None
            and carried.get((year_month, change.planned_income_id)) == change.income
        ):
            continue
        match change:
            case SetRecurringIncome(income=income) | SetPin(income=income):
                if income.end_month is not None and income.end_month < floor:
                    return _response(400, f"recurring[{index}]: endMonth must not be before {floor}")
            case ClearRecurringIncome() | ClearPin():
                pass
            case _:
                assert_never(change)
        if change.planned_income_id is None:
            continue
        before = value_at_or_before(carried, year_month, change.planned_income_id)
        if before is not None and before.end_month is not None and before.end_month < current_ym:
            return _response(
                400,
                f"recurring[{index}]: this recurring income ended in {before.end_month}; only an admin can change it",
            )
    return None


@dataclass(frozen=True)
class _RecurringIncomeWrite:
    """One change of a stored value of a recurring income, from the entry at `index` of the body."""

    index: int
    key: str
    action: AuditAction
    before: RecurringIncome | None
    after: RecurringIncome | None
    field: str
    explanation: str


def _plan_recurring_income_writes(
    entries: list[RecurringIncomeEntry],
    year_month: str,
    carried: dict[tuple[str, str], RecurringIncome],
    pinned: dict[tuple[str, str], RecurringIncome],
) -> tuple[list[_RecurringIncomeWrite], list[int]]:
    """Apply each entry in order to `carried` and `pinned`. Return the writes, and the entries with no explanation.

    An entry that changes no stored value makes no write, and needs no explanation. A SET with no `plannedIncomeId`
    gets a new id. An entry that changes a value and has no explanation makes no write. Its index goes in the second
    list.
    """

    writes: list[_RecurringIncomeWrite] = []
    without_explanation: list[int] = []
    for index, entry in enumerate(entries):
        key: str
        before: RecurringIncome | None
        after: RecurringIncome | None
        match entry.change:
            case SetRecurringIncome(planned_income_id=planned_income_id, income=income):
                key = planned_income_id or new_recurring_income_id()
                before, after = carried.get((year_month, key)), income
                if before == after:
                    continue
                carried[(year_month, key)] = income
                if planned_income_id is None:
                    action = AuditAction.RECURRING_INCOME_CREATE
                else:
                    action = AuditAction.RECURRING_INCOME_UPDATE
                field = "recurringIncome"
            case ClearRecurringIncome(planned_income_id=key):
                if (year_month, key) not in carried:
                    continue
                before, after = carried.pop((year_month, key)), None
                action, field = AuditAction.RECURRING_INCOME_CLEAR, "recurringIncome"
            case SetPin(planned_income_id=key, income=income):
                before, after = pinned.get((year_month, key)), income
                if before == after:
                    continue
                pinned[(year_month, key)] = income
                action, field = AuditAction.RECURRING_INCOME_PIN, "pinnedRecurringIncome"
            case ClearPin(planned_income_id=key):
                before, after = pinned.pop((year_month, key), None), None
                if before is None:
                    continue
                action, field = AuditAction.RECURRING_INCOME_UNPIN, "pinnedRecurringIncome"
            case _:
                assert_never(entry.change)
        if entry.explanation is None:
            without_explanation.append(index)
            continue
        writes.append(_RecurringIncomeWrite(index, key, action, before, after, field, entry.explanation))
    return writes, without_explanation


def _apply_recurring_income_writes(
    writes: list[_RecurringIncomeWrite],
    year_month: str,
    carried: dict[tuple[str, str], RecurringIncome],
    pinned: dict[tuple[str, str], RecurringIncome],
    user: dict[str, str],
    override_active: bool,
) -> None:
    """Write the item of each recurring income that `writes` changes, and then one audit entry for each write.

    `carried` and `pinned` hold the state after the writes.
    """

    for key in dict.fromkeys(write.key for write in writes):
        _write_recurring_income_row(year_month, key, carried, pinned)
    for write in writes:
        source = write.after or write.before
        _write_recurring_income_audit(
            year_month,
            write.action,
            write.key,
            source.income_source_id if source is not None else None,
            write.before,
            write.after,
            write.explanation,
            user,
            override_active,
            field=write.field,
        )


def _write_recurring_income_row(
    year_month: str,
    key: str,
    carried: dict[tuple[str, str], RecurringIncome],
    pinned: dict[tuple[str, str], RecurringIncome],
) -> None:
    """Write the item of one recurring income in one month, from its carried value and its pinned value.

    A month with neither value has no item.
    """

    carried_value = carried.get((year_month, key))
    pinned_value = pinned.get((year_month, key))
    if carried_value is None and pinned_value is None:
        _PLANNED_INCOME_TABLE.delete_recurring_income(year_month, key)
    else:
        _PLANNED_INCOME_TABLE.put_recurring_income(
            year_month, key, RecurringIncomeValues(carried=carried_value, pinned=pinned_value)
        )


def _post_income_replace(event: dict[str, Any], year_month: str, user: dict[str, str], now: datetime) -> dict[str, Any]:
    """Write the recurring incomes of a dense month (current, grace, or locked through the override).

    Body: `{recurring: [{action, plannedIncomeId?, recurringIncome?, explanation?}], override?}`. The body must hold
    each recurring income with a carried value in that month.
    - SET writes the carried value (RECURRING_INCOME_UPDATE). With no `plannedIncomeId`, it creates a new recurring
      income (RECURRING_INCOME_CREATE).
    - SET_PIN and CLEAR_PIN set or remove the pinned value of this month (RECURRING_INCOME_PIN or
      RECURRING_INCOME_UNPIN).
    - CLEAR is only for a future month.
    The same value again is a no-op with no audit entry. An entry that changes a stored value needs an explanation,
    and its audit entry uses it. See `_check_end_month_rules` for the rules of the end month.
    """

    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        entries = parse_recurring_income_entries(body)
    except ValueError as e:
        return _response(400, str(e))
    changes = [entry.change for entry in entries]
    if any(isinstance(change, ClearRecurringIncome) for change in changes):
        return _response(400, "CLEAR is only for a future month; use /update")

    override_active, err = _resolve_override(event, body)
    if err:
        return err
    err = _check_year_month_editable(year_month, override_active, now)
    if err:
        return err

    _ensure_hydrated(now)

    if year_month > _year_month_of(now):
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "/replace is for dense months only; use /update for future months",
                    "yearMonth": year_month,
                }
            ),
        )

    store = RecurringIncomeDensifyAdapter(_PLANNED_INCOME_TABLE)
    carried = carry_map(store.scan_stored_values())
    pinned = carry_map(store.scan_pinned_values())
    err = _check_recurring_income_changes(changes, carried, year_month, override_active)
    if err:
        return err
    err = _check_end_month_rules(changes, carried, year_month, now, override_active)
    if err:
        return err

    with_value = sorted(key for (ym, key) in carried if ym == year_month)
    missing = sorted(set(with_value) - {change.planned_income_id for change in changes})
    if missing:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "body must include every recurring income with a value in this month",
                    "yearMonth": year_month,
                    "missingPlannedIncomeIds": missing,
                }
            ),
        )

    writes, without_explanation = _plan_recurring_income_writes(entries, year_month, carried, pinned)
    if without_explanation:
        return _missing_explanation_response("recurring", without_explanation)
    _apply_recurring_income_writes(writes, year_month, carried, pinned, user, override_active)

    return _json_response(200, json.dumps(_income_plan_response(year_month, now), default=_json_default))


def _post_income_update(event: dict[str, Any], year_month: str, user: dict[str, str], now: datetime) -> dict[str, Any]:
    """Change some recurring incomes of a future month.

    The same rules as the budget /update: the month must be EDITABLE and later than the current month. Body:
    `{recurring: [{action, plannedIncomeId?, recurringIncome?, explanation?}], override?}`. A recurring income left out
    of the body does not change. The override only lifts the rules of the end month (see `_check_end_month_rules`).
    - SET writes the month's own carried value (RECURRING_INCOME_UPDATE). With no `plannedIncomeId`, it creates a new
      recurring income from this month on (RECURRING_INCOME_CREATE).
    - CLEAR removes the month's own carried value, so that the month inherits again (RECURRING_INCOME_CLEAR).
    - SET_PIN and CLEAR_PIN set or remove the pinned value of this month (RECURRING_INCOME_PIN or
      RECURRING_INCOME_UNPIN).
    The same value again is a no-op with no audit entry. An entry that changes a stored value needs an explanation,
    and its audit entry uses it.

    Returns `{incomePlan: <the month, as GET /api/income>, warnings: {laterCarriedChanges, matchesInheritedValue}}`.
    """

    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        entries = parse_recurring_income_entries(body)
    except ValueError as e:
        return _response(400, str(e))
    changes = [entry.change for entry in entries]
    override_active, err = _resolve_override(event, body)
    if err:
        return err

    if year_month <= _year_month_of(now):
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "/update is for future months only; use /replace for current/grace/locked months",
                    "yearMonth": year_month,
                }
            ),
        )
    state = editability(year_month, now)
    if state != EditabilityState.EDITABLE:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": f"/update requires an editable future month; year-month is {state}",
                    "yearMonth": year_month,
                    "state": state,
                }
            ),
        )

    _ensure_hydrated(now)

    # Read the plan before any write, so that the warnings compare with the plan as it was.
    store = RecurringIncomeDensifyAdapter(_PLANNED_INCOME_TABLE)
    carried = carry_map(store.scan_stored_values())
    pinned = carry_map(store.scan_pinned_values())
    err = _check_recurring_income_changes(changes, carried, year_month, override_active)
    if err:
        return err
    err = _check_end_month_rules(changes, carried, year_month, now, override_active)
    if err:
        return err

    writes, without_explanation = _plan_recurring_income_writes(entries, year_month, carried, pinned)
    if without_explanation:
        return _missing_explanation_response("recurring", without_explanation)
    _apply_recurring_income_writes(writes, year_month, carried, pinned, user, override_active)

    # The inherited value comes from the months before this one, so the writes of this month do not change it.
    matches_inherited = sorted(
        {
            write.key
            for write in writes
            if write.action == AuditAction.RECURRING_INCOME_UPDATE
            and walk_back_for(carried, year_month, write.key) == write.after
        }
    )
    touched_ids = {write.key for write in writes if write.action == AuditAction.RECURRING_INCOME_CREATE} | {
        change.planned_income_id
        for change in changes
        if isinstance(change, SetRecurringIncome | ClearRecurringIncome) and change.planned_income_id is not None
    }

    # A later month with its own carried value keeps it, so a change in this month does not reach it. A later pinned
    # value does not stop a change.
    later_carried_changes = sorted(
        (
            {"plannedIncomeId": key, "yearMonth": ym}
            for ym, key, _ in RecurringIncomeDensifyAdapter(_PLANNED_INCOME_TABLE).scan_stored_values()
            if key in touched_ids and ym > year_month
        ),
        key=lambda p: (p["yearMonth"], p["plannedIncomeId"]),
    )

    return _json_response(
        200,
        json.dumps(
            {
                "incomePlan": _income_plan_response(year_month, now),
                "warnings": {
                    "laterCarriedChanges": later_carried_changes,
                    "matchesInheritedValue": matches_inherited,
                },
            },
            default=_json_default,
        ),
    )


def _write_recurring_income_audit(
    year_month: str,
    action: AuditAction,
    planned_income_id: str,
    income_source_id: str | None,
    before: RecurringIncome | None,
    after: RecurringIncome | None,
    explanation: str,
    user: dict[str, str],
    override_active: bool,
    field: str = "recurringIncome",
) -> None:
    """Write the audit entry of one change to a recurring income. A value of None is no value.

    `field` names the change: `recurringIncome` for the carried value, or `pinnedRecurringIncome`.
    """

    _AUDIT_LOG_TABLE.write_entry(
        effective_year_month=year_month,
        category_id=None,
        action=action,
        explanation=explanation,
        user=user,
        changes={
            field: {
                "before": before.to_item() if before is not None else None,
                "after": after.to_item() if after is not None else None,
            }
        },
        override=override_active,
        income_source_id=income_source_id,
        planned_income_id=planned_income_id,
    )


def _post_one_time(event: dict[str, Any], year_month: str, user: dict[str, str], now: datetime) -> dict[str, Any]:
    """Create, change, or delete a one-time income. One route does all three, from the body:

    - Create: `{label, incomeSourceId?, gross, deductions, explanation, override?}` (no `plannedIncomeId`)
    - Change: `{plannedIncomeId, label, incomeSourceId?, gross, deductions, explanation, override?}`
    - Delete: `{plannedIncomeId, delete: true, explanation, override?}`

    The month must be EDITABLE or GRACE, or LOCKED with the override. A future month is permitted. Each call makes one
    ONE_TIME_INCOME_CREATE, ONE_TIME_INCOME_UPDATE, or ONE_TIME_INCOME_DELETE entry. The entry holds the label, because
    the income can be deleted later.
    """

    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    try:
        explanation = parse_explanation(body.get("explanation"))
    except ValueError as e:
        return _response(400, str(e))
    if not explanation:
        return _response(400, "explanation is required")
    try:
        args = parse_one_time_income_args(body)
    except ValueError as e:
        return _response(400, str(e))

    override_active, err = _resolve_override(event, body)
    if err:
        return err
    err = _check_year_month_editable(year_month, override_active, now)
    if err:
        return err

    match args:
        case CreateOneTimeIncomeArgs():
            return _create_one_time_income(year_month, args, explanation, user, override_active)
        case UpdateOneTimeIncomeArgs():
            return _update_one_time_income(year_month, args, explanation, user, override_active)
        case DeleteOneTimeIncomeArgs():
            return _delete_one_time_income(year_month, args, explanation, user, override_active)
        case _:
            assert_never(args)


def _create_one_time_income(
    year_month: str, args: CreateOneTimeIncomeArgs, explanation: str, user: dict[str, str], override_active: bool
) -> dict[str, Any]:
    """Create a one-time income, and write a ONE_TIME_INCOME_CREATE audit entry."""

    err = _check_one_time_income_source(args.income, None, override_active)
    if err:
        return err
    item = _PLANNED_INCOME_TABLE.create_one_time_income(year_month, args.income)
    _write_one_time_income_audit(
        year_month,
        AuditAction.ONE_TIME_INCOME_CREATE,
        str(item["plannedIncomeId"]),
        before=None,
        after=args.income,
        explanation=explanation,
        user=user,
        override_active=override_active,
    )
    return _json_response(201, json.dumps(item, default=_json_default))


def _update_one_time_income(
    year_month: str, args: UpdateOneTimeIncomeArgs, explanation: str, user: dict[str, str], override_active: bool
) -> dict[str, Any]:
    """Change a one-time income, and write a ONE_TIME_INCOME_UPDATE audit entry."""

    stored = _PLANNED_INCOME_TABLE.get_planned_income(year_month, args.planned_income_id)
    if stored is None:
        return _response(404, "One-time income not found")
    before = parse_one_time_income(stored)
    err = _check_one_time_income_source(args.income, before.income_source_id, override_active)
    if err:
        return err
    item = _PLANNED_INCOME_TABLE.update_one_time_income(year_month, args.planned_income_id, args.income)
    _write_one_time_income_audit(
        year_month,
        AuditAction.ONE_TIME_INCOME_UPDATE,
        args.planned_income_id,
        before=before,
        after=args.income,
        explanation=explanation,
        user=user,
        override_active=override_active,
    )
    return _json_response(200, json.dumps(item, default=_json_default))


def _delete_one_time_income(
    year_month: str, args: DeleteOneTimeIncomeArgs, explanation: str, user: dict[str, str], override_active: bool
) -> dict[str, Any]:
    """Delete a one-time income, and write a ONE_TIME_INCOME_DELETE audit entry that keeps its value."""

    stored = _PLANNED_INCOME_TABLE.get_planned_income(year_month, args.planned_income_id)
    if stored is None:
        return _response(404, "One-time income not found")
    _PLANNED_INCOME_TABLE.delete_one_time_income(year_month, args.planned_income_id)
    _write_one_time_income_audit(
        year_month,
        AuditAction.ONE_TIME_INCOME_DELETE,
        args.planned_income_id,
        before=parse_one_time_income(stored),
        after=None,
        explanation=explanation,
        user=user,
        override_active=override_active,
    )
    return _json_response(200, json.dumps({"deleted": args.planned_income_id}, default=_json_default))


def _check_one_time_income_source(
    income: OneTimeIncome, previous_source_id: str | None, override_active: bool
) -> dict[str, Any] | None:
    """Return a 400 response if the one-time income names a bad income source, else None.

    See `_check_income_source` for the rules.
    """

    if income.income_source_id is None:
        return None
    err = _check_income_source(income.income_source_id, previous_source_id, override_active)
    return _response(400, err) if err else None


def _write_one_time_income_audit(
    year_month: str,
    action: AuditAction,
    planned_income_id: str,
    *,
    before: OneTimeIncome | None,
    after: OneTimeIncome | None,
    explanation: str,
    user: dict[str, str],
    override_active: bool,
) -> None:
    """Write the audit entry of one change to a one-time income."""

    source = after or before
    _AUDIT_LOG_TABLE.write_entry(
        effective_year_month=year_month,
        category_id=None,
        action=action,
        explanation=explanation,
        user=user,
        changes={
            "oneTimeIncome": {
                "before": before.to_item() if before is not None else None,
                "after": after.to_item() if after is not None else None,
            }
        },
        override=override_active,
        income_source_id=source.income_source_id if source is not None else None,
        planned_income_id=planned_income_id,
    )


# --- Transactions ---


def _get_transactions(event: dict[str, Any]) -> dict[str, Any]:
    month = (event.get("queryStringParameters") or {}).get("month", "")
    if not month or not YEAR_MONTH_PATTERN.match(month):
        return _response(400, "query parameter 'month' is required (YYYY-MM)")

    transactions = _TRANSACTIONS_TABLE.list_transactions_for_month(month)
    return _json_response(200, json.dumps(transactions, default=_json_default))


def _check_category(category_id: str | None, stored_category_id: str | None = None) -> dict[str, Any] | None:
    """Return a 400 response if `category_id` is set and names no category, or an inactive one. Else return None.

    A transaction can keep its stored category after that category is deactivated, so `stored_category_id` may be
    inactive. A new or a changed category must be active.
    """

    if category_id is None:
        return None
    category = _CATEGORY_TABLE.get_category_by_id(category_id)
    if category is None:
        return _response(400, f"categoryId '{category_id}' does not exist")
    if not category.get("active", True) and category_id != stored_category_id:
        return _response(400, f"categoryId '{category_id}' is deactivated")
    return None


def _check_account_exists(account_id: str | None) -> dict[str, Any] | None:
    """Return a 400 response if `account_id` is set and names no account. Else return None."""

    if account_id is not None and _ACCOUNT_TABLE.get_account_by_id(account_id) is None:
        return _response(400, f"accountId '{account_id}' does not exist")
    return None


def _post_transaction(event: dict[str, Any], now: datetime) -> dict[str, Any]:
    """Create one transaction. Its `transactionDate` must be a real date, as YYYY-MM-DD, and it sets the month."""

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    try:
        new = parse_create_transaction_args(body)
    except ValueError as e:
        return _response(400, str(e))
    err = _check_account_exists(new.account_id) or _check_category(new.classification.category_id)
    if err:
        return err

    override_active, err = _resolve_override(event, body)
    if err:
        return err
    err = _check_year_month_editable(new.year_month, override_active, now)
    if err:
        return err

    item = _TRANSACTIONS_TABLE.create_transaction(new)
    return _json_response(201, json.dumps(item, default=_json_default))


class RowIssue(StrEnum):
    """A problem with one CSV row that blocks the commit. The upload and the commit send the value."""

    MISSING_CATEGORY = "missing_category"
    LOCKED_MONTH = "locked_month"


def _validate_commit_rows(
    rows: list[tuple[Classification, str]],
    valid_category_ids: set[str],
    override_active: bool,
    now: datetime,
) -> list[dict[str, Any]]:
    """Return the issues of each row for /transactions/commit and /transactions/upload.

    Each row is `(classification, transactionDate)`. `valid_category_ids` holds the active categories. Each result is
    `{index, issues}`, and each issue is a RowIssue value. `missing_category` applies to a BUDGET_IMPACTING row with
    no category, and to each row with a category that does not exist or is deactivated. An override suppresses
    `locked_month`.
    """

    results: list[dict[str, Any]] = []
    for i, (classification, transaction_date) in enumerate(rows):
        issues: list[RowIssue] = []
        category_id = classification.category_id
        category_unknown = category_id is not None and category_id not in valid_category_ids
        if (classification.treatment == BudgetTreatment.BUDGET_IMPACTING and category_id is None) or category_unknown:
            issues.append(RowIssue.MISSING_CATEGORY)
        year_month = transaction_date[:7]
        if YEAR_MONTH_PATTERN.match(year_month):
            state = editability(year_month, now)
            if state == EditabilityState.LOCKED and not override_active:
                issues.append(RowIssue.LOCKED_MONTH)
        results.append({"index": i, "issues": issues})
    return results


def _post_transactions_commit(event: dict[str, Any], now: datetime) -> dict[str, Any]:
    """Save all rows of a CSV import, or none of them.

    The body is `{rows: [{transactionDate, description, amount, categoryId?, budgetTreatment?, accountId?, note?,
    fingerprint?}, ...], override?}`. Each `transactionDate` must be a real date, as YYYY-MM-DD. `categoryId` is
    necessary only for a BUDGET_IMPACTING row. Two rows must not have the same fingerprint. If any row has an issue,
    return a 409 with the issues of all rows, and save nothing. A row whose fingerprint is saved already is not saved
    again, and the response lists its index in `skippedDuplicates`.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    rows = body.get("rows")
    if not isinstance(rows, list) or not rows:
        return _response(400, "rows array is required and must be non-empty")

    override_active, err = _resolve_override(event, body)
    if err:
        return err

    new_rows: list[CreateTransactionArgs] = []
    seen_fingerprints: set[str] = set()
    for i, row in enumerate(rows):
        if not isinstance(row, dict):
            return _response(400, f"row {i}: must be an object")
        try:
            # A missing category is a row issue (see _validate_commit_rows), not an error.
            new = parse_create_transaction_args(row, require_category=False)
        except ValueError as e:
            return _response(400, f"row {i}: {e}")
        err = _check_account_exists(new.account_id)
        if err:
            return err
        if new.fingerprint is not None:
            if new.fingerprint in seen_fingerprints:
                return _response(400, f"row {i}: fingerprint '{new.fingerprint}' is on an earlier row")
            seen_fingerprints.add(new.fingerprint)
        new_rows.append(new)

    _ensure_hydrated(now)

    valid_category_ids = {c["categoryId"] for c in _CATEGORY_TABLE.get_active_categories()}
    validations = _validate_commit_rows(
        [(new.classification, new.transaction_date) for new in new_rows], valid_category_ids, override_active, now
    )
    invalid = [v for v in validations if v["issues"]]
    if invalid:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "commit aborted; one or more rows have validation issues",
                    "validations": validations,
                }
            ),
        )

    # Drop each row that the table holds already, by its fingerprint. A retry after a failure
    # then writes only the rows that are not there yet.
    existing_fingerprints = _existing_fingerprints({new.transaction_date[:7] for new in new_rows})
    skipped_duplicates = [i for i, new in enumerate(new_rows) if new.fingerprint in existing_fingerprints]
    to_create = [new for new in new_rows if new.fingerprint not in existing_fingerprints]
    created = _TRANSACTIONS_TABLE.batch_create_transaction(to_create) if to_create else []

    return _json_response(
        200,
        json.dumps(
            {"count": len(created), "transactions": created, "skippedDuplicates": skipped_duplicates},
            default=_json_default,
        ),
    )


def _saved_transactions(year_months: set[str]) -> list[dict[str, Any]]:
    """Return the saved transactions of the given months. A month that is not YYYY-MM is skipped."""

    result: list[dict[str, Any]] = []
    for year_month in sorted(year_months):
        if YEAR_MONTH_PATTERN.match(year_month):
            result.extend(_TRANSACTIONS_TABLE.list_transactions_for_month(year_month))
    return result


def _existing_fingerprints(year_months: set[str]) -> set[str]:
    """Return the fingerprints of the saved transactions in the given months."""

    return {str(t["fingerprint"]) for t in _saved_transactions(year_months) if isinstance(t.get("fingerprint"), str)}


def _months_around(rows: list[dict[str, Any]]) -> set[str]:
    """Return the month of each row, and the month before and after it. Each date is YYYY-MM-DD."""

    months: set[str] = set()
    for row in rows:
        year_month = str(row["transactionDate"])[:7]
        months.update({prev_year_month(year_month), year_month, next_year_month(year_month)})
    return months


def _post_transactions_upload(event: dict[str, Any], now: datetime) -> dict[str, Any]:
    """Read a CSV file of one account, and return its rows with a suggestion for each row. Save nothing.

    The body is `{csvData, accountId, flipSigns?}`. Each row gets its date as YYYY-MM-DD. A row with a date or an
    amount that the code cannot read is skipped. A file with no row left gets a 400 with the text `NO_ROWS_MESSAGE`.
    The fingerprint of a row uses the date text of the file, so it matches the rows of an earlier import.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    csv_data = body.get("csvData")
    if not isinstance(csv_data, str) or not csv_data:
        return _response(400, "csvData is required")
    flip_signs = body.get("flipSigns", False)
    if not isinstance(flip_signs, bool):
        return _response(400, "flipSigns must be a boolean")

    # Each upload belongs to one account, and the account needs a cash flow role. The role and the
    # direction of the money set the suggested budget treatment of each row.
    account_id = body.get("accountId")
    if not isinstance(account_id, str) or not account_id:
        return _response(400, "accountId is required")
    account = _ACCOUNT_TABLE.get_account_by_id(account_id)
    if account is None:
        return _response(400, f"accountId '{account_id}' does not exist")
    if get_cash_flow_role(account) not in (CashFlowRole.SPENDING, CashFlowRole.HOLDING):
        return _response(400, "only a SPENDING or HOLDING account can take an upload; see the Accounts page")

    # Parse CSV
    reader = csv.reader(io.StringIO(csv_data))
    rows = list(reader)
    if len(rows) < 2:
        return _response(400, NO_ROWS_MESSAGE)

    headers = rows[0]
    data_rows = rows[1:]

    # Step 1: the LLM finds which column is which. It gets the header row and a type for each
    # column, which the code finds locally. It gets no cell values.
    column_mapping = map_columns(headers, detect_column_types(headers, data_rows))

    date_col = column_mapping.get("date", "")
    desc_col = column_mapping.get("description", "")
    amount_col = column_mapping.get("amount", "")
    amount_invert = column_mapping.get("amount_invert", False) is True
    bank_col = column_mapping.get("bankCategory")

    if not date_col or not desc_col or not amount_col:
        return _response(400, "Could not identify required columns (date, description, amount)")

    # Validate column names exist in headers
    for col_name in (date_col, desc_col, amount_col):
        if col_name not in headers:
            return _response(400, f"Mapped column '{col_name}' not found in CSV headers")

    # Step 2: Extract transactions from CSV
    col_indices = {h: i for i, h in enumerate(headers)}
    date_idx = col_indices[date_col]
    desc_idx = col_indices[desc_col]
    amount_idx = col_indices[amount_col]
    # The bank's category column is optional. A name that is not a header is ignored.
    bank_idx = col_indices.get(bank_col) if isinstance(bank_col, str) else None

    parsed_transactions: list[dict[str, Any]] = []
    for row in data_rows:
        if len(row) <= max(date_idx, desc_idx, amount_idx):
            continue
        amount_float = parse_amount(row[amount_idx])
        transaction_date = parse_date(row[date_idx])
        if amount_float is None or transaction_date is None:
            continue
        bank_value = row[bank_idx].strip() if bank_idx is not None and bank_idx < len(row) else None
        parsed_transactions.append(
            {
                "transactionDate": transaction_date.isoformat(),
                "_fileDate": row[date_idx].strip(),
                "description": row[desc_idx].strip(),
                "amount": round(amount_float * 1_000_000),
                "_bankHint": bank_category_hint(bank_value),
            }
        )

    if not parsed_transactions:
        return _response(400, NO_ROWS_MESSAGE)

    # The app stores money out as positive. Three checks set the sign, in order: the LLM's
    # guess from the header names; a local check for a spending account, where most rows are
    # money out; and the user's "flip all signs" button on the review screen.
    amounts_after_llm = [-t["amount"] if amount_invert else t["amount"] for t in parsed_transactions]
    is_spending_account = get_cash_flow_role(account) == CashFlowRole.SPENDING
    locally_flipped = is_spending_account and spending_account_needs_flip(amounts_after_llm)
    user_flipped = flip_signs
    if amount_invert ^ locally_flipped ^ user_flipped:
        for transaction in parsed_transactions:
            transaction["amount"] = -transaction["amount"]

    # Step 3: the LLM gives a kind and a category to each unique description.
    categories = _CATEGORY_TABLE.get_active_categories()
    assignments = categorize_transactions([t["description"] for t in parsed_transactions], categories)
    for transaction, assignment in zip(parsed_transactions, assignments, strict=True):
        transaction["categoryId"] = assignment.get("categoryId") or ""
        transaction["categoryName"] = assignment.get("categoryName") or ""
        transaction["_kind"] = assignment.get("kind")

    # Load the saved transactions of each month of the upload, and of the month before and after
    # it. A transfer can cross the end of a month. The fingerprints mark each row that the table
    # holds already, such as from an earlier CSV with dates that overlap; the review screen leaves
    # those rows unselected. The pair match looks for the other side of a transfer.
    saved = _saved_transactions(_months_around(parsed_transactions))
    existing_fingerprints = {str(t["fingerprint"]) for t in saved if isinstance(t.get("fingerprint"), str)}

    # Step 4: suggest a budget treatment for each row, from the direction of the money.
    suggestions = suggest_budget_treatments(parsed_transactions, account, _ACCOUNT_TABLE.get_all_accounts(), saved)
    category_names = {str(c["categoryId"]): str(c["name"]) for c in categories}
    fingerprints = assign_fingerprints(
        [{**t, "transactionDate": t["_fileDate"]} for t in parsed_transactions], account_id
    )
    for transaction, row_fingerprint, suggestion in zip(parsed_transactions, fingerprints, suggestions, strict=True):
        transaction["accountId"] = account_id
        transaction["fingerprint"] = row_fingerprint
        transaction["duplicate"] = row_fingerprint in existing_fingerprints
        transaction["budgetTreatment"] = suggestion.budget_treatment
        transaction["categoryId"] = suggestion.category_id
        transaction["categoryName"] = category_names.get(suggestion.category_id, "")
        transaction["suggestedBy"] = suggestion.suggested_by
        transaction["pairWith"] = suggestion.pair_with
        transaction["review"] = suggestion.review

    # Per-row pre-validation surfaces missing_category / locked_month issues so the
    # review UI can render specific annotations without round-tripping through
    # /commit just to learn what's wrong. `review` reasons do not block the commit.
    valid_category_ids = {str(c["categoryId"]) for c in categories}
    classified = [
        (
            parse_classification(row.get("budgetTreatment"), row.get("categoryId"), require_category=False),
            str(row["transactionDate"]),
        )
        for row in parsed_transactions
    ]
    validations = _validate_commit_rows(classified, valid_category_ids, override_active=False, now=now)
    for validation, transaction in zip(validations, parsed_transactions, strict=True):
        validation["review"] = transaction.pop("review", [])
        # The kind and the bank hint are for the suggestion only. They do not go to the client.
        transaction.pop("_kind", None)
        transaction.pop("_bankHint", None)
        transaction.pop("_fileDate", None)

    return _json_response(
        200,
        json.dumps(
            {
                "accountId": account_id,
                "signCheck": {
                    "llmInverted": amount_invert,
                    "locallyFlipped": locally_flipped,
                    "userFlipped": user_flipped,
                },
                "columnMapping": column_mapping,
                "transactions": parsed_transactions,
                "validations": validations,
            },
            default=_json_default,
        ),
    )


def _put_transaction(event: dict[str, Any], now: datetime) -> dict[str, Any]:
    """Change a transaction. See `parse_update_transaction_args` for the fields.

    A new `transactionDate` moves the transaction to a new item, also in a different month. The old month and the new
    month must both be editable. The response is the new item.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    year_month = body.get("yearMonth", "")
    sort_id = body.get("sortId", "")
    if not isinstance(year_month, str) or not isinstance(sort_id, str) or not year_month or not sort_id:
        return _response(400, "yearMonth and sortId are required")
    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")

    override_active, err = _resolve_override(event, body)
    if err:
        return err
    err = _check_year_month_editable(year_month, override_active, now)
    if err:
        return err

    existing = _TRANSACTIONS_TABLE.get_transaction(year_month, sort_id)
    if existing is None:
        return _response(404, "Transaction not found")
    try:
        args = parse_update_transaction_args(body, existing)
    except ValueError as e:
        return _response(400, str(e))
    match args.account_id:
        case SetTo(value=account_id):
            err = _check_account_exists(account_id)
            if err:
                return err
        case Keep() | Remove():
            pass
    match args.category_id:
        case SetTo(value=category_id):
            err = _check_category(category_id, existing.get("categoryId"))
            if err:
                return err
        case Keep() | Remove():
            pass
    if args.changes_nothing():
        return _json_response(200, json.dumps(existing, default=_json_default))

    match args.transaction_date:
        case SetTo(value=transaction_date):
            err = _check_year_month_editable(transaction_date[:7], override_active, now)
            if err:
                return err
            moved = _TRANSACTIONS_TABLE.move_transaction(existing, args, transaction_date)
            if moved is None:
                return _response(404, "Transaction not found")
            return _json_response(200, json.dumps(moved, default=_json_default))
        case Keep():
            item = _TRANSACTIONS_TABLE.update_transaction(year_month, sort_id, args)
            return _json_response(200, json.dumps(item, default=_json_default))


def _delete_transaction(event: dict[str, Any], now: datetime) -> dict[str, Any]:
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    items = body.get("items")
    if not isinstance(items, list) or len(items) == 0:
        return _response(400, "'items' array is required")

    for item in items:
        if not isinstance(item, dict):
            return _response(400, "Each item must be an object with yearMonth and sortId")
        year_month, sort_id = item.get("yearMonth"), item.get("sortId")
        if not isinstance(year_month, str) or not isinstance(sort_id, str) or not sort_id:
            return _response(400, "Each item must have yearMonth and sortId")
        if not YEAR_MONTH_PATTERN.match(year_month):
            return _response(400, "Invalid month format, expected YYYY-MM")

    override_active, err = _resolve_override(event, body)
    if err:
        return err
    err = _check_year_months_editable(items, "yearMonth", override_active, now)
    if err:
        return err

    deleted = _TRANSACTIONS_TABLE.batch_delete_transaction(items)
    return _json_response(200, json.dumps({"deleted": deleted}))


# --- Summary ---


def _get_summary(event: dict[str, Any], now: datetime) -> dict[str, Any]:
    month = (event.get("queryStringParameters") or {}).get("month", "")
    if not month or not YEAR_MONTH_PATTERN.match(month):
        return _response(400, "query parameter 'month' is required (YYYY-MM)")

    _ensure_hydrated(now)

    result = compute_summary(_BUDGET_TABLE, _TRANSACTIONS_TABLE, _CATEGORY_TABLE, month, now)
    # Left to assign: the planned net income minus every budget target. It uses the same
    # category membership as `totals.budgeted`. No transaction changes it.
    planned = int(compute_income_plan(_PLANNED_INCOME_TABLE, _INCOME_SOURCE_TABLE, month, now)["plannedNetIncome"])
    result["income"] = {"plannedNetIncome": planned, "leftToAssign": planned - int(result["totals"]["budgeted"])}
    return _json_response(200, json.dumps(result, default=_json_default))


# --- Audit log ---


# The largest number of entries that one read of the audit log returns.
AUDIT_LOG_LIMIT_MAX = 200


def _get_audit_log(event: dict[str, Any]) -> dict[str, Any]:
    """Return the newest audit entries. The query `limit` is a whole number from 1 to AUDIT_LOG_LIMIT_MAX (10)."""

    limit_str = (event.get("queryStringParameters") or {}).get("limit", "10")
    if not limit_str.isdigit() or not 1 <= int(limit_str) <= AUDIT_LOG_LIMIT_MAX:
        return _response(400, f"limit must be a whole number from 1 to {AUDIT_LOG_LIMIT_MAX}")
    limit = int(limit_str)

    entries = _AUDIT_LOG_TABLE.read_recent_entries(limit)
    return _json_response(200, json.dumps(entries, default=_json_default))


# --- Household profile (net worth) ---


def _get_profiles() -> dict[str, Any]:
    return _json_response(200, json.dumps(_PROFILE_TABLE.list_profiles(), default=_json_default))


def _parse_birth_year_month(value: Any, now: datetime) -> str:
    """Return a birth month, as YYYY-MM. Raise ValueError if it is not a real month, or it is after this month."""

    birth_year_month = validate_birth_year_month(value)
    if birth_year_month > _year_month_of(now):
        raise ValueError("birthYearMonth must not be after the current month")
    return birth_year_month


def _check_person_name_free(name: str, person_id: str | None = None) -> dict[str, Any] | None:
    """Return a 400 response if another person has `name`, with no regard to case. Else return None."""

    for person in _PROFILE_TABLE.list_profiles():
        same = str(person.get("name", "")).strip().casefold() == name.casefold()
        if same and person["personId"] != person_id:
            return _response(400, f"Someone in the household already has the name '{name}'")
    return None


def _post_profile(event: dict[str, Any], now: datetime) -> dict[str, Any]:
    """Create a person. The body is `{name, birthYearMonth}`. The name must be free in the household."""

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    try:
        name = parse_name(body.get("name"), "name")
        birth_year_month = _parse_birth_year_month(body.get("birthYearMonth"), now)
    except ValueError as e:
        return _response(400, str(e))
    err = _check_person_name_free(name)
    if err:
        return err

    item = _PROFILE_TABLE.create_profile(name, birth_year_month)
    return _json_response(201, json.dumps(item, default=_json_default))


def _put_profile(event: dict[str, Any], profile_id: str, now: datetime) -> dict[str, Any]:
    """Change the name or the birth month of a person. The body is `{name?, birthYearMonth?}`."""

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    if "name" not in body and "birthYearMonth" not in body:
        return _response(400, "name and/or birthYearMonth is required")

    try:
        name = parse_name(body["name"], "name") if "name" in body else None
        birth_year_month = _parse_birth_year_month(body["birthYearMonth"], now) if "birthYearMonth" in body else None
    except ValueError as e:
        return _response(400, str(e))
    if name is not None:
        err = _check_person_name_free(name, profile_id)
        if err:
            return err

    item = _PROFILE_TABLE.update_profile(profile_id, name=name, birth_year_month=birth_year_month)
    if item is None:
        return _response(404, "Profile not found")
    return _json_response(200, json.dumps(item, default=_json_default))


def _delete_profile(profile_id: str) -> dict[str, Any]:
    """Delete a profile for ever.

    If an account still names the profile as an owner, return a 409 that lists those accounts.
    """

    if _PROFILE_TABLE.get_profile(profile_id) is None:
        return _response(404, "Profile not found")

    blocking = _ACCOUNT_TABLE.accounts_with_owner(profile_id)
    blocking_sources = _INCOME_SOURCE_TABLE.sources_with_owner(profile_id)
    if blocking or blocking_sources:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "Profile is the owner of one or more accounts or income sources; reassign them first",
                    "personId": profile_id,
                    "blockingAccounts": blocking,
                    "blockingIncomeSources": blocking_sources,
                }
            ),
        )

    _PROFILE_TABLE.delete_profile(profile_id)
    return _json_response(200, json.dumps({"personId": profile_id}))


# --- Accounts (net worth) ---


def _check_owners_exist(owners: list[str]) -> dict[str, Any] | None:
    """Return a 400 response if a personId is not a person in the household, else None."""

    for owner in owners:
        if _PROFILE_TABLE.get_profile(owner) is None:
            return _response(400, f"owner '{owner}' is not a person in the household")
    return None


def _get_accounts(event: dict[str, Any]) -> dict[str, Any]:
    include_inactive = (event.get("queryStringParameters") or {}).get("include_inactive", "")
    if include_inactive.lower() == "true":
        accounts = _ACCOUNT_TABLE.get_all_accounts()
    else:
        accounts = _ACCOUNT_TABLE.get_active_accounts()
    return _json_response(200, json.dumps(accounts, default=_json_default))


def _post_account(event: dict[str, Any]) -> dict[str, Any]:
    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    try:
        args = parse_create_account_args(body)
    except ValueError as e:
        return _response(400, str(e))
    err = _check_owners_exist(args.owners)
    if err:
        return err

    try:
        item = _ACCOUNT_TABLE.create_account(args)
    except ValueError as e:
        return _response(400, str(e))
    return _json_response(201, json.dumps(item, default=_json_default))


def _put_account(event: dict[str, Any], account_id: str, now: datetime) -> dict[str, Any]:
    """Change the given fields of an account.

    See `parse_update_account_args` for the editable fields. The type of an account cannot change. A change of the
    asset classes also changes `removedAssetClasses`: a class that the request takes out gets the current month, and a
    class that the request adds again loses its entry.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    existing = _ACCOUNT_TABLE.get_account_by_id(account_id)
    if existing is None:
        return _response(404, "Account not found")

    try:
        args = parse_update_account_args(body, existing)
    except ValueError as e:
        return _response(400, str(e))
    args = replace(
        args,
        removed_asset_classes=resolve_removed_asset_classes(existing, args.asset_classes, _year_month_of(now)),
    )
    match args.owners:
        case SetTo(value=owners):
            err = _check_owners_exist(owners)
            if err:
                return err
        case Keep():
            pass

    try:
        item = _ACCOUNT_TABLE.update_account(account_id, args)
    except ValueError as e:
        return _response(400, str(e))
    return _json_response(200, json.dumps(item, default=_json_default))


def _deactivate_account(account_id: str, now: datetime) -> dict[str, Any]:
    """Close an account. The current month in ET is the last month in which it counts."""

    item = _ACCOUNT_TABLE.deactivate(account_id, _year_month_of(now))
    if item is None:
        return _response(404, "Account not found")
    return _json_response(200, json.dumps(item, default=_json_default))


def _reactivate_account(account_id: str) -> dict[str, Any]:
    item = _ACCOUNT_TABLE.reactivate(account_id)
    if item is None:
        return _response(404, "Account not found")
    return _json_response(200, json.dumps(item, default=_json_default))


def _post_accounts_reorder(event: dict[str, Any]) -> dict[str, Any]:
    """Set the order of the accounts. The body is `{order: [accountId, ...]}`.

    The list must name each account once, active and inactive, and nothing else. A write for an unknown id would make
    a new item, so a bad list gets a 400 and changes nothing.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    order = body.get("order")
    if not isinstance(order, list) or not all(isinstance(a, str) for a in order):
        return _response(400, "'order' must be a list of accountId strings")
    known = [str(a["accountId"]) for a in _ACCOUNT_TABLE.get_all_accounts()]
    if len(order) != len(set(order)) or set(order) != set(known):
        return _response(400, "'order' must list each account once, active and inactive")
    _ACCOUNT_TABLE.reorder(order)
    return _json_response(200, json.dumps(_ACCOUNT_TABLE.get_all_accounts(), default=_json_default))


# --- Net worth snapshots ---


def _reject_future_or_malformed_month(year_month: str, now: datetime) -> dict[str, Any] | None:
    """Return a 400 response if `year_month` is not a real month as YYYY-MM, or is in the future. Else return None."""

    if not YEAR_MONTH_PATTERN.match(year_month):
        return _response(400, "Invalid month format, expected YYYY-MM")
    if year_month > _year_month_of(now):
        return _response(400, "Cannot record a net-worth snapshot for a future month")
    return None


def _get_networth_month(year_month: str, now: datetime) -> dict[str, Any]:
    """Return a month's snapshot rows with per-account prefill from the last prior value."""

    err = _reject_future_or_malformed_month(year_month, now)
    if err:
        return err

    accounts = _ACCOUNT_TABLE.get_all_accounts()
    month_rows = _NETWORTH_SNAPSHOT_TABLE.get_snapshot_for_month(year_month)
    prefill = compute_prefill(_NETWORTH_SNAPSHOT_TABLE.scan(), year_month)
    rows = build_month_view(accounts, month_rows, prefill)
    return _json_response(200, json.dumps({"yearMonth": year_month, "rows": rows}, default=_json_default))


# The largest value of one class: one trillion dollars, in millionths. DynamoDB cannot store a much larger number.
NETWORTH_VALUE_MAX = 10**18


def _post_networth_month(event: dict[str, Any], year_month: str, now: datetime) -> dict[str, Any]:
    """Merge the balance rows of one month.

    The body is `{rows: [{accountId, note?, classes: [{assetClass, value: number | null}, ...]}]}`. See
    `NetWorthSnapshotTable.upsert_snapshot_record` for the merge rules. The server refuses:

    - an unknown accountId, an account that is in two rows, and a class that is in one row two times;
    - a value for a class that the account does not hold, did not hold before, and has no value for in this month;
    - a new value for an inactive account in a month after its last month;
    - a value below 0 or above NETWORTH_VALUE_MAX, and a note longer than 1000 characters.
    """

    err = _reject_future_or_malformed_month(year_month, now)
    if err:
        return err

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")
    rows = body.get("rows")
    if not isinstance(rows, list):
        return _response(400, "rows array is required")

    accounts_by_id = {a["accountId"]: a for a in _ACCOUNT_TABLE.get_all_accounts()}
    stored_classes: dict[str, set[str]] | None = None

    def stored_for(account_id: str) -> set[str]:
        """Return the classes with a stored value in this month for one account. The first call reads the month."""

        nonlocal stored_classes
        if stored_classes is None:
            stored_classes = {
                str(r["accountId"]): set(r.get("byAssetClass") or {})
                for r in _NETWORTH_SNAPSHOT_TABLE.get_snapshot_for_month(year_month)
            }
        return stored_classes.get(account_id, set())

    unknown: list[str] = []
    seen_accounts: set[str] = set()
    upsert_rows: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict) or "accountId" not in row or "classes" not in row:
            return _response(400, "each row must have accountId and classes")
        account_id = row["accountId"]
        if not isinstance(account_id, str) or not account_id:
            return _response(400, "accountId must be a non-empty string")
        if account_id in seen_accounts:
            return _response(400, f"account {account_id} is in more than one row")
        seen_accounts.add(account_id)
        account = accounts_by_id.get(account_id)
        if account is None:
            unknown.append(account_id)
            continue

        note = row.get("note")
        if note is not None and not isinstance(note, str):
            return _response(400, f"note for account {account_id} must be a string or null")
        if isinstance(note, str) and len(note.strip()) > 1000:
            return _response(400, f"note for account {account_id} must be 1000 characters or fewer")

        # A class can have a value when the account holds it now, held it before, or has a value for it this month.
        held = set(account.get("assetClasses", [])) | set(account.get("removedAssetClasses") or {})
        last_month = account.get("deactivatedYearMonth")
        closed = not account.get("active", True) and isinstance(last_month, str) and year_month > last_month

        class_list = row["classes"]
        if not isinstance(class_list, list):
            return _response(400, f"classes for account {account_id} must be a list")
        classes: dict[str, Any] = {}
        for entry in class_list:
            if not isinstance(entry, dict) or "assetClass" not in entry or "value" not in entry:
                return _response(400, f"each class entry for account {account_id} must have assetClass and value")
            asset_class = entry["assetClass"]
            try:
                validate_asset_class(asset_class)
            except ValueError as e:
                return _response(400, str(e))
            if asset_class in classes:
                return _response(400, f"class {asset_class} is in the row of account {account_id} more than once")
            value = entry["value"]
            if value is None:
                classes[asset_class] = None  # clear this class
                continue
            if isinstance(value, bool) or not isinstance(value, int):
                return _response(400, f"value for {account_id}/{asset_class} must be an integer or null")
            if not 0 <= value <= NETWORTH_VALUE_MAX:
                return _response(400, f"value for {account_id}/{asset_class} must be from 0 to {NETWORTH_VALUE_MAX}")
            if asset_class not in held and asset_class not in stored_for(account_id):
                return _response(400, f"account {account_id} does not hold the class {asset_class}")
            # A value that this month stores already stays editable, so an old record can still change.
            if closed and asset_class not in stored_for(account_id):
                return _response(400, f"account {account_id} is inactive after {last_month}")
            classes[asset_class] = value

        upsert_row: dict[str, Any] = {"accountId": account_id, "classes": classes}
        if "note" in row:
            upsert_row["note"] = note
        upsert_rows.append(upsert_row)
    if unknown:
        return _json_response(
            400,
            json.dumps({"error": "unknown accountId(s) in rows", "unknownAccountIds": sorted(set(unknown))}),
        )

    _NETWORTH_SNAPSHOT_TABLE.upsert_snapshot_record(year_month, upsert_rows)
    # Return the same per-class shape as GET so the client sees a consistent view.
    month_rows = _NETWORTH_SNAPSHOT_TABLE.get_snapshot_for_month(year_month)
    prefill = compute_prefill(_NETWORTH_SNAPSHOT_TABLE.scan(), year_month)
    view = build_month_view(list(accounts_by_id.values()), month_rows, prefill)
    return _json_response(200, json.dumps({"yearMonth": year_month, "rows": view}, default=_json_default))


def _get_networth_history() -> dict[str, Any]:
    """Return the full Excel-style history: accounts, months, values, monthly totals."""

    accounts = _ACCOUNT_TABLE.get_all_accounts()
    all_rows = _NETWORTH_SNAPSHOT_TABLE.scan()
    return _json_response(200, json.dumps(build_history(accounts, all_rows), default=_json_default))


# --- Helpers ---


# --- The household note ---


def _note_view(item: dict[str, Any] | None) -> dict[str, Any]:
    """Return the note as the API sends it. Before the first save, the note is empty and has version 0."""

    if item is None:
        return {"body": "", "version": 0, "updatedAt": None, "updatedBy": None}
    return {
        "body": item["body"],
        "version": int(item["version"]),
        "updatedAt": item["updatedAt"],
        "updatedBy": item["updatedBy"],
    }


def _note_conflict(latest: dict[str, Any] | None) -> dict[str, Any]:
    """Return the 409 for a save from an old version. The body holds the newest note."""

    return _json_response(
        409,
        json.dumps(
            {"error": "Another person saved the note after you started to edit it", "note": _note_view(latest)},
            default=_json_default,
        ),
    )


def _note_author(event: dict[str, Any]) -> dict[str, str]:
    """Return the `sub` and the display name of the user who sends the request.

    The access token has no `given_name` claim, so the name comes from Cognito.
    """

    claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
    sub = claims.get("sub", "")
    username = claims.get("username") or claims.get("cognito:username") or sub
    fallback = claims.get("email") or username or "unknown"
    name = get_user_display_name(_USER_POOL_ID, username, fallback) if username else fallback
    return {"sub": sub, "name": name}


def _get_note() -> dict[str, Any]:
    return _json_response(200, json.dumps(_note_view(_NOTE_TABLE.get_latest()), default=_json_default))


def _put_note(event: dict[str, Any]) -> dict[str, Any]:
    """Save a new version of the note. The body is `{body, baseVersion}`.

    `baseVersion` is the version that the editor started from. If it is not the newest version, another person saved
    in the meantime: return a 409 with the newest note, and save nothing. The length counts Unicode code points, the
    same as the page. A body that is the same as the newest note gets a 400, because the page permits no such save.
    """

    body = _parse_json_body(event)
    if body is None:
        return _response(400, "Request body is required")

    text = body.get("body")
    base_version = body.get("baseVersion")
    if not isinstance(text, str):
        return _response(400, "body must be a string")
    if not isinstance(base_version, int) or isinstance(base_version, bool) or base_version < 0:
        return _response(400, "baseVersion must be an integer of 0 or more")
    if len(text) > NOTE_MAX_LENGTH:
        return _response(400, f"The note must have {NOTE_MAX_LENGTH} characters or fewer")

    latest = _NOTE_TABLE.get_latest()
    latest_version = int(latest["version"]) if latest is not None else 0
    if base_version != latest_version:
        return _note_conflict(latest)
    latest_body = latest["body"] if latest is not None else ""
    if text == latest_body:
        return _response(400, "The note did not change")

    try:
        item = _NOTE_TABLE.put_version(latest_version + 1, text, _note_author(event))
    except NoteVersionConflictError:
        return _note_conflict(_NOTE_TABLE.get_latest())
    return _json_response(200, json.dumps(_note_view(item), default=_json_default))


class _BadRequestError(Exception):
    """A request that the handler cannot read, such as a body that is not a JSON object. The handler returns a 400."""


def _parse_json_body(event: dict[str, Any]) -> dict[str, Any] | None:
    """Parse the JSON body of an API Gateway event. It decodes base64 when the body needs it.

    Return None for an empty body. Raise _BadRequestError for a body that is not a JSON object.
    """

    raw_body = event.get("body", "")
    if event.get("isBase64Encoded") and raw_body:
        raw_body = base64.b64decode(raw_body).decode("utf-8")
    if not raw_body:
        return None
    try:
        body = json.loads(raw_body)
    except json.JSONDecodeError:
        raise _BadRequestError("The request body is not valid JSON") from None
    if not isinstance(body, dict):
        raise _BadRequestError("The request body must be a JSON object")
    return body


def _extract_user(event: dict[str, Any]) -> dict[str, str]:
    """Return the `sub`, `email`, and `username` claims of the request, for the audit log.

    A missing claim becomes an empty string.
    """

    claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
    return {
        "sub": claims.get("sub", ""),
        "email": claims.get("email", ""),
        "username": claims.get("cognito:username", ""),
    }


def _resolve_override(event: dict[str, Any], body: dict[str, Any]) -> tuple[bool, dict[str, Any] | None]:
    """Read the `override` flag of the body. Return `(override_active, error_response)`.

    `override_active` is True only when the body asks for an override and the user is an admin. A request for an
    override from a user who is not an admin gets a 403 response.
    """

    requested = bool(body.get("override", False))
    if not requested:
        return (False, None)
    if not is_personal_finance_admin(event, _STAGE):
        return (False, _response(403, "Admin override requires personal-finance-admin group membership"))
    return (True, None)


def _check_year_month_editable(year_month: str, override_active: bool, now: datetime) -> dict[str, Any] | None:
    """Return a 409 response if the year-month is locked and there is no override, else None."""

    if override_active:
        return None
    state = editability(year_month, now)
    if state == EditabilityState.LOCKED:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "year-month is locked; admin override required to mutate",
                    "yearMonth": year_month,
                    "state": EditabilityState.LOCKED,
                }
            ),
        )
    return None


def _check_year_months_editable(
    items: list[dict[str, Any]],
    year_month_key: str,
    override_active: bool,
    now: datetime,
) -> dict[str, Any] | None:
    """Batch variant. Returns 409 listing every offending item if any is in a LOCKED month."""

    if override_active:
        return None
    offending: list[dict[str, Any]] = []
    for index, item in enumerate(items):
        ym = item.get(year_month_key)
        if not isinstance(ym, str) or not YEAR_MONTH_PATTERN.match(ym):
            continue
        if editability(ym, now) == EditabilityState.LOCKED:
            offending.append({"index": index, "yearMonth": ym})
    if offending:
        return _json_response(
            409,
            json.dumps(
                {
                    "error": "one or more items are in locked year-months; admin override required",
                    "items": offending,
                }
            ),
        )
    return None


def _json_default(obj: object) -> Any:
    """JSON serializer for types not serializable by default."""

    from decimal import Decimal

    if isinstance(obj, Decimal):
        if obj == int(obj):
            return int(obj)
        return float(obj)
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


def _json_response(status: int, body: str) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {**_SECURITY_HEADERS, "Content-Type": "application/json"},
        "body": body,
    }


def _response(status: int, message: str) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {**_SECURITY_HEADERS, "Content-Type": "text/plain"},
        "body": message,
    }

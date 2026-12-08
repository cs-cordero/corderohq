"""Empty every dev table of the personal finance app, then fill it with a sample household.

The sample household has used the app for some months, so that each page shows real-looking data:

- People: Anakin and Padme, and their twins Luke and Leia.
- Income: two jobs with paystub deductions, a small freelance income, and a one-time bonus last month.
- Budget: groups and categories with targets for each month of the history, a pinned amount this month, a future
  change next month, and one category that was deactivated last month.
- Transactions: each full past month of the history, and this month up to today.
- Accounts and net worth: bank, card, retirement, brokerage, 529, house, car, mortgage, and car loan, with a value
  for each month of the history up to last month. This month is not recorded yet.
- Audit log: a few budget and income changes.

The amounts come from a random generator with a fixed seed for each month, so two runs in the same month give the
same data. All months are relative to the month when the script runs, in ET.

This script writes only to the dev tables, and it needs `--confirm`:

    cd lambda
    uv run python scripts/reset_dev.py --confirm
"""

import argparse
import random
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

import boto3

from corderohq.accounts.types import (
    AccountType,
    AssetClass,
    ChosenClassAccount,
    CreateAccountArgs,
    FixedClassAccount,
    LoanAccount,
    LoanTerms,
    NewAccount,
)
from corderohq.aws.dynamodb import (
    AccountTable,
    AuditAction,
    BudgetAuditLogTable,
    BudgetTable,
    BudgetTargetAmounts,
    CategoryGroupTable,
    CategoryTable,
    IncomeSourceTable,
    NetWorthSnapshotTable,
    PlannedIncomeTable,
    ProfileTable,
    RecurringIncomeValues,
    TransactionsTable,
    new_recurring_income_id,
)
from corderohq.budget.densify import next_year_month, prev_year_month
from corderohq.budget.income import (
    CreateIncomeSourceArgs,
    Deduction,
    DeductionKind,
    OneTimeIncome,
    PayFrequency,
    RecurringIncome,
)
from corderohq.budget.transaction_args import CreateTransactionArgs
from corderohq.budget.treatment import BudgetTreatment, Classification

# Each table of the personal finance app. The suffix is always "-dev": this script never touches prod.
_DEV_TABLES = [
    "CategoryGroup-dev",
    "Category-dev",
    "Budget-dev",
    "BudgetAuditLog-dev",
    "Transactions-dev",
    "IncomeSource-dev",
    "PlannedIncome-dev",
    "Profile-dev",
    "Account-dev",
    "NetWorthSnapshot-dev",
]

# The budget month changes at midnight ET, the same as in the app.
_BUDGET_TZ = ZoneInfo("America/New_York")
# The full past months of budget, income, and transactions before the current month.
_BUDGET_HISTORY_MONTHS = 2
# The recorded months of net worth, up to last month.
_NET_WORTH_HISTORY_MONTHS = 6
# The user of the seeded audit entries.
_SEED_USER = {"sub": "seed-script", "email": "seed@example.com", "username": "seed"}

_M = 1_000_000  # one dollar, in millionths


def dollars(amount: float) -> int:
    """Return an amount in dollars as millionths of a dollar, rounded to the cent."""

    return round(amount * 100) * 10_000


def add_months(year_month: str, count: int) -> str:
    """Return the month `count` months after `year_month`. A negative count goes back."""

    for _ in range(abs(count)):
        year_month = next_year_month(year_month) if count > 0 else prev_year_month(year_month)
    return year_month


def days_in(year_month: str) -> int:
    """Return the number of days in a month."""

    year, month = int(year_month[:4]), int(year_month[5:7])
    following = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    return (following - date(year, month, 1)).days


# --- Step 1: empty the tables ---


def empty_table(table_name: str) -> int:
    """Delete every item of one table, and return the number of items."""

    table = boto3.resource("dynamodb").Table(table_name)
    key_names = [key["AttributeName"] for key in table.key_schema]
    scan_kwargs: dict[str, Any] = {
        "ProjectionExpression": ", ".join(f"#k{i}" for i in range(len(key_names))),
        "ExpressionAttributeNames": {f"#k{i}": name for i, name in enumerate(key_names)},
    }
    deleted = 0
    while True:
        response = table.scan(**scan_kwargs)
        with table.batch_writer() as batch:
            for item in response.get("Items", []):
                batch.delete_item(Key={name: item[name] for name in key_names})
                deleted += 1
        if "LastEvaluatedKey" not in response:
            return deleted
        scan_kwargs["ExclusiveStartKey"] = response["LastEvaluatedKey"]


# --- Step 2: the sample household ---


@dataclass(frozen=True)
class Tables:
    """The table wrappers of the app, for the dev tables."""

    groups: CategoryGroupTable
    categories: CategoryTable
    budget: BudgetTable
    audit: BudgetAuditLogTable
    transactions: TransactionsTable
    sources: IncomeSourceTable
    planned: PlannedIncomeTable
    profiles: ProfileTable
    accounts: AccountTable
    snapshots: NetWorthSnapshotTable


def make_tables() -> Tables:
    """Return the table wrappers of the app for the dev tables."""

    return Tables(
        groups=CategoryGroupTable("CategoryGroup-dev"),
        categories=CategoryTable("Category-dev"),
        budget=BudgetTable("Budget-dev"),
        audit=BudgetAuditLogTable("BudgetAuditLog-dev"),
        transactions=TransactionsTable("Transactions-dev"),
        sources=IncomeSourceTable("IncomeSource-dev"),
        planned=PlannedIncomeTable("PlannedIncome-dev"),
        profiles=ProfileTable("Profile-dev"),
        accounts=AccountTable("Account-dev"),
        snapshots=NetWorthSnapshotTable("NetWorthSnapshot-dev"),
    )


def seed_people(tables: Tables) -> dict[str, str]:
    """Make the four people of the household. Return their personIds by name."""

    people = {"Anakin": "1987-05", "Padme": "1988-11", "Luke": "2016-09", "Leia": "2016-09"}
    return {name: str(tables.profiles.create_profile(name, birth)["personId"]) for name, birth in people.items()}


def paycheck_deductions(
    gross: float, federal: float, state: float, others: list[tuple[str, DeductionKind, float]]
) -> tuple[Deduction, ...]:
    """Return the deductions of one paycheck: the taxes, and the other deductions."""

    deductions = [
        Deduction("Federal income tax", DeductionKind.TAX, dollars(federal)),
        Deduction("Social Security", DeductionKind.TAX, dollars(gross * 0.062)),
        Deduction("Medicare", DeductionKind.TAX, dollars(gross * 0.0145)),
        Deduction("State income tax", DeductionKind.TAX, dollars(state)),
    ]
    deductions += [Deduction(label, kind, dollars(amount)) for label, kind, amount in others]
    return tuple(deductions)


def net_of(income: RecurringIncome) -> int:
    """Return the net amount of one payment of a recurring income."""

    return income.gross - sum(d.amount for d in income.deductions)


@dataclass(frozen=True)
class Income:
    """What the transactions need from the income plan."""

    # The net amount of each month, as the app counts it.
    net_per_month: int
    # The deposits of each month: the description, the day of the month, and the amount in millionths.
    deposits: list[tuple[str, int, int]]


def seed_income(tables: Tables, people: dict[str, str], months: list[str]) -> Income:
    """Make the income sources, a recurring income for each, and a one-time bonus last month.

    Each recurring income has a row in each month of the history, as the densify of the app makes them.
    """

    anakin_job = tables.sources.create_income_source(CreateIncomeSourceArgs([people["Anakin"]], "Skywalker Freight"))
    padme_job = tables.sources.create_income_source(CreateIncomeSourceArgs([people["Padme"]], "Naboo Medical Group"))
    freelance = tables.sources.create_income_source(CreateIncomeSourceArgs([people["Padme"]], "Freelance design"))

    # About $58,000 a year, paid every two weeks.
    salary = RecurringIncome(
        str(anakin_job["incomeSourceId"]),
        "Salary",
        PayFrequency.BIWEEKLY,
        dollars(2230.77),
        paycheck_deductions(
            2230.77,
            federal=190.00,
            state=85.00,
            others=[
                ("401(k)", DeductionKind.PRETAX_SAVINGS, 111.54),
                ("Medical insurance", DeductionKind.PRETAX_BENEFIT, 95.00),
            ],
        ),
    )
    # About $30,000 a year, paid twice a month.
    clinic = RecurringIncome(
        str(padme_job["incomeSourceId"]),
        "Medical assistant pay",
        PayFrequency.SEMIMONTHLY,
        dollars(1250.00),
        paycheck_deductions(
            1250.00,
            federal=60.00,
            state=35.00,
            others=[("Roth 401(k)", DeductionKind.POSTTAX_SAVINGS, 50.00)],
        ),
    )
    design = RecurringIncome(
        str(freelance["incomeSourceId"]), "Design clients", PayFrequency.MONTHLY, dollars(300.00), ()
    )
    incomes = [salary, clinic, design]

    ids = [new_recurring_income_id() for _ in incomes]
    for month in months:
        for planned_income_id, income in zip(ids, incomes, strict=True):
            tables.planned.put_recurring_income(month, planned_income_id, RecurringIncomeValues(carried=income))

    bonus = OneTimeIncome(
        "Annual bonus",
        str(anakin_job["incomeSourceId"]),
        dollars(1500.00),
        (Deduction("Federal income tax", DeductionKind.TAX, dollars(330.00)),),
    )
    tables.planned.create_one_time_income(months[-2], bonus)

    for planned_income_id, income in zip(ids, incomes, strict=True):
        tables.audit.write_entry(
            effective_year_month=months[0],
            category_id=None,
            action=AuditAction.RECURRING_INCOME_CREATE,
            explanation="Set up from the latest paystub",
            user=_SEED_USER,
            changes={"recurringIncome": {"before": None, "after": income.to_item()}},
            income_source_id=income.income_source_id,
            planned_income_id=planned_income_id,
        )

    deposits = [
        ("SKYWALKER FREIGHT PAYROLL", 6, net_of(salary)),
        ("SKYWALKER FREIGHT PAYROLL", 20, net_of(salary)),
        ("NABOO MEDICAL PAYROLL", 15, net_of(clinic)),
        ("NABOO MEDICAL PAYROLL", 28, net_of(clinic)),
        ("DESIGN CLIENT PAYMENT", 18, net_of(design)),
    ]
    net_per_month = sum(net_of(income) * income.frequency.times_per_month for income in incomes)
    return Income(net_per_month=net_per_month, deposits=deposits)


# The groups and the categories, with the monthly target of each category in dollars. The savings target is
# calculated, so that the left to assign of the current month is $0.
_SAVINGS = "Emergency fund"
_BUDGET: dict[str, dict[str, float]] = {
    "Housing": {"Mortgage": 1650, "Utilities": 230, "Internet & phone": 140},
    "Transportation": {"Car payment": 385, "Gas": 220, "Car insurance": 165, "Car maintenance": 60},
    "Food": {"Groceries": 750, "Restaurants": 250},
    "Family & personal": {
        "Kids' activities": 150,
        "Health & pharmacy": 80,
        "Clothing": 100,
        "Subscriptions": 55,
        "Fun money": 150,
    },
    "Goals & giving": {"Gifts & giving": 75, "Travel fund": 200, _SAVINGS: 0},
}
# A category that the household stopped using last month: its group, its name, and its target in dollars.
_DEACTIVATED = ("Family & personal", "Gym membership", 40)


def seed_budget(tables: Tables, months: list[str], net_income: int) -> dict[str, str]:
    """Make the groups and the categories, and the budget targets of each month. Return the categoryIds by name."""

    current = months[-1]
    targets = {name: dollars(amount) for group in _BUDGET.values() for name, amount in group.items()}
    # The savings target takes the rest of the net income, so the left to assign of the current month is $0.
    targets[_SAVINGS] = net_income - sum(targets.values())

    category_ids: dict[str, str] = {}
    for group_name, categories in _BUDGET.items():
        group_id = str(tables.groups.create_category_group(group_name)["groupId"])
        for name in categories:
            category_ids[name] = str(tables.categories.create_category(name, group_id)["categoryId"])
        if group_name == _DEACTIVATED[0]:
            gym = tables.categories.create_category(_DEACTIVATED[1], group_id)
            category_ids[_DEACTIVATED[1]] = str(gym["categoryId"])

    # Groceries went up last month. Before that month, the target was $50 lower, and the savings $50 higher.
    groceries_change = months[-2]
    for month in months:
        month_targets = dict(targets)
        if month < groceries_change:
            month_targets["Groceries"] -= dollars(50)
            month_targets[_SAVINGS] += dollars(50)
        # The gym has a target until the month of its deactivation. The savings target pays for it.
        if month <= months[-2]:
            month_targets[_DEACTIVATED[1]] = dollars(_DEACTIVATED[2])
            month_targets[_SAVINGS] -= dollars(_DEACTIVATED[2])
        amounts = {category_ids[name]: BudgetTargetAmounts(carried_amount=v) for name, v in month_targets.items()}
        tables.budget.set_all_budget_targets(month, amounts)
    tables.categories.deactivate(category_ids[_DEACTIVATED[1]], months[-2])

    # This month only: two birthdays, paid from the travel fund. These are pinned amounts.
    tables.budget.set_all_budget_targets(
        current,
        {
            category_ids["Gifts & giving"]: BudgetTargetAmounts(
                carried_amount=targets["Gifts & giving"], pinned_amount=dollars(200)
            ),
            category_ids["Travel fund"]: BudgetTargetAmounts(
                carried_amount=targets["Travel fund"], pinned_amount=dollars(75)
            ),
        },
    )

    # From next month on, the restaurants target goes down. A future month stores only its own values.
    tables.budget.set_all_budget_targets(
        next_year_month(current), {category_ids["Restaurants"]: BudgetTargetAmounts(carried_amount=dollars(200))}
    )

    audit = [
        (groceries_change, "Groceries", AuditAction.UPDATE, "carriedAmount", 700, 750, "Prices went up"),
        (current, "Gifts & giving", AuditAction.PIN, "pinnedAmount", None, 200, "Two birthdays this month"),
        (current, "Travel fund", AuditAction.PIN, "pinnedAmount", None, 75, "Pays for the extra gifts"),
        (next_year_month(current), "Restaurants", AuditAction.UPDATE, "carriedAmount", 250, 200, "Eat out less"),
    ]
    for month, name, action, field, before, after, explanation in audit:
        tables.audit.write_entry(
            effective_year_month=month,
            category_id=category_ids[name],
            action=action,
            explanation=explanation,
            user=_SEED_USER,
            changes={field: {"before": None if before is None else dollars(before), "after": dollars(after)}},
        )
    return category_ids


def seed_accounts(tables: Tables, people: dict[str, str]) -> dict[str, dict[str, Any]]:
    """Make the accounts of the household. Return the stored items by a short key."""

    anakin, padme = people["Anakin"], people["Padme"]
    joint = [anakin, padme]
    plans: list[tuple[str, str, list[str], NewAccount, bool]] = [
        ("checking", "Everyday checking", joint, FixedClassAccount(AccountType.CHECKING), False),
        ("card", "Rewards card", joint, FixedClassAccount(AccountType.CREDIT_CARD), False),
        ("savings", "High-yield savings", joint, FixedClassAccount(AccountType.SAVINGS), False),
        (
            "401k",
            "Skywalker Freight 401(k)",
            [anakin],
            ChosenClassAccount(AccountType.RETIREMENT_401K, [AssetClass.TARGET_DATE], 2055),
            False,
        ),
        (
            "roth",
            "Roth IRA",
            [padme],
            ChosenClassAccount(AccountType.ROTH_IRA, [AssetClass.US_EQUITY_LARGE_CAP, AssetClass.INTL_EQUITY], None),
            False,
        ),
        (
            "brokerage",
            "Joint brokerage",
            joint,
            ChosenClassAccount(
                AccountType.BROKERAGE,
                [AssetClass.US_EQUITY_LARGE_CAP, AssetClass.US_EQUITY_SMALL_CAP, AssetClass.BONDS, AssetClass.CASH],
                None,
            ),
            False,
        ),
        (
            "529",
            "Luke & Leia's 529",
            joint,
            ChosenClassAccount(AccountType.PLAN_529, [AssetClass.TARGET_DATE], 2035),
            False,
        ),
        # The grandparents own this one. The household follows it, but it does not count in the net worth.
        (
            "grandparents",
            "Grandparents' 529 for the twins",
            joint,
            ChosenClassAccount(AccountType.PLAN_529, [AssetClass.TARGET_DATE], 2035),
            True,
        ),
        ("house", "Lake Country house", joint, FixedClassAccount(AccountType.REAL_ESTATE), False),
        ("car", "Family car", joint, FixedClassAccount(AccountType.VEHICLE), False),
        (
            "mortgage",
            "Lake Country mortgage",
            joint,
            LoanAccount(AccountType.MORTGAGE, LoanTerms(0.0625, dollars(1650), "2052-08")),
            False,
        ),
        (
            "carloan",
            "Car loan",
            joint,
            LoanAccount(AccountType.OTHER_LIABILITY, LoanTerms(0.069, dollars(385), "2028-11")),
            False,
        ),
        ("oldchecking", "Old credit union checking", [anakin], FixedClassAccount(AccountType.CHECKING), False),
    ]
    accounts: dict[str, dict[str, Any]] = {}
    for key, name, owners, account, excluded in plans:
        args = CreateAccountArgs(
            name=name, owners=owners, excluded_from_net_worth=excluded, notes=None, account=account
        )
        accounts[key] = tables.accounts.create_account(args)
    return accounts


# The value of each account in the first month of the net worth history, and its change in each later month, in
# dollars. A list holds one value for each class of the account, in the order of its classes.
_START_VALUES: dict[str, tuple[list[float], list[float]]] = {
    "checking": ([3900], [0]),
    "card": ([1850], [0]),
    "savings": ([11200], [760]),
    "401k": ([61000], [930]),
    "roth": ([14200, 4300], [210, 60]),
    "brokerage": ([9800, 2600, 3100, 1500], [120, 30, 15, 0]),
    "529": ([8400], [180]),
    "grandparents": ([22500], [260]),
    "house": ([365000], [450]),
    "car": ([19400], [-210]),
    "mortgage": ([281500], [-385]),
    "carloan": ([13600], [-310]),
    "oldchecking": ([620], [0]),
}
# The accounts whose value moves with the markets each month.
_MARKET_ACCOUNTS = {"401k", "roth", "brokerage", "529", "grandparents"}


def seed_net_worth(tables: Tables, accounts: dict[str, dict[str, Any]], months: list[str]) -> None:
    """Record the value of each account in each month. The old checking account closes in the third month."""

    closed_in = months[2]
    for index, month in enumerate(months):
        rng = random.Random(f"net-worth-{month}")
        rows: list[dict[str, Any]] = []
        for key, (start, change) in _START_VALUES.items():
            if key == "oldchecking" and month > closed_in:
                continue
            account = accounts[key]
            values: dict[str, int] = {}
            for class_index, asset_class in enumerate(account["assetClasses"]):
                value = start[class_index] + change[class_index] * index
                if key in _MARKET_ACCOUNTS:
                    value *= 1 + rng.uniform(-0.025, 0.035)
                elif key in ("checking", "card"):
                    value += rng.uniform(-600, 600)
                values[str(asset_class)] = dollars(max(value, 0))
            row: dict[str, Any] = {"accountId": str(account["accountId"]), "classes": values}
            if key == "brokerage" and index == len(months) - 3:
                row["note"] = "Rebalanced toward bonds"
            rows.append(row)
        tables.snapshots.upsert_snapshot_record(month, rows)
    tables.accounts.deactivate(str(accounts["oldchecking"]["accountId"]), closed_in)


@dataclass(frozen=True)
class Purchase:
    """A kind of transaction that comes each month. Money out is positive."""

    description: str
    category: str | None
    account: str
    low: float
    high: float
    count: int = 1
    # The day of the month, or None for random days.
    day: int | None = None


_PURCHASES = [
    Purchase("LAKE COUNTRY MORTGAGE PAYMENT", "Mortgage", "checking", 1650, 1650, day=1),
    Purchase("CITY POWER & LIGHT", "Utilities", "checking", 105, 150, day=8),
    Purchase("METRO WATER DEPT", "Utilities", "checking", 48, 62, day=12),
    Purchase("GAS COMPANY", "Utilities", "checking", 32, 58, day=16),
    Purchase("FIBERNET INTERNET", "Internet & phone", "card", 70, 70, day=5),
    Purchase("MOBILE WIRELESS", "Internet & phone", "card", 72, 72, day=18),
    Purchase("AUTO LOAN PAYMENT", "Car payment", "checking", 385, 385, day=20),
    Purchase("FUEL STOP", "Gas", "card", 34, 62, count=4),
    Purchase("SAFE DRIVE INSURANCE", "Car insurance", "card", 165, 165, day=15),
    Purchase("QUICK LUBE", "Car maintenance", "card", 55, 85, day=22),
    Purchase("FRESH MARKET", "Groceries", "card", 55, 140, count=7),
    Purchase("WAREHOUSE CLUB", "Groceries", "card", 120, 190),
    Purchase("CORNER BISTRO", "Restaurants", "card", 22, 75, count=4),
    Purchase("PIZZA PLACE", "Restaurants", "card", 28, 45, count=2),
    Purchase("YOUTH SOCCER LEAGUE", "Kids' activities", "card", 75, 75, day=3),
    Purchase("MUSIC LESSONS", "Kids' activities", "card", 80, 80, day=10),
    Purchase("PHARMACY", "Health & pharmacy", "card", 12, 45, count=2),
    Purchase("KIDS CLOTHING CO", "Clothing", "card", 30, 85),
    Purchase("STREAMING SVC", "Subscriptions", "card", 15.49, 15.49, day=7),
    Purchase("MUSIC STREAMING", "Subscriptions", "card", 10.99, 10.99, day=14),
    Purchase("CLOUD STORAGE", "Subscriptions", "card", 2.99, 2.99, day=21),
    Purchase("BOOKSTORE", "Fun money", "card", 15, 40),
    Purchase("MOVIE THEATER", "Fun money", "card", 35, 60),
    Purchase("CRAFT STORE", "Fun money", "card", 20, 45),
    Purchase("GIFT SHOP", "Gifts & giving", "card", 25, 60),
    Purchase("CHARITY DONATION", "Gifts & giving", "checking", 25, 25, day=25),
]


def transaction(
    month: str,
    day: int,
    description: str,
    amount: int,
    treatment: BudgetTreatment,
    category_id: str | None,
    account_id: str,
    note: str | None = None,
) -> CreateTransactionArgs:
    """Return one transaction. `amount` is in millionths of a dollar, and money out is positive."""

    return CreateTransactionArgs(
        year_month=month,
        transaction_date=f"{month}-{day:02d}",
        description=description,
        amount=amount,
        classification=Classification(treatment, category_id),
        account_id=account_id,
        note=note,
    )


def month_transactions(
    month: str,
    last: int,
    income: Income,
    category_ids: dict[str, str],
    account_ids: dict[str, str],
) -> list[CreateTransactionArgs]:
    """Return the transactions of one month, from day 1 to day `last`."""

    rng = random.Random(f"transactions-{month}")
    days = days_in(month)
    budget, skip = BudgetTreatment.BUDGET_IMPACTING, BudgetTreatment.SKIP
    rows: list[CreateTransactionArgs] = []
    for purchase in _PURCHASES:
        for _ in range(purchase.count):
            day = purchase.day if purchase.day is not None else rng.randint(1, days)
            amount = dollars(rng.uniform(purchase.low, purchase.high))
            category_id = category_ids[purchase.category] if purchase.category else None
            account_id = account_ids[purchase.account]
            rows.append(transaction(month, day, purchase.description, amount, budget, category_id, account_id))

    # The paychecks and the freelance income. The income plan counts them, so the budget skips them.
    for description, day, net in income.deposits:
        rows.append(transaction(month, day, description, -net, skip, None, account_ids["checking"]))
    # The two sides of each transfer. The budget skips them.
    rows.append(transaction(month, 21, "TRANSFER TO SAVINGS", dollars(760), skip, None, account_ids["checking"]))
    card_payment = dollars(rng.uniform(2100, 2600))
    rows.append(transaction(month, 24, "CARD PAYMENT", card_payment, skip, None, account_ids["checking"]))
    rows.append(transaction(month, 24, "PAYMENT THANK YOU", -card_payment, skip, None, account_ids["card"]))

    return [row for row in rows if int(row.transaction_date[8:10]) <= last]


def seed_transactions(
    tables: Tables,
    income: Income,
    category_ids: dict[str, str],
    accounts: dict[str, dict[str, Any]],
    months: list[str],
    today: date,
) -> int:
    """Make the transactions of each month. The current month stops at today. Return the number of transactions."""

    account_ids = {key: str(account["accountId"]) for key, account in accounts.items()}
    rows: list[CreateTransactionArgs] = []
    for month in months:
        last = today.day if month == months[-1] else days_in(month)
        rows += month_transactions(month, last, income, category_ids, account_ids)

    # Last month also has a work trip that the employer pays back, a return of clothes, and the bonus.
    last_month = months[-2]
    off_budget, budget, skip = BudgetTreatment.OFF_BUDGET, BudgetTreatment.BUDGET_IMPACTING, BudgetTreatment.SKIP
    card, checking = account_ids["card"], account_ids["checking"]
    rows += [
        transaction(last_month, 9, "HOTEL CONFERENCE CENTER", dollars(212.40), off_budget, None, card, "Work trip"),
        transaction(last_month, 9, "RIDESHARE", dollars(38.75), off_budget, None, card, "Work trip"),
        transaction(last_month, 17, "KIDS CLOTHING CO RETURN", -dollars(27.50), budget, category_ids["Clothing"], card),
        transaction(last_month, 26, "SKYWALKER FREIGHT BONUS", -dollars(1170.00), skip, None, checking),
    ]
    tables.transactions.batch_create_transaction(rows)
    return len(rows)


def main() -> None:
    """Empty the dev tables, then write the sample household."""

    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--confirm", action="store_true", help="delete and replace all dev data")
    args = parser.parse_args()
    if not args.confirm:
        print("This deletes ALL items from the dev tables of the personal finance app, and writes sample data.")
        print("Run it again with --confirm to proceed.")
        raise SystemExit(1)

    now = datetime.now(tz=_BUDGET_TZ)
    current = f"{now.year:04d}-{now.month:02d}"
    budget_months = [add_months(current, -n) for n in range(_BUDGET_HISTORY_MONTHS, -1, -1)]
    net_worth_months = [add_months(current, -n) for n in range(_NET_WORTH_HISTORY_MONTHS, 0, -1)]

    print("Emptying the dev tables...")
    for table_name in _DEV_TABLES:
        print(f"  {table_name}: deleted {empty_table(table_name)} items")

    print(f"\nWriting the sample household, with budget months {budget_months[0]} to {current}...")
    tables = make_tables()
    people = seed_people(tables)
    income = seed_income(tables, people, budget_months)
    category_ids = seed_budget(tables, budget_months, income.net_per_month)
    accounts = seed_accounts(tables, people)
    seed_net_worth(tables, accounts, net_worth_months)
    count = seed_transactions(tables, income, category_ids, accounts, budget_months, now.date())
    print(f"  {len(people)} people, {len(accounts)} accounts, {len(category_ids)} categories, {count} transactions")
    print(f"  Net income of a month: ${income.net_per_month / _M:,.2f}")
    print("Done.")


if __name__ == "__main__":
    main()

# Architecture - Personal Finance App

## What This Project Does

A finance tool for the family. It has two features today: a monthly household budget, and a net
worth record.

For the budget, a user signs in and sets a target for each category in a month. The user then
uploads a CSV export from a bank or a credit card, and the app fills in the transactions. The user
can then compare the actual amounts against the budget. The app records each budget change in an
audit log, and each change needs an explanation.

The budget also has an **income plan**. Each month holds its **planned incomes**: the recurring
incomes that carry forward, such as a salary or the rent of a property, and the one-time incomes,
such as a bonus. Each one has a gross amount and deductions, and the app calculates the net amount.
An **income source**, such as a job or a landlord business, is who pays it. The top line of the
budget is **left to assign**: the planned net income minus the budget targets. The goal is `$0`, so
every dollar of net amount has a job. See **Income Plan and Left to Assign**.

Each transaction has a **budget treatment**: Budget (a normal expense), Off-budget (such as work travel
that an employer pays back), or Skip (such as a paycheck or a transfer). Only Budget rows are
actuals. See **Budget Treatments**.

For a CSV import, the user chooses the account of the file. An LLM finds the columns from the
header names, and gives a kind and a category to each unique description. The app then suggests a
budget treatment from the direction of the money. See **LLM-Driven CSV Import**.

Each new feature goes in this same app, in a folder of its own.

A budget target and a transaction are permitted only in an **editable year-month**. That means the
current month, the previous month while its 7-day grace period continues, and the next 12 months.
A locked year-month is read-only by default. An **admin override** lets a privileged user change
one. The audit log records a budget-target change made through the override. It does not record a
transaction change — see **Audit scope**.

## Project Layout

```
web/                     One npm workspace for every web app
    shared/src/          @corderohq/shared: the code that every app uses
        pages/       The sign-in page, the sign-in callback, RequireAuth, and ConfigError
        shell/       The shell of every app: the sidebar, the phone drawer, the app switcher, and the theme toggle
        ui/          The UI kit: components with no domain knowledge
        components/  PageHeader, SaveBar, and LeaveDialog
        hooks/       useAsyncData, useDraftMap, useLeaveGuard, and useSavedFlash
        styles/      The tokens, the base styles, the fonts, and the type and table styles
        auth.ts      The sign-in through /api/auth/*, the tokens in memory, and the passkey registration
        config.ts    config.json
        apps.ts      The apps of CorderoHQ, and the rule of the app switcher
        validate.ts  The checks that the API parsers use
        theme.ts     The light and dark theme
    personal-finance/    React + TypeScript frontend (Vite)
        src/
            features/    The pages, one folder for each page
            app/         The finance shell (the links and the dev tools) and the routes
            ui/          The month picker
            components/  Components that know the finance domain
            api.ts       Typed API client
            ...
lambda/src/corderohq/
    personal_finance_handler.py  Lambda entrypoint + HTTP routing
    scheduled_densify.py   Lambda that the monthly schedule calls (see Densification)
    budget/csv_import/     The CSV import; __init__.py exports every name
        llm.py             The two LLM calls: the column mapping and the categorization
        local_checks.py    Column types, dates, amounts and their sign, the bank category
        fingerprints.py    The fingerprint of each row, to find a row that was saved before
        directions.py      The direction table: a suggested budget treatment for each CSV row
    budget/treatment.py    The Budget-impacting / Off-budget / Skip rules of a transaction
    budget/transaction_args.py
                           The checks of a new or changed transaction, at the API boundary
    budget/income.py       The planned income types, their rules, and the checks of each request
    budget/densify.py      Densify step and future-month walk-back, for any DenseSparseStore
    budget/editability.py  The editability state function
    budget/auth.py         Admin group check
    accounts/              Account types, the type rules, and the checks of a create request;
                           the budget and the net worth record both use them
    networth/              Profile keys and the snapshot logic of the net worth record
    aws/dynamodb/          One file for each DynamoDB table; __init__.py exports every name
        util.py            The shared boto3 resource, the budget time zone, and the paging helpers:
                           scan_all_items() and query_all_items() return every page
        summary.py         compute_summary()
        income_summary.py  compute_income_plan()
        budget.py, budget_audit_log.py, category.py, category_group.py, transactions.py,
        income_source.py, planned_income.py, profile.py, account.py, net_worth_snapshot.py
                           One file for each table; the file name matches the table name
infra/lib/
    personal-finance-dynamodb-stack.ts   DynamoDB tables
    personal-finance-web-stack.ts        Lambda, API Gateway, CloudFront
    platform-auth-stack.ts               The Cognito client and the groups of each stage
```

## Infrastructure Overview

Two CDK stacks hold this app. They build on `DnsStack`, which holds the single `corderohq.com`
hosted zone, on the shared `PlatformStack`, which holds the TLS certificate, the Cognito user pool,
and the `corderohq-alerts` SNS topic, and on `Platform-{stage}-AuthStack`, which holds the Cognito
client and the groups of the stage.

Both prod Lambda functions have a CloudWatch alarm on the `Errors` metric, and each alarm
publishes to that shared topic. The dev stage has no alarm, because a dev failure is normal
during development. See "Failure notifications" in `hsa-architecture.md` for the reason that
these alarms exist.

### PersonalFinanceDynamoDbStack

This stack owns the DynamoDB tables. It stays separate from the web stack, so that a deploy of the
app puts no data at risk. Every table bills for each request, and every table has point-in-time
recovery. The removal policy is `RETAIN` in prod, and `DESTROY` in dev.

### Platform-{stage}-AuthStack

Every site of a stage uses one Cognito app client, `corderohq-web-{stage}`, with no client secret.
The client permits `USER_AUTH` for the passkey sign-in, `USER_PASSWORD_AUTH` for the password
sign-in, and the authorization-code flow with PKCE for the hosted page. Its OAuth scopes include
`aws.cognito.signin.user.admin`, so that a token from the hosted page can register a passkey. Its
callback URLs list every site of the stage, and on dev the localhost ports.

The stack also makes the Cognito groups of the stage. `all-access-{stage}` opens every app of the
stage. The API refuses a user who is in no group for the app.

### PersonalFinanceWebStack

The app layer. It makes a Lambda handler in Python 3.13, which can read and write DynamoDB and can call SSM
`GetParameter`. It then makes an API Gateway HTTP API with a Cognito JWT authorizer, and a
CloudFront distribution. That distribution serves both the React frontend and the API.

The CloudFront distribution has two behaviors:

- **Default** → the S3 origin, which serves the static React build. The cache is off in dev.
- **`/api/*`** → the API Gateway origin. It forwards every viewer header and every cookie, so that
  the `Authorization` Bearer token and the refresh cookie reach the Lambda. The cache is off.

### How They Connect

```
DnsStack (corderohq.com hosted zone)
    |
    +-- PlatformStack (shared TLS cert, shared Cognito User Pool)
            |
            +-- Platform-{stage}-AuthStack (Cognito client, Cognito groups)
            |       |
            +-- PersonalFinanceDynamoDbStack (DynamoDB tables)
            |       |
            +-------+-- PersonalFinanceWebStack (Lambda, API Gateway, CloudFront)
```

## Data Model (DynamoDB)

Each amount is an **integer, in millionths of a dollar**. For example, $12.34 becomes 12_340_000.
This keeps the app clear of floating-point error. The frontend converts each value before it shows
it.

```
+------------------------+--------------------+------------+-----------------------------+
| Table                  | PK                 | SK         | Notes                       |
+------------------------+--------------------+------------+-----------------------------+
| CategoryGroup-{stage}  | groupId            | —          | groupId is ULID. Fields:    |
|                        |                    |            | name, order, system (true   |
|                        |                    |            | only for the "Unassigned"   |
|                        |                    |            | group), timestamps. See     |
|                        |                    |            | Specs 23 to 30.             |
+------------------------+--------------------+------------+-----------------------------+
| Category-{stage}       | categoryId         | —          | categoryId is ULID. Fields: |
|                        |                    |            | name, active, groupId,      |
|                        |                    |            | orderInGroup, timestamps,   |
|                        |                    |            | nameHistory (list of        |
|                        |                    |            | {previousName, replacedAt   |
|                        |                    |            | ISO-8601 UTC}). Soft-delete |
|                        |                    |            | via active=False.           |
|                        |                    |            | deactivatedYearMonth: the   |
|                        |                    |            | month in ET of the          |
|                        |                    |            | deactivation, on an         |
|                        |                    |            | inactive category only.     |
|                        |                    |            | Names are                   |
|                        |                    |            | unique case-insensitive     |
|                        |                    |            | across active + inactive —  |
|                        |                    |            | see **Category name         |
|                        |                    |            | uniqueness** below.         |
+------------------------+--------------------+------------+-----------------------------+
| Budget-{stage}         | yearMonth          | categoryId | yearMonth is YYYY-MM.       |
|                        |                    |            | carriedAmount and/or        |
|                        |                    |            | pinnedAmount (millionths).  |
|                        |                    |            | One row per category per    |
|                        |                    |            | month.                      |
+------------------------+--------------------+------------+-----------------------------+
| Transactions-{stage}   | yearMonth          | sortId     | sortId = {transactionDate}# |
|                        |                    |            | {ULID}. Fields:             |
|                        |                    |            | transactionDate,            |
|                        |                    |            | description, amount         |
|                        |                    |            | (signed millionths;         |
|                        |                    |            | positive = money out,       |
|                        |                    |            | negative = money in),       |
|                        |                    |            | budgetTreatment             |
|                        |                    |            | (BUDGET_IMPACTING /         |
|                        |                    |            | OFF_BUDGET / SKIP; absent   |
|                        |                    |            | means BUDGET_IMPACTING),    |
|                        |                    |            | categoryId (required for    |
|                        |                    |            | BUDGET_IMPACTING, absent    |
|                        |                    |            | for SKIP), accountId        |
|                        |                    |            | (optional), note (optional, |
|                        |                    |            | 200 chars), fingerprint     |
|                        |                    |            | (CSV rows only). Sort key   |
|                        |                    |            | sorts chronologically       |
|                        |                    |            | within a month.             |
+------------------------+--------------------+------------+-----------------------------+
| IncomeSource-{stage}   | incomeSourceId     | —          | ULID. Fields: owners (one or|
|                        |                    |            | more personIds), label,     |
|                        |                    |            | active, sortOrder,          |
|                        |                    |            | timestamps. It holds no     |
|                        |                    |            | money.                      |
+------------------------+--------------------+------------+-----------------------------+
| PlannedIncome-{stage}  | yearMonth          | planned-   | "REC#{ULID}": a recurring   |
|                        |                    | IncomeId   | income (kind RECURRING;     |
|                        |                    |            | carriedRecurringIncome      |
|                        |                    |            | and/or                      |
|                        |                    |            | pinnedRecurringIncome, each |
|                        |                    |            | {incomeSourceId, label,     |
|                        |                    |            | frequency, gross,           |
|                        |                    |            | deductions[{label, kind,    |
|                        |                    |            | amount}], endMonth?}), with |
|                        |                    |            | the same id in each month.  |
|                        |                    |            | Dense/sparse like Budget    |
|                        |                    |            | rows. "ONE#{ULID}": a one-  |
|                        |                    |            | time income (kind ONE_TIME; |
|                        |                    |            | label, incomeSourceId       |
|                        |                    |            | (optional), gross,          |
|                        |                    |            | deductions). Never carries  |
|                        |                    |            | forward.                    |
+------------------------+--------------------+------------+-----------------------------+
| BudgetAuditLog-{stage} | entityType         | sortId     | Single-partition design so  |
|                        | (always "AUDIT")   |            | recent-N queries are one    |
|                        |                    |            | Query with                  |
|                        |                    |            | ScanIndexForward=false. The |
|                        |                    |            | PK attribute is entityType, |
|                        |                    |            | and its value is always the |
|                        |                    |            | string "AUDIT". sortId is a |
|                        |                    |            | ULID (sortable by time).    |
|                        |                    |            | Fields: changedAt (ISO-8601 |
|                        |                    |            | UTC timestamp),             |
|                        |                    |            | effectiveYearMonth          |
|                        |                    |            | (nullable), categoryId (a   |
|                        |                    |            | budget entry) or            |
|                        |                    |            | plannedIncomeId and         |
|                        |                    |            | incomeSourceId (an income   |
|                        |                    |            | entry), action (CREATE,     |
|                        |                    |            | UPDATE, CLEAR, PIN, UNPIN,  |
|                        |                    |            | CATEGORY_HARD_DELETE, and   |
|                        |                    |            | the income actions),        |
|                        |                    |            | explanation, user ({sub,    |
|                        |                    |            | email, username}; see       |
|                        |                    |            | **Audit user identity**),   |
|                        |                    |            | override (bool), changes    |
|                        |                    |            | (shape varies by action).   |
|                        |                    |            | CREATE and UPDATE change a  |
|                        |                    |            | carried amount, CLEAR       |
|                        |                    |            | removes the own carried     |
|                        |                    |            | amount of a future month,   |
|                        |                    |            | and PIN and UNPIN set and   |
|                        |                    |            | remove a pinned amount.     |
|                        |                    |            | CATEGORY_HARD_DELETE comes  |
|                        |                    |            | from DELETE                 |
|                        |                    |            | /api/categories/{id}, with  |
|                        |                    |            | effectiveYearMonth null.    |
+------------------------+--------------------+------------+-----------------------------+
```

The net worth record has three more tables. This document does not describe the net worth record
in detail yet. See the code in `networth/` and in `aws/dynamodb/` (`profile.py`, `account.py`,
`net_worth_snapshot.py`).

```
+--------------------------+-----------------------+------------+----------------------------+
| Table                    | PK                    | SK         | Notes                      |
+--------------------------+-----------------------+------------+----------------------------+
| Profile-{stage}          | householdId (always   | personId   | One row for each person.   |
|                          | "HOUSEHOLD")          |            |                            |
| Account-{stage}          | accountId             | —          | accountType, liability,    |
|                          |                       |            | assetClasses, owners,      |
|                          |                       |            | active, sortOrder, and     |
|                          |                       |            | more. See accounts/.       |
|                          |                       |            | For the CSV import:        |
|                          |                       |            | cashFlowRole (SPENDING /   |
|                          |                       |            | HOLDING / EXTERNAL /       |
|                          |                       |            | NON_CASH; absent means the |
|                          |                       |            | default for the type) and  |
|                          |                       |            | accountNumberLastFour      |
|                          |                       |            | (list of 4-digit strings). |
|                          |                       |            | deactivatedYearMonth and   |
|                          |                       |            | removedAssetClasses: see   |
|                          |                       |            | **The months on an         |
|                          |                       |            | account**.                 |
|                          |                       |            | Every liability            |
|                          |                       |            | (credit_card, mortgage,    |
|                          |                       |            | other_liability) has the   |
|                          |                       |            | fixed asset class `debt`.  |
| NetWorthSnapshot-{stage} | yearMonth             | accountId  | One row for each account   |
|                          |                       |            | in each month.             |
+--------------------------+-----------------------+------------+----------------------------+
```

### The household note

The household has one shared note: Markdown text that the Notes page shows formatted.

```
+--------------------------+-----------------------+------------+----------------------------+
| Table                    | PK                    | SK         | Notes                      |
+--------------------------+-----------------------+------------+----------------------------+
| Note-{stage}             | noteId (always        | version    | One item for each save.    |
|                          | "HOUSEHOLD")          | (number)   | body, updatedAt, and       |
|                          |                       |            | updatedBy ({sub, name}).   |
+--------------------------+-----------------------+------------+----------------------------+
```

- **Each save writes a new item.** No save changes an old item, so the table keeps the full history.
  To restore an old version, write its `body` as a new version.
- **The newest item is the note.** A read is one Query, newest first, with `Limit 1`. Before the
  first save, the table is empty, and the API returns an empty note with version `0`.
- **Two saves at the same time cannot both win.** The request sends `baseVersion`, the version that
  the editor started from. The handler writes `baseVersion + 1` with the condition
  `attribute_not_exists(version)`. A save from an old version, or a save that loses the race, gets a
  `409` with the newest note. The page then tells the user that another person saved, and offers to
  load the newest note.
- **The limit is 50,000 characters.** Both the page and the server count Unicode code points, so an
  emoji counts as one character on both sides. At a maximum of 4 bytes for each code point, the item
  stays well below the DynamoDB limit of 400 KB.
- **The name in `updatedBy` comes from Cognito.** The API gets the access token, which has no
  `given_name` claim. The handler calls `AdminGetUser` and uses `given_name`, else `email`, else
  the user name. It keeps each name in memory while the Lambda stays warm.

### The months on an account

An account stores two months. Each one is the last month in which a thing counts, in the same sense
as `endMonth` of a recurring income. An account that the user deactivates in March counts in March,
and not from April on.

- `deactivatedYearMonth`: `POST /api/accounts/{id}/deactivate` sets it to the current month in ET.
  A deactivate of an account that is inactive already changes nothing, so the stored month stays.
  `POST /api/accounts/{id}/reactivate` removes it. An account that was inactive before this
  attribute existed has no month.
- `removedAssetClasses`: a map from an asset class to a month. `PUT /api/accounts/{id}` sets the
  current month in ET for each class that the request takes out of `assetClasses`. It deletes the
  entry of a class that the request adds again. An empty map is not stored. Only an account type
  with a free choice of classes can change `assetClasses`, so a type with a fixed class and a
  liability never get an entry.

The account response includes both attributes when they are present. The net worth routes do not
read them. The frontend calculates each total that it shows.

### A change of the date

`POST /api/transactions/update` accepts `transactionDate`. It must be a real date, as `YYYY-MM-DD`,
else the response is `400`. The stored date is no change, and the usual update runs.

The sort key holds the date, so a new date needs a new item. The new item has each attribute of the
old one, also `createdAt` and `fingerprint`, with a new `sortId` and the `yearMonth` of the new date.
Each other change of the same request applies to the new item. One `transact_write_items` call puts
the new item and deletes the old key, with the condition `attribute_exists(sortId)`. Two separate
calls could leave two items after a failure, and the summary would then count the money two times.
If the old item is gone, the response is `404`.

The old month and the new month must both be editable, with the usual override rule. The response
is the new item, so the frontend replaces the old row by its old key.

The CSV import looks for saved fingerprints in the months of the file and in one month on each side.
A transaction that moves more than one month away is outside that range, so a second import of its
file saves the row again.

### Category name uniqueness

The Category-{stage} schema has no PK and no GSI on `name`. Therefore **the application code
enforces the unique name, and DynamoDB does not**. Case does not count:

1. On each `POST /api/categories` and each `PUT /api/categories/{id}` rename, the handler runs a
   `Scan` on the Category table. It makes each `name` lower-case, and compares it with the new
   name in lower-case. On a match it returns `409 Conflict`. If there is no match, it writes.

This method **has a race**. Two creates at the same moment, with the same name, both pass the check
on their own, and both write their rows. The table then holds two categories with one name. At the
scale of one household this does not matter, because one user in one browser tab cannot race
themselves. The code must carry a clear comment at the check, so that the next person does not
believe the check is complete.

**If this app must one day serve more than one household**, change it this way:

- Use a sentinel item in the same table. Write the Category row and a second item together, in one
  `TransactWriteItems` call. Give the second item `PK = "NAME#{lowercased}"`, and an SK such as `_`
  to fill the space, because the table has no SK today. Give each write the condition
  `attribute_not_exists(PK)`. The whole transaction then fails if another writer holds the name
  already. This design has no race, and it is the correct one. It is not worth the work today: the
  schema gains a PK of two kinds, and the rename path must write the sentinel again.

## Request Flow

```
Browser --> CloudFront --> S3 (React app)
                |
                +--> /api/*      --> API Gateway --> Lambda (personal_finance_handler.handler)
                |     (JWT auth via Cognito User Pool authorizer)
                |
                +--> /api/auth/* --> API Gateway --> the same Lambda (no authorizer)
```

The frontend signs the user in on its own page, `/login`. The page never calls Cognito for a
sign-in. It calls the sign-in routes of the API, `POST /api/auth/*`, and the Lambda calls Cognito.
Only the server can set an HttpOnly cookie, so every step that returns a refresh token goes through
these routes. The routes are in `corderohq/auth_routes.py`, and every API of the platform uses them.
See **The sign-in routes** below.

The default sign-in uses a passkey. `/api/auth/passkey/start` calls `InitiateAuth` (`USER_AUTH`,
with `PREFERRED_CHALLENGE` set to `WEB_AUTHN`), and returns the options for the browser. The browser
asks the user for the passkey, and the page sends the signed answer to `/api/auth/passkey/finish`,
which calls `RespondToAuthChallenge`. A passkey counts as MFA, so no TOTP code is necessary. A
passkey works only on `corderohq.com` and its subdomains, so on `localhost` the page starts with the
password.

Cognito needs the user name to start a passkey sign-in. It has no flow that finds the user from the
passkey. So after a good sign-in, the page keeps the email in `localStorage`. On the next visit, the
page shows "Sign in as ..." and one button. "Use a different account" clears the stored email.

A small "Sign in with Password" link in the footer opens the password sign-in.
`/api/auth/sign-in` sends the email and the password with `InitiateAuth` (`USER_PASSWORD_AUTH`).
Cognito answers with the `SOFTWARE_TOKEN_MFA` challenge, and `/api/auth/code` sends the TOTP code
with `RespondToAuthChallenge`.

A signed-in user adds a passkey with "Add a passkey" in the sidebar. This needs only the access
token, so the browser calls Cognito directly: `StartWebAuthnRegistration`, then the browser makes
the passkey, then `CompleteWebAuthnRegistration`.

The user pool needs three settings for passkeys, all in `PlatformStack`:

- **The relying party ID is `corderohq.com`.** A browser accepts a passkey only on the domain of
  the relying party or on a subdomain of it. With the parent domain, every app on a subdomain can
  use the same passkey.
- **`WebAuthnFactorConfiguration` is `MULTI_FACTOR_WITH_USER_VERIFICATION`.** With MFA on, Cognito
  accepts a passkey as a first factor only if the passkey counts as MFA. The CDK L2 construct has
  no option for this, so the stack sets it on the L1 resource.
- **The sign-in policy permits `PASSWORD` and `WEB_AUTHN`.** Cognito refuses a policy without
  `PASSWORD`, so the pool cannot be passkey only. The app shows the passkey first, and it puts the
  password behind the footer link.

Three rare steps have no screen in the app: the first sign-in with a temporary password
(`NEW_PASSWORD_REQUIRED`), the TOTP setup (`MFA_SETUP`), and a password reset
(`PasswordResetRequiredException`). For these, the app sends the user to the Cognito hosted page. It
uses the authorization-code flow with PKCE. `/callback` sends the code and the PKCE verifier to
`/api/auth/callback`, and the Lambda exchanges them at the `/oauth2/token` endpoint of the hosted
page. The user types the email and the password again there.

### The sign-in routes

| Route | What it does |
|---|---|
| `POST /api/auth/sign-in` | `InitiateAuth` with `USER_PASSWORD_AUTH`. Returns the code step, or the hosted-page step. |
| `POST /api/auth/code` | `RespondToAuthChallenge` with the TOTP code. |
| `POST /api/auth/passkey/start` | `InitiateAuth` with `USER_AUTH` and `WEB_AUTHN`. Returns the options for the browser prompt. |
| `POST /api/auth/passkey/finish` | `RespondToAuthChallenge` with the signed passkey answer. |
| `POST /api/auth/callback` | Exchanges the code of the hosted page at `/oauth2/token`, with the PKCE verifier. |
| `POST /api/auth/refresh` | `InitiateAuth` with `REFRESH_TOKEN_AUTH` and the refresh token of the cookie. |
| `POST /api/auth/sign-out` | `RevokeToken` on the refresh token of the cookie, and clears the cookie. |

- **The cookie.** A finished sign-in sets `chq-refresh-{stage}` to the refresh token, on
  `.corderohq.com`, with `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/auth`, and a
  `Max-Age` of one day, the same as the refresh token validity of the client. The page script
  cannot read it. Every site of the stage uses the same Cognito client, so the cookie works on
  every site of the stage.
- **The tokens in the page.** The response holds the access token and the ID token, and never the
  refresh token. The page keeps them in memory only. Before the first render, `main.tsx` calls
  `/api/auth/refresh`. A reload, or a visit from another site of the stage, therefore needs no new
  sign-in.
- **The access check.** A sign-in sets the cookie only if the groups in the access token open this
  app on this stage (`groups_grant_access` in `access.py`). Else the route returns `403` with the
  type `NoAccess`, and it revokes the new refresh token. A refresh for a user with no access to this
  app also returns `403`, but the cookie stays, because it can still open another app of the stage.
- **No authorizer, and JSON only.** API Gateway sends these routes with no JWT authorizer, because
  the user has no token yet. The handler sends `/api/auth/*` to `auth_routes.py` before its own
  access check. Each route accepts only `POST` with `Content-Type: application/json`. A form on
  another site cannot send that, so it cannot make a call with the cookie.
- **Errors.** A refusal returns `{type, message}`. `type` is the Cognito error name, such as
  `NotAuthorizedException`, or `NoAccess`, `NoSession`, `PasskeyUnavailable`, or
  `TokenExchangeFailed`. The sign-in page reads `type` to choose its message.
- **Local dev.** The Vite proxy removes the domain of the cookie with `cookieDomainRewrite`, so the
  browser keeps it for `localhost`. A browser accepts a `Secure` cookie on `http://localhost`.

The app sends the access token on each API call, as `Authorization: Bearer ...`. Near the expiry it
calls `/api/auth/refresh`, and it permits only one such request at a time. Without a session, each
page of the shell goes to `/login`, and the sign-in comes back to that page. The sign-out calls
`/api/auth/sign-out`, which signs the user out of every site of the stage. Then it goes through the
Cognito logout page, which clears the session of the hosted page.

## API Routes (Lambda)

Every route sits under `/api`. Every route needs a JWT, except the sign-in routes under
`/api/auth/` (see **The sign-in routes**). The handler reads
`(method, rawPath)`, and sends each request to a private function.

The server checks each request in full, because a client can send any body. A body that is not a
JSON object gets a `400` on every route. A name of a category or a group must be a string of 1 to
100 characters after the outer white space is removed, and a duplicate name gets a `400`. An
explanation is at most 1,000 characters. A reorder of the groups must list each group that is not
a system group, once. A reorder of the categories of a group must list each category of the group,
active or not, once, and only known categories. A reorder of the income sources must list each
income source, active or not, once. A bad list gets a `400` and changes nothing. A deactivation of
a category or an income source refuses a `confirm` that is not a bool. A transaction's category
must exist, and a new or changed category must be active; a transaction keeps a stored category
that was deactivated later. A description is at most 500 characters. The update and delete routes
check that `yearMonth` is YYYY-MM and `sortId` is a string. The import upload refuses a `csvData`
that is not a string and a `flipSigns` that is not a bool. Each row of the import commit needs a
real date, as YYYY-MM-DD, and two rows of one commit must not have the same fingerprint.

```
+--------+------------------------------------------+------------------------------------+
| Method | Path                                     | Purpose                            |
+--------+------------------------------------------+------------------------------------+
| GET    | /api/categories?include_inactive=true    | List categories (active only by    |
|        |                                          | default).                          |
+--------+------------------------------------------+------------------------------------+
| GET    | /api/category-groups                     | List the category groups.          |
| POST   | /api/category-groups                     | Create a group. Body: name.        |
| PUT    | /api/category-groups/{id}                | Rename a group.                    |
| DELETE | /api/category-groups/{id}                | Delete a group (Spec 28).          |
| POST   | /api/category-groups/reorder             | Write the full group order.        |
| POST   | /api/categories/reorder                  | Write the category order in one    |
|        |                                          | group.                             |
+--------+------------------------------------------+------------------------------------+
| GET    | /api/categories/{id}?deletion_preview=   | Admin-only. Returns the hard-      |
|        | true                                     | delete impact summary (counts of   |
|        |                                          | Budget rows, Transactions, locked  |
|        |                                          | months affected, audit entries     |
|        |                                          | that will become unresolvable).    |
|        |                                          | See **Hard delete semantics**.     |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/categories                          | Create category. Body requires     |
|        |                                          | name and groupId. initialTarget is |
|        |                                          | optional: a non-negative integer   |
|        |                                          | in millionths, default 0 (Spec 14).|
|        |                                          | If the current year-month is       |
|        |                                          | dense, creates a row at            |
|        |                                          | initialTarget in it.               |
+--------+------------------------------------------+------------------------------------+
| PUT    | /api/categories/{id}                     | Rename category. Appends a         |
|        |                                          | nameHistory entry capturing the    |
|        |                                          | previous name and replacedAt time. |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/categories/{id}/deactivate          | Soft-delete. Returns {category,    |
|        |                                          | affectedMonths} where              |
|        |                                          | affectedMonths lists the future    |
|        |                                          | months with their own values for   |
|        |                                          | this category. Body {confirm:      |
|        |                                          | bool}. If confirm=true, the        |
|        |                                          | deactivation deletes those future  |
|        |                                          | rows, and writes one CLEAR audit   |
|        |                                          | entry for each carried amount and  |
|        |                                          | one UNPIN entry for each pinned    |
|        |                                          | amount. If confirm is absent or    |
|        |                                          | false and affectedMonths is non-   |
|        |                                          | empty, it returns 409 so the UI    |
|        |                                          | can prompt. Sets                   |
|        |                                          | deactivatedYearMonth to the        |
|        |                                          | current month in ET.               |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/categories/{id}/reactivate          | Reactivate a deactivated category. |
|        |                                          | The future values dropped at       |
|        |                                          | deactivation are NOT restored.     |
+--------+------------------------------------------+------------------------------------+
| DELETE | /api/categories/{id}                     | Hard delete. Admin-only            |
|        |                                          | (personal-finance-admin-{stage} group claim  |
|        |                                          | required). Cascade-deletes the     |
|        |                                          | Category row, every Budget row     |
|        |                                          | referencing it (all year-months,   |
|        |                                          | including locked), and every       |
|        |                                          | Transaction referencing it (all    |
|        |                                          | year-months, including locked).    |
|        |                                          | Writes a CATEGORY_HARD_DELETE      |
|        |                                          | audit entry. Body requires         |
|        |                                          | confirm=true, confirmName matching |
|        |                                          | the current category name, and     |
|        |                                          | explanation. Only the Admin page   |
|        |                                          | offers it, not Allocations. See    |
|        |                                          | **Hard delete semantics**.         |
+--------+------------------------------------------+------------------------------------+
| GET    | /api/budget/{YYYY-MM}                    | Get targets for a month. For dense |
|        |                                          | months (locked/grace/current),     |
|        |                                          | returns the stored rows directly.  |
|        |                                          | For future months, returns         |
|        |                                          | resolved effective values per      |
|        |                                          | category with an `inherited: bool` |
|        |                                          | flag: true when the carried amount |
|        |                                          | comes from the walk back, false    |
|        |                                          | when the month holds its own. Lazy |
|        |                                          | hydration runs here if the current |
|        |                                          | month is not yet dense — see       |
|        |                                          | **Carry-Forward**.                 |
+--------+------------------------------------------+------------------------------------+
| GET    | /api/budget/{YYYY-MM}/later-changes      | Each later month that holds its    |
|        |                                          | own carried amount for a category: |
|        |                                          | [{categoryId, yearMonth,           |
|        |                                          | carriedAmount}]. See **Later       |
|        |                                          | changes**.                         |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/budget/{YYYY-MM}/replace            | Dense-month write (current, grace, |
|        |                                          | or — via override — locked).       |
|        |                                          | Replace-all semantics; body must   |
|        |                                          | include every category with an     |
|        |                                          | existing row or a non-zero         |
|        |                                          | transaction in this month. Writes  |
|        |                                          | per-category audit entries for     |
|        |                                          | every diff. Each target that       |
|        |                                          | changes a value needs its own      |
|        |                                          | explanation.                       |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/budget/{YYYY-MM}/update             | Future-month write. Body lists     |
|        |                                          | only the categories the user       |
|        |                                          | changes. Upsert semantics;         |
|        |                                          | categories omitted from the body   |
|        |                                          | are untouched. `carriedAmount:     |
|        |                                          | null` removes the month's own      |
|        |                                          | carried amount. Returns            |
|        |                                          | laterCarriedChanges and            |
|        |                                          | matchesInheritedValue warnings per |
|        |                                          | category — see **Update write      |
|        |                                          | semantics**. Writes per-category   |
|        |                                          | audit entries: UPDATE or CLEAR for |
|        |                                          | a carried amount, PIN or UNPIN for |
|        |                                          | a pinned amount. Each target that  |
|        |                                          | changes a value needs its own      |
|        |                                          | explanation.                       |
+--------+------------------------------------------+------------------------------------+
| GET    | /api/transactions?month=YYYY-MM          | List transactions for a month.     |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/transactions                        | Create one transaction. The        |
|        |                                          | transactionDate must be a real     |
|        |                                          | date, as YYYY-MM-DD. Its first     |
|        |                                          | seven characters are the month.    |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/transactions/upload                 | Body {csvData, accountId,          |
|        |                                          | flipSigns?}. Returns the parsed    |
|        |                                          | rows with a suggested budget       |
|        |                                          | treatment and category,            |
|        |                                          | fingerprints,                      |
|        |                                          | duplicate flags, and per-row       |
|        |                                          | issues and review reasons. Nothing |
|        |                                          | is committed. See **LLM-Driven CSV |
|        |                                          | Import**.                          |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/transactions/commit                 | Body {rows, override?}. Checks     |
|        |                                          | every row first; rejects the batch |
|        |                                          | if any row has an issue. Each      |
|        |                                          | transactionDate must be a real     |
|        |                                          | date, as YYYY-MM-DD. Drops each    |
|        |                                          | row whose fingerprint exists       |
|        |                                          | (skippedDuplicates).               |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/transactions/update                 | Update mutable fields              |
|        |                                          | (transactionDate, description,     |
|        |                                          | amount, budgetTreatment,           |
|        |                                          | categoryId, accountId, note). See  |
|        |                                          | **A change of the date**.          |
+--------+------------------------------------------+------------------------------------+
| POST   | /api/transactions/delete                 | Body {items: [{yearMonth, sortId}, |
|        |                                          | ...]}. Batch delete.               |
+--------+------------------------------------------+------------------------------------+
| GET    | /api/summary?month=YYYY-MM               | Per-category budgeted vs. actual + |
|        |                                          | totals, offBudget, totalsWith-     |
|        |                                          | OffBudget, and income {planned-    |
|        |                                          | NetIncome, leftToAssign}.          |
+--------+------------------------------------------+------------------------------------+
| GET    | /api/audit-log?limit=N                   | Recent audit entries. Default N=10,|
|        |                                          | server cap N=200.                  |
+--------+------------------------------------------+------------------------------------+
```

The income plan has its own routes, which copy the budget routes. See **Income Plan and Left to
Assign** for the bodies and the responses.

```
+--------+--------------------------------------------+----------------------------------------+
| Method | Path                                       | Purpose                                |
+--------+--------------------------------------------+----------------------------------------+
| GET    | /api/income-sources?include_inactive=true  | List the income sources.               |
| POST   | /api/income-sources                        | Create a source. It holds no money, so |
|        |                                            | it has no audit entry.                 |
| POST   | /api/income-sources/reorder                | Write the full order.                  |
| PUT    | /api/income-sources/{id}                   | Change the label or the owners. No     |
|        |                                            | editability check. No audit entry.     |
| POST   | /api/income-sources/{id}/deactivate        | End each of its recurring incomes in   |
|        |                                            | the current month.                     |
| POST   | /api/income-sources/{id}/reactivate        | The same as a category.                |
| GET    | /api/income/{YYYY-MM}                      | The income plan of one month.          |
| POST   | /api/income/{YYYY-MM}/replace              | Dense-month write of the recurring     |
|        |                                            | incomes. Each entry that changes a     |
|        |                                            | value needs its own explanation.       |
| POST   | /api/income/{YYYY-MM}/update               | Future-month write of the recurring    |
|        |                                            | incomes. Each entry that changes a     |
|        |                                            | value needs its own explanation.       |
| POST   | /api/income/{YYYY-MM}/one-time             | Create a one-time income (no           |
|        |                                            | `plannedIncomeId`), change it (an id), |
|        |                                            | or delete it (an id and `delete:       |
|        |                                            | true`).                                |
+--------+--------------------------------------------+----------------------------------------+
```

API Gateway lists each route explicitly. A route that is not in that list gets a `404` from API
Gateway, and the Lambda never sees the request.

The household note has two routes. `GET /api/notes` returns `{body, version, updatedAt, updatedBy}`.
`PUT /api/notes` takes `{body, baseVersion}` and returns the new note. It returns `400` when `body`
is not a string, when `baseVersion` is not an integer of 0 or more, when the body has more than
50,000 characters, or when the body is the same as the newest note. It returns `409` with
`{error, note}` when `baseVersion` is not the newest version. See **The household note**.

The net worth record has its own routes: `/api/profiles/...`,
`/api/accounts/...`, and `/api/net-worth/...`. See `handler()` in `personal_finance_handler.py`.
The name of a person must be free in the household, with no regard to case, and has 1 to 100
characters. A birth month must be a real month, from `1900-01` to the current month. An account
name has 1 to 100 characters. Account notes lose their outer spaces, blank notes are removed, and
notes have at most 1,000 characters. The payoff month of loan terms must be a real month. The
account reorder must list each account once, active and inactive, and nothing else. The save of a
net worth month refuses a month that does not exist, an account in two rows, a class two times in
one row, and a value above one trillion dollars. A class can have a value only when the account holds
it now, held it before, or has a stored value for it in that month. An inactive account takes no new
value after its last month.

A change to a transaction uses `POST`, and not `PUT` or `DELETE`. A CloudFront cache policy can
remove the body from the other two methods.

Every response carries strict security headers: `HSTS`, `X-Content-Type-Options`,
`X-Frame-Options`, and `Cache-Control: no-store`.

These endpoints have an **editability gate**: `POST /api/budget/{YYYY-MM}/replace`,
`POST /api/budget/{YYYY-MM}/update`, `POST /api/transactions`, `POST /api/transactions/update`,
`POST /api/transactions/delete`, `POST /api/transactions/commit`, and the income plan writes
(`/api/income/{YYYY-MM}/replace`, `/update`, and `/one-time`). The income `/update` copies the
budget `/update`: the override does not unlock a month that is not in the future. In the income
`/update`, the override only lifts the rules of the end month and of an inactive income source. Each one accepts an optional
`override: true` flag in the body. The handler obeys that flag only if the JWT shows that the user
is in the admin group — see **Editability and the Admin Override**. If it does not, the handler
returns `403`. The flag does nothing on a `GET` endpoint, because any signed-in user may read
without limit. The other endpoints that change data — `POST /api/categories`, the
`PUT /api/categories/{id}` rename, `/deactivate`, and `/reactivate` — have no editability gate,
and they do not accept `override`. `DELETE /api/categories/{id}` is admin-only through a different
route, with no `override` flag. See **Hard delete semantics**.

A write to a budget target makes an audit log entry. This applies to `/replace`, to `/update`, and
to `/deactivate`. `/deactivate` makes an entry only when it drops a future value, and it then writes
one `CLEAR` or `UNPIN` entry for each amount it drops. `DELETE /api/categories/{id}` also writes one
`CATEGORY_HARD_DELETE` entry. The app does not audit a change to a transaction, whether an insert,
an update, a delete, or a commit. It also does not audit `POST /api/categories`, the
`PUT /api/categories/{id}` rename, or `/reactivate`. See **Audit Scope** below.

The `PUT /api/categories/{id}` rename has no editability check. A rename is always permitted. It
adds to the `nameHistory` list on the Category row, so that a locked month can show the name that
was in use at that time.

## Editability and the Admin Override

The server computes the range of year-months that a user may change. It does this on each request
that changes data. A client never decides what is editable. The Lambda is the only authority.

### Constants

```
N_FUTURE_MONTHS = 12
GRACE_PERIOD_DAYS = 7
BUDGET_TZ = "America/New_York"
```

### State function

`editability(yearMonth, now_utc) -> {EDITABLE, GRACE, LOCKED}` where:

1. Convert `now_utc` to `BUDGET_TZ` to obtain `now_et`.
2. `current_ym = (now_et.year, now_et.month)`.
3. If `yearMonth == current_ym`: `EDITABLE`.
4. If `yearMonth` is one of the next `N_FUTURE_MONTHS` after `current_ym`: `EDITABLE`.
5. If `yearMonth` is `current_ym - 1 month` AND `now_et < (first of current_ym + GRACE_PERIOD_DAYS, 00:00 ET)`: `GRACE`.
6. Otherwise: `LOCKED`.

For a change check, `GRACE` and `EDITABLE` mean the same thing. The two names exist so that the
frontend can show a banner that says "grace ends in X days".

`EDITABLE` covers the current year-month and the next 12. The `/update` endpoint adds a stricter rule
on top: the month must be `EDITABLE` **and** later than `current_ym`. So `/update` rejects the current
month and the grace month, although both are editable, and the user goes to `/replace` instead.

The month changes at **midnight ET on day 1** of the new month, whatever the daylight saving
offset. The grace period ends at **midnight ET on day 8** of the new month.

### Enforcement

| Endpoint | Editability check |
|----------|------------------|
| `POST /api/budget/{YYYY-MM}/replace` | `{YYYY-MM}` must be the current month, GRACE, or — via override — LOCKED |
| `POST /api/budget/{YYYY-MM}/update` | `{YYYY-MM}` must be strictly in the future — i.e., EDITABLE and `yearMonth > current_ym` (one of the next 12 months). A write to the current month, the grace month, or any locked month is rejected with `409`; those months are dense and `/replace` is the right endpoint. Override does not unlock `/update` for non-future months — it has no use here |
| `POST /api/transactions` | `transactionDate`'s year-month must be EDITABLE or GRACE |
| `POST /api/transactions/update` | The `yearMonth` of the row must be EDITABLE or GRACE. A new `transactionDate` must also have a month that is EDITABLE or GRACE |
| `POST /api/transactions/delete` | Each item's `yearMonth` must be EDITABLE or GRACE |
| `POST /api/transactions/commit` | Every row's `transactionDate` year-month must be EDITABLE or GRACE; see **CSV commit semantics** |
| `POST /api/income/{YYYY-MM}/replace` | The same as the budget `/replace` |
| `POST /api/income/{YYYY-MM}/update` | The same as the budget `/update` |
| `POST /api/income/{YYYY-MM}/one-time` | `{YYYY-MM}` must be EDITABLE (a future month too) or GRACE, or LOCKED via override |

On a failure the response is `409 Conflict`. The body lists every year-month and every row at
fault. A change to one item reports that one item. A change to a batch reports every item that
failed, in one response. The app never commits part of a batch, and it never reports one error at
a time.

### Admin override

The override is a Cognito user pool group, named `personal-finance-admin-{stage}` — for example
`personal-finance-admin-dev` and `personal-finance-admin-prod`. The name holds the stage on purpose, so that an admin
in dev is not an admin in prod. The Lambda reads its `STAGE` environment variable, and it builds
the group name it expects on each request.

The API Gateway JWT authorizer puts the `cognito:groups` claim from the access token into the
Lambda event. The handler then does these steps:

1. It reads `override: true` from the request body. The default is `false`.
2. If `override` is true, it looks for `personal-finance-admin-{STAGE}` in `cognito:groups`. If that group is
   absent, it returns `403`.
3. If the group is present, it skips the editability check, for this one request only.
4. For a write to a budget target, through `/replace` or `/update`, it sets `override: true` on every
   audit entry that the request makes.

The hard delete, `DELETE /api/categories/{id}`, uses the same group claim. It does not use the
`override` flag, because only an admin may do it in any case. See **Hard delete semantics**.

**Admin Operating Model**, below, covers how an admin works day to day: how to make the first
admin, the override button in the frontend, what each action does, and the Admin page.

### Audit scope

Recorded in `BudgetAuditLog-{stage}`:

- `POST /api/budget/{YYYY-MM}/replace` → one `CREATE` or `UPDATE` entry for each changed carried
  amount, and one `PIN` or `UNPIN` entry for each changed pinned amount. `/replace` cannot remove a
  row by any correct use, because the body must hold every row that exists. It therefore never
  makes a `DELETE` entry. Three other paths delete a budget row, and each writes a different entry:
  `/update` with `carriedAmount: null` writes one `CLEAR` entry; a deactivation that drops a future
  row writes one `CLEAR` or `UNPIN` entry for each amount it drops; and a hard delete removes every
  row for the category and writes one `CATEGORY_HARD_DELETE` entry.
- `POST /api/budget/{YYYY-MM}/update` → one `UPDATE` or `CLEAR` entry for each changed carried
  amount, and one `PIN` or `UNPIN` entry for each changed pinned amount.
- In `/replace` and `/update`, each entry gets the explanation of its own target. One target can make
  two entries, a carried change and a pinned change. Both entries get the explanation of that target.
- `POST /api/categories/{id}/deactivate`, when `confirm` is `true` and `affectedMonths` holds at
  least one month → one `CLEAR` or `UNPIN` entry for each amount it drops. The budget-target audit
  log therefore stays complete, even when the app drops a value as a side effect. The deactivation
  itself makes no entry.
- `DELETE /api/categories/{id}` → one `CATEGORY_HARD_DELETE` entry. This breaks the rule that the
  app does not audit the life cycle of a category. It breaks it because no one can undo a hard
  delete, and the delete destroys historical data. The entry is then the only trace left of the
  category and of the action.

### Audit entry `changes` payload

The shape of the `changes` field on a `BudgetAuditLog-{stage}` row depends on the action:

- `CREATE` — `/replace` wrote a new Budget row.
  `{carriedAmount: {before: null, after: number}}`.
- `UPDATE` — `/replace` changed a carried amount, or `/update` set the own carried amount of a future
  month. `{carriedAmount: {before: number | null, after: number}}`. `before` is `null` if the future
  month had no own value.
- `CLEAR` — the own carried amount of a future month is gone. Either `/update` with
  `carriedAmount: null` removed it, or a deactivation dropped it.
  `{carriedAmount: {before: number, after: null}}`.
- `PIN` and `UNPIN` — a pinned amount is set or removed. `{pinnedAmount: {before, after}}`.
- `CATEGORY_HARD_DELETE` — `{budgetRowsDeleted: number, transactionsDeleted: number, name: string}`.
  This holds counts and a snapshot, and not a before-and-after pair, because the category and its
  data are gone.

### Audit entries of the income plan

The income plan writes these actions to the same log. An income entry has no `categoryId`. It has
`plannedIncomeId`, and also `incomeSourceId` when the income has a source.

| Action | Made by | `changes` |
|---|---|---|
| `RECURRING_INCOME_CREATE` | a `SET` with no `plannedIncomeId` | `{recurringIncome: {before: null, after: R}}` |
| `RECURRING_INCOME_UPDATE` | a `SET` with a `plannedIncomeId`; the deactivation of a source, which sets `endMonth` | `{recurringIncome: {before: R \| null, after: R}}` |
| `RECURRING_INCOME_CLEAR` | a `CLEAR` in `/update`; a deactivation that drops a future value | `{recurringIncome: {before: R, after: null}}` |
| `RECURRING_INCOME_PIN` / `_UNPIN` | a `SET_PIN` or a `CLEAR_PIN`; a deactivation that drops a future pinned value | `{pinnedRecurringIncome: {before: R \| null, after: R \| null}}` |
| `ONE_TIME_INCOME_CREATE` / `_UPDATE` / `_DELETE` | the `/one-time` route | `{oneTimeIncome: {before: O \| null, after: O \| null}}` |

`R` is a recurring income, `{incomeSourceId, label, frequency, gross, deductions, endMonth?}`, and
`null` is no value. `O` is a one-time income, `{label, incomeSourceId?, gross, deductions}`. The
entry holds the whole value, because a one-time income can be deleted later. The create, the
rename, the reorder, and the reactivation of an income source make no entry, the same as for a
category.

### Audit entry `override` field

The `override` boolean shows that the entry came from an action that needed admin rights. It is
`true` in two cases. First, the request carried `"override": true` and the JWT carried the admin
group claim. Second, only an admin can do the action, and the action has no override flag.
`CATEGORY_HARD_DELETE` is the only action of the second kind. It is `false` for every normal change
by a user who is not an admin. The Audit Log page shows this flag clearly, so that a reviewer can
select everything that needed an admin.

### Audit user identity

Each entry stores the actor as a nested object:

```
user: {
  sub: "<cognito-user-sub-uuid>",   // immutable; the canonical identifier
  email: "user@example.com",         // at-time-of-action snapshot
  username: "user@example.com"       // at-time-of-action snapshot (Cognito username, often = email)
}
```

The app reads all three fields from the JWT claims at the time of the request — `sub`, `email`, and
`cognito:username` — and writes them into the entry exactly as they are. This snapshot matters. If
the user later changes their email or their Cognito username, the audit log still shows the value
that was in use at the time of the action. That fits the purpose of the log, which is a historical
record. `sub` is the only field that always points to the same person. The other two may change on
the live user record, and that is intended.

The Audit Log page shows `email` as the main label for each entry. A hover shows the `sub` and the
`username`, to tell two similar entries apart.

The app does not record these:

- A change to a transaction — an insert, an update, a delete, or a commit — even through the
  override. This is an accepted trade-off. An override change to a transaction in a locked month
  leaves no direct trace. It is acceptable for two reasons. First, the history of the budget
  targets is what matters most. Second, the summary for a locked month still shows the new state of
  the transactions, so a person can find the change by a look at the historical view.
- The creation, the rename, and the reactivation of a category. A person can undo each of these, or
  work each one out from the current Category row, so an entry would add little.
- The deactivation itself. There is no "the app deactivated this category" entry. A deactivation
  does write one `CLEAR` or `UNPIN` entry for each amount it drops, as above. Those entries cover the changes to
  the *budget targets* that follow from it. The deactivation itself stays unrecorded.

### Historical fidelity

A year-month locks at the end of its grace period. After that, no one can change its rows in the
Budget table or in the Transactions table, except through the admin override. The app audits the
override path. So the summary endpoint for a locked month returns the same values in 20 years as
it did on the day the month locked. The audit log explains any difference that an override made.

The summary endpoint chooses its categories as **Spec 5** states:

- **An editable year-month** — the categories that are active now, and any category, active or
  not, with at least one transaction in that month whose `amount` is not 0. Because an amount
  carries a sign, this covers a category with income or returns only, where the amounts add up to
  a negative number. It covers any category with money movement of any kind.
- **A locked year-month** — every category with a budget row in that month, whatever the amount,
  and every category with a transaction in that month. Here `$0` counts as a target, and no row
  means no target. The current `active` flag does not matter. The app never deletes a past budget
  row when a category is deactivated, so a row in the Budget table for that month is the
  historical signal. No separate snapshot is necessary.

### Display names on locked months

For a summary of a locked month, the app finds the name of each category in `Category.nameHistory`:

1. Compute `month_end_utc`. This is the instant 23:59:59.999999 on the last day of the year-month
   in `BUDGET_TZ`, converted to UTC. For `2024-03` it is `2024-03-31T23:59:59.999999-04:00` in EDT,
   which is `2024-04-01T03:59:59.999999Z`.
2. Find the first entry in `nameHistory` whose `replacedAt`, an ISO-8601 UTC time, is **later than**
   `month_end_utc`. It must be later, and not equal.
3. If such an entry exists, its `previousName` was the name in use during that month. Return it as
   `historicalName`, next to the current `name`. The frontend then shows the pair, such as
   `Groceries (renamed to: Food)`.
4. If no such entry exists, the current `name` was already in use during that month. Return only
   `name`, and set `historicalName` to `null`.

Step 1 must use the daylight saving offset of the last day of that year-month, and not a fixed
offset. This matters at a month boundary near a daylight saving change.

A response for an editable month always returns the current `name` only. No rename can come after
an editable month while that month is still editable.

### Replace write semantics

`POST /api/budget/{YYYY-MM}/replace` writes a dense year-month. That is the current month, the
previous month while it is in grace, or any locked month through the admin override. The body:

```
{
  "targets": [{ "categoryId", "carriedAmount": number, "pinnedAmount"?: number | null, "explanation"?: "..." }, ...],
  "override": false
}
```

This endpoint writes one row for each target, and each write replaces the row of its category. It
writes all rows in one DynamoDB transaction, so all writes succeed or none of them do. It deletes
no row. A month can hold at most 100 targets, the limit of one transaction. The handler checks the
request in this order:

1. **Editability**, as the **Enforcement** table states. If the app cannot write `{YYYY-MM}`, and no
   override applies, the handler returns `409` with the editability error and stops. It does not
   check the body.
2. **A complete body:**
   - The body must hold every category with a budget row in that month, even if its amount does
     not change.
   - The body must hold every category with a transaction in that month whose amount is not zero.

3. **An explanation on each changed target.** A target that changes a stored value must have an
   `explanation` that is not blank. A target with no stored row is a change. A target that changes
   nothing needs no explanation, and the handler ignores one there. The handler ignores an
   `explanation` key in the body.

If the body fails rule 2, and editability passed, the response is `409 Conflict`. The body lists
each `categoryId` that is absent, and the app **writes no rows**. The client must send the request
again with those entries added. Usually it copies the values that exist.

If the body fails rule 3, the response is `400`, with `entriesWithoutExplanation`: the index in
`targets` of each such target. The app **writes no rows**.

The body does not need a category with no row and no transaction in the month. A category that the
user made after the month has no row there. An edit of an earlier month leaves it out, and the app
then writes no row for it in that month.

`carriedAmount` must be an integer of 0 or more. `0` is valid, and it is a real target. A carried
amount is never `null`. A `pinnedAmount` key sets the pinned amount (an integer of 0 or more) or
clears it (`null`). Without the key, the stored pinned amount stays. A negative amount, a fraction,
or a bool gets a `400`, on `/replace` and on `/update`.

Each difference makes one `CREATE` or `UPDATE` entry in the audit log, for one category.
`/replace` never makes a `DELETE` entry. The body rule stops a client from removing a row by
leaving it out.

### Update write semantics

`POST /api/budget/{YYYY-MM}/update` writes the own values of one or more categories in a future
editable year-month. Body:

```
{
  "targets": [{ "categoryId", "carriedAmount"?: number | null, "pinnedAmount"?: number | null, "explanation"?: "..." }, ...]
}
```

This endpoint writes a row, or changes the row that is there. It does not touch a category that the
body leaves out, or a key that a target leaves out. Each target needs at least one of the two keys.
A target that changes a value needs an `explanation`, with the same rule and the same `400` as
`/replace`. The handler checks each target before the first write.

`carriedAmount: number` → the month holds that carried amount as its own. `carriedAmount: null` →
the app removes it, and the month inherits again. `pinnedAmount` works the same way for the pinned
amount. A row with neither amount left is **deleted**. No carried amount means that the display
walks back to find a value.

The response holds the month and the warnings:

```
{
  "targets": [{ "yearMonth", "categoryId", "carriedAmount", "inherited", "pinnedAmount"? }, ...],
  "warnings": {
    "laterCarriedChanges": [{ "categoryId", "yearMonth" }, ...],
    "matchesInheritedValue": ["categoryId", ...]
  }
}
```

- **laterCarriedChanges** — for each category in the request, this lists the later months, inside
  the editable range, that hold their own carried amount. The change stops at them. The frontend
  shows them, so that the user can clear them in a second call. (Spec 19.)
- **matchesInheritedValue** — this appears for each category where the new carried amount equals
  the value that the month inherits already. The frontend then warns the user: the month now holds
  that value as its own, so a later change in an earlier month stops there. (Spec 20.)

### Later changes

`GET /api/budget/{YYYY-MM}/later-changes` returns, before a save, the months at which a change from
`{YYYY-MM}` on stops:

```
[{ "categoryId", "yearMonth", "carriedAmount" }, ...]
```

The list holds each month after `max({YYYY-MM}, current_ym)`, in the editable range, that holds its
own carried amount for a category. It is in order of month, and then category. A pinned amount does
not count, because it does not stop a change. The `laterCarriedChanges` warning of `/update` uses the
same rule.

The list starts after `current_ym` for a past month too. Each dense month holds a carried amount for
each category, so without that rule the list for a past month would always hold the next month.

## Carry-Forward

### Storage model: dense vs. sparse

The Budget table holds two kinds of row only: a row the user wrote, and a row the app made dense.

- **A locked month, a grace month, and the current month are always *dense*.** Each holds exactly
  one row for each category that existed when the app made the month dense, and any row the user
  wrote after that. For density, only the row itself counts.
- **A future month is *sparse*.** It holds only the rows the user wrote, through
  `POST /api/budget/{YYYY-MM}/update`. A category with no own value there has no row at all.

This split has three results, and each is worth a clear statement:

1. **A locked month never walks back.** The dense set of rows is the historical record. The app
   writes that set when it makes the month dense, either by the cron job at the month change, or
   later when it catches up. A change to an earlier locked month, through the admin override,
   cannot change what a later locked month shows.
2. **A change to a future month touches one row.** To set `December 2026 ABC = $2000` writes one
   row. `DEF` gets no row in December until the user sets it, or until December arrives and the app
   makes the month dense.
3. **The app resolves a future month one category at a time.** For each category that is active
   now: if a carried amount exists at `(future_ym, category)`, use it. If not, walk back one month at a time,
   with no fixed limit, until a row appears or the history ends. Then use the carried amount on the
   row it found. If it finds no row at all, the category has no target.

### Densification

To densify is to change the current year-month from sparse to dense. This happens in two ways:

**On a schedule.** EventBridge Scheduler starts a Lambda at `0 0 1 * ? *`, with
`ScheduleExpressionTimezone: "America/New_York"`. That is midnight ET on day 1 of each month. The
job is idempotent, so a second run does nothing.

**On demand, as a fallback.** The scheduled job may not have run for a year-month. It may have
failed, or the user may return after a long time away. The app then densifies during the next
request about the budget. Four requests start it: any `GET /api/budget/{yearMonth}`, whichever
month the caller asks for; any `GET /api/summary?month={yearMonth}`; and any budget write, through
`/replace`, `/update`, or `POST /api/categories`. The handler always brings the table up to
`current_ym` before it answers. This holds even when the caller asks for a past or a future month.
The current month must be dense first, or the walk-back and the walk-forward give wrong results.
When this runs during a request, the request waits for it to finish.

### Walk-forward through missed months

The app first finds the year-months after `M_last`, up to and including `current_ym`. `M_last` is the
most recent month before `current_ym` that has a row. `current_ym` is the month that holds now, in ET.
The range always includes `current_ym`, even when it has rows already. A value that the user set in
advance, through `/update`, puts a row in `current_ym` before the month starts. That row does not make
the month dense. The app then takes each month `M` in that range, oldest first:

1. For each category that is active now:
   - If a row exists at `(M, categoryId)`, from a value the user wrote earlier, leave it.
   - If not, walk back from `M - 1` to `M_last`, and find the most recent row for that
     `categoryId`. Copy its `carriedAmount`.
   - If no earlier row exists anywhere, write a row with `carriedAmount=0`.
2. The app adds no inactive category. It leaves in place an own value on an inactive category that exists
   already at `M`. The user may make the category active again, or may want the history.

**The cold start, when no dense month exists.** `M_last` has no value when the Budget table has no
row before `current_ym`, so there is nothing to walk back to. The app then densifies `current_ym` only:
it writes a row with `carriedAmount=0` for each category that is active and has no row there. This is almost impossible in normal use. It
needs a new deploy, with categories made already, and before anyone opens a budget page. If it does
happen, `$0` is a safe start, and the user can change it in the usual way.

The app moves forward one month at a time. It does not collapse the work into one walk-back from
`current_ym`. Each month between therefore becomes dense on its own, and the history stays true if
someone looks at one of those months later, as a locked month.

**A note for the implementation: get the whole range in one call.** Both the densify step and the
display of a future month walk back through Budget rows, one category and one month at a time. The
simple way to write this makes `O(categories × months)` calls. Instead, the handler must first load
the whole `[M_last, current_ym + N_FUTURE_MONTHS]` range in one `BatchGetItem`, or in a few
`Query` calls on the `yearMonth` partitions. It puts the result in a Python
`dict[(yearMonth, categoryId), carriedAmount]`, and then does every walk-back in memory. This applies to
both of these:

- The densify step at the month change, which walks back from each `M` to find an earlier row.
- `GET /api/budget/{future_ym}` and `GET /api/summary?month={future_ym}`, which walk back for each
  active category to find the target.

### Category lifecycle hooks

- **Create** (`POST /api/categories`) — the body must hold an `initialTarget` that is not zero and
  not negative. If `current_ym` is not dense, the handler densifies it first. It then writes a row
  at `(current_ym, newCategoryId, initialTarget)`, so that the new category appears at once in a
  summary of the kind Spec 1 describes. That row then takes part in a later walk-back for a future
  month. A new category with `initialTarget=$50` therefore shows `$50` in every future editable
  month, until the user sets a different amount.
- **Deactivate** (`POST /api/categories/{id}/deactivate`) — this returns
  `affectedMonths: [yearMonth, ...]`. It lists every **future** month with its own value for this
  category. With `confirm: true`, the transaction deletes those future rows, and it writes one
  `CLEAR` or `UNPIN` audit entry for each amount it drops. The budget-target audit trail therefore stays
  complete — see **Audit scope**. The app leaves the past dense rows as they are, in the current
  month, the grace month, and every locked month. The history therefore stays true, as Spec 2
  requires. The deactivation sets `deactivatedYearMonth` to the current month in ET. A deactivate
  of a category that is inactive already changes nothing, so the stored month stays. A category
  that was inactive before this attribute existed has no month.
- **Reactivate** (`POST /api/categories/{id}/reactivate`) — this changes the flag back, and removes
  `deactivatedYearMonth`. It does not
  restore a future value that the deactivation dropped. The category joins the active set again. The
  next densify step, or any write to the current month, then treats it like a new category for
  that month.

### Pinned values (Spec 58)

A Budget row and a recurring income can each hold **two values**:

| | Budget row | Recurring income (PlannedIncome) | Later months |
|---|---|---|---|
| Carried value | `carriedAmount` | the recurring income itself | copy it |
| Pinned value | `pinnedAmount` | `pinnedRecurringIncome` (a whole recurring income) | never see it |

- **What a month shows:** its pinned value if it has one, else its carried value, else
  the carried value from the walk back (`effective_value()` in `budget/densify.py`).
- **The densify step and the walk back read carried values only.** The densify adapters
  (`BudgetDensifyAdapter`, `RecurringIncomeDensifyAdapter`) give them through `scan_stored_values()`, and
  give the pinned values through `scan_pinned_values()`. When the densify step fills the
  carried value of a month, `put_stored_value()` keeps a pinned value that the row already
  has.
- **A future month can hold a row with only a pinned value,** and no carried value. The month then
  inherits its carried value, and `laterCarriedChanges` leaves the row out.
- **The writes of a budget target:**
  - `/replace` (a dense month): each target sends its carried value, as before. A `pinnedAmount` key
    sets the pinned value (a value) or clears it (`null`). Without the key, the stored one
    stays.
  - `/update` (a future month): each of the two keys is optional. A value sets it, `null` removes it,
    and a missing key does not change it. A row with neither value is deleted.
- **The writes of a recurring income:** two more actions, in `/replace` and in `/update`, each with
  a `plannedIncomeId`. `SET_PIN` sets the pinned value, and `CLEAR_PIN` removes it. `SET` and `CLEAR`
  change only the carried value, and keep the pinned value. An entry with neither value is deleted.
- **The frontend** sends "From this month on" as the carried value plus a cleared pinned
  value, and "This month only" as the pinned value alone.
- **The audit log** writes `PIN` and `UNPIN` (and the `RECURRING_INCOME_` forms) for a pinned change. The `changes` payload names `pinnedAmount` or `pinnedRecurringIncome` for a pinned change.
- **The responses:** a future budget target has `carriedAmount`, `inherited`, and `pinnedAmount` when
  present. A recurring income entry has the fields that the month shows, plus
  `carriedRecurringIncome` and `hasPinnedRecurringIncome`.

### Edge cases

- **A new category, with no history.** The densify step finds no row to walk back to, so it writes
  `carriedAmount=0`. The category then appears in the current month with a `$0` target. No amount
  is ever `null`.
- **An own value equal to the inherited value.** The app permits this, and it warns the user. See
  **Update write semantics** and `matchesInheritedValue`. The server writes the value as asked.
- **An own value stays through the month change.** When a future month with its own value becomes
  the current month, the densify step finds the row already in place, and leaves it. It is then a
  normal dense row.
- **An own value on a category that the user deactivates before the future month arrives.** The
  deactivation deletes it, as above. The row can survive if the user got past the confirm
  step, for example by a direct call to the API. The densify step then ignores it when that month
  arrives, because the app does not densify an inactive category. While the month stays editable,
  no summary shows the lost row. The Spec 5 rule for an editable month shows only the active
  categories, and the categories with transactions. When that month locks, the Spec 5 rule for a
  locked month applies, and the lost budget row appears in the summary with `$0` of actuals. To
  remove it for ever, make the category active again and deactivate it in the normal way, or hard
  delete the category.
- **Two tabs that change the same thing.** The last write wins. There is no ETag and no version
  check. This is acceptable for one household.

### The generic densify step

`budget/densify.py` does not import any table class. It works on a small protocol,
`DenseSparseStore`, where each row is `(yearMonth, key, value)`, and each caller passes the
active keys:

- `BudgetDensifyAdapter(budget_table)`: the key is a `categoryId`, and the value is the carried amount.
  The cold-start value is `0`.
- `RecurringIncomeDensifyAdapter(planned_income_table)`: the key is a `plannedIncomeId`, and the
  value is the carried recurring income. It reads only the `REC#` items, so a one-time income never
  carries forward. The keys are every recurring income in the table. The store writes nothing for a
  month after the `endMonth` of the value.

`_ensure_hydrated()` and the scheduled Lambda densify both tables. `compute_summary()` and
`compute_income_plan()` use the shared walk-back functions (`walk_back_for()`,
`value_at_or_before()`).

## Income Plan and Left to Assign

### Income sources and planned incomes

An **income source** is who pays the household, such as a job, a bank, or a landlord business
(`IncomeSource-{stage}`). It holds no money. It has one or more owners, the same as an account, so
a joint source has two. A person can own any number of them, and the app does not delete a person
who still owns one. The label of a source is real data, so it lives only in DynamoDB, and never in
the code.

A **planned income** is money that one month expects (`PlannedIncome-{stage}`). It is one of two
kinds, and both have a label, a gross amount, and deductions:

- A **recurring income** (`REC#{ULID}`) repeats each month, such as a salary or the rent of one
  property. It has an income source, and one source can have many recurring incomes. It has the
  same id in each month, and obeys the month rules of a Budget row: dense past and current months,
  sparse future values, carry-forward, the grace period, the lock, the admin override, and an audit
  entry with an explanation for each change. A rename starts in the month where it is made, the same
  as a change of amount.
- A **one-time income** (`ONE#{ULID}`) is money in one month only, such as a bonus, an RSU vest, a
  tax refund, or a third paycheck. Its income source is optional. It never carries forward, and the
  densify step never copies it.

The money fields are `gross` and `deductions: [{label, kind, amount}]`. The order of the deductions
is the display order.

- The deduction kinds are `TAX`, `PRETAX_SAVINGS`, `PRETAX_BENEFIT`, and `POSTTAX_SAVINGS`. They are
  for display only. No calculation uses them.
- `net = gross − sum(deductions)`. For a recurring income, `monthlyNet = net × the times per month
  of its frequency`. The app calculates both on each read, and never stores them.
- The rules: `gross >= 0`, each deduction amount `>= 0`, `net >= 0`, and no label is empty. A
  deduction is optional, so for interest or a gift the gross amount is the net amount.
- Two recurring incomes are equal when every field is equal. A write of an equal value does
  nothing, and makes no audit entry.

The frequency of a recurring income sets the times per month that the plan counts it: weekly 4,
every two weeks 2, twice a month 2, and monthly 1. This is an estimate. A weekly income pays 5
times in some months, and an income that pays every two weeks pays 3 times in two months of each
year. Put an extra paycheck in the plan as a one-time income. The frequency is part of the value
that carries forward, so a change of frequency starts in the month where it is made.

**The end month.** A recurring income can hold `endMonth` (YYYY-MM), the last month that counts it.
A later month does not show it or count it, and the densify step does not copy it there. The end
month is part of the value, so it carries forward like the other fields. Without the admin override:

- An `endMonth` before the current month cannot be set. An `endMonth` before the month of the
  write cannot be set either.
- An end is locked once its month has passed, so the value of an ended income cannot change.
- A restart is a new recurring income, with a new id.

The admin override permits anything, also a past `endMonth`. The admin accepts the risk to these
rules. A `SET` of the value that the month holds already changes nothing, so these rules skip it.
`/replace` must send each recurring income of the month, also one that ended last month, so this
keeps the grace month editable.

**Why a separate table, and not more rows in `Budget-{stage}`?** The SK of the Budget table is a
`categoryId`. The `/replace` body rule, the summary, the hard delete, and the densify step all read
each row of a month as a category row. A separate table keeps each of them as it is.

### The month of an income plan

`GET /api/income/{YYYY-MM}` returns one month:

```
{
  "yearMonth": "2026-11",
  "state": "EDITABLE" | "GRACE" | "LOCKED",
  "recurring": [
    {
      "plannedIncomeId", "incomeSourceId", "label", "frequency", "gross", "deductions": [...],
      "sourceLabel", "owners", "sourceSortOrder",
      "net",                     // one payment
      "monthlyNet",              // net × the times per month of the frequency
      "carriedRecurringIncome",  // the value that carries forward, or null
      "hasPinnedRecurringIncome",        // true if the month shows a pinned value
      "inherited"                // future months only: the carried value comes from the walk back
    },
    ...
  ],
  "oneTime": [{ "plannedIncomeId", "label", "incomeSourceId"?, "gross", "deductions", "net" }, ...],
  "plannedNetIncome": number
}
```

`plannedNetIncome = sum(monthlyNet of each recurring income that counts in the month) + sum(net of each
one-time income)`. A current or past month shows each recurring income that it holds. A future month
shows each recurring income with its own value there, or a value from the walk back. A locked month uses its
own dense rows only, so its value never changes after the lock.

### Writes

`/replace` and `/update` copy the budget endpoints. The body key is `recurring`, a list of
`{action, plannedIncomeId?, recurringIncome?, explanation?}`, in place of `targets`. Each body
takes an optional `override`.

- An entry that changes a stored value needs an `explanation` that is not blank, and its audit
  entry uses it. An entry that changes nothing needs none. The handler applies the entries in order
  to a copy of the state, to find which entries change a value. It does this before the first write.
  A failure is a `400` with `entriesWithoutExplanation`, the index in `recurring` of each such
  entry.
- One edit of the user can be two entries, `SET` and `CLEAR_PIN`. Each entry changes a value, so
  each entry needs an explanation.
- The `/replace` body holds, for each recurring income with a carried value in the month: the
  entries of the change of the user, or one unchanged `SET` with no explanation.

- `SET` writes `recurringIncome`. With no `plannedIncomeId`, it creates a new recurring income from
  this month on.
- `CLEAR` removes the own carried value of a future month, so that it inherits again. It is for
  `/update` only.
- The rules of the end month apply to each change. `/update` takes an optional `override` for them.
- `SET_PIN` and `CLEAR_PIN` set or remove the value that only this month
  uses. See **Pinned values**.
- Each `plannedIncomeId` and each income source must exist.
- A new recurring income, or a move to a different income source, cannot name an inactive income
  source. A recurring income can keep its inactive income source, so `/replace` can still send it.
  The same rule applies to a one-time income. The admin override permits an inactive income source.
- `/replace` needs every recurring income with a value in that month. The response is the month.
- `/update` returns `{incomePlan: <the month>, warnings: {laterCarriedChanges, matchesInheritedValue}}`,
  the same two warnings as the budget `/update`.
- The `/one-time` route needs an `explanation`. A `plannedIncomeId` must start with `ONE#`.
- The deactivation of a source sets `endMonth` to the current month on each of its recurring incomes,
  so the current month keeps its plan. It drops their own values after the current month after a
  confirmation, the same as for a category. There is no hard delete for an income source.

### Left to assign

```
leftToAssign(M) = plannedNetIncome(M) − totals.budgeted(M)
```

`totals.budgeted` comes from the summary, so the two numbers use the same category membership.
`GET /api/summary` returns `income: {plannedNetIncome, leftToAssign}`. `GET /api/budget/{YYYY-MM}`
does not return it. The Allocations page fetches `GET /api/income/{YYYY-MM}`, and calculates the value
live from the form while the user types. The value never blocks a save, and no transaction changes
it. The frontend shows it in a different colour when it is not `$0`.

## Budget Treatments

Each transaction has a budget treatment (`budget/treatment.py`):

| Budget treatment | What | In the summary | Category |
|---|---|---|---|
| `BUDGET_IMPACTING` (absent means this) | a normal expense or refund | in its category | required |
| `OFF_BUDGET` | work travel that an employer pays back; a payment with money from a fund | in the Off-budget total only | optional |
| `SKIP` | paychecks, bonuses, interest, transfers, card payments | nowhere | none |

The rules for the fields of a transaction, on a create, an update, and a commit:

- `budgetTreatment = BUDGET_IMPACTING` needs a `categoryId`. `budgetTreatment = SKIP` has no `categoryId`: the server
  removes one that the client sends.
- `accountId`, if present, must be an account in the Account table.
- `note`, if present, is at most 200 characters after a trim. An empty note is removed.
- A change of the budget treatment, the category, or the note obeys the usual editability rules.

The summary counts only BUDGET_IMPACTING rows, in each category and in the membership rules. An OFF_BUDGET
row with a category does not put that category on the summary. The `/replace` body rule reads
BUDGET_IMPACTING rows only. The summary response holds these totals:

```
"totals":              { "budgeted", "actual", "delta" },   // BUDGET_IMPACTING rows only
"offBudget":           { "actual" },                        // the OFF_BUDGET rows
"totalsWithOffBudget": { "budgeted", "actual" },            // budgeted = totals.budgeted
"income":              { "plannedNetIncome", "leftToAssign" }
```

The Off-budget total is below the TOTAL, and not in it. If it were in the TOTAL, the total delta
would always show an overspend that is not real. The summary page shows the Off-budget row and the
"Total + off-budget" row below the Total row. The ledger hides SKIP rows by default.

**No migration was necessary.** An absent `budgetTreatment` reads as BUDGET_IMPACTING, and every older row has a
`categoryId`, so every older row stays valid. An older paycheck in an "Income" category stays a
BUDGET_IMPACTING row until the user changes it to SKIP. A locked month stays as it is, unless an admin uses
the override.

The hard delete of a category deletes every transaction with that `categoryId`, an OFF_BUDGET row
too. A SKIP row has no category, so the hard delete never touches it.

## Hard delete semantics

`DELETE /api/categories/{id}` means something different from a deactivation. Of all the operations
on the life of a category, it is the only one that destroys data, that no one can undo, and that
the app audits. Use it when someone made a category by mistake, and it must not appear in any
historical record. Do not use it for "I no longer want to budget this". Deactivation is for that.

### Access

Only an admin can do this. The handler checks the `personal-finance-admin-{stage}` claim on each call. There
is no `override` flag. The admin group alone gives the right.

The Arrange mode of Allocations does not offer the hard delete. Only the Admin page does. The
sidebar shows the Admin item only when the JWT carries the `personal-finance-admin-{stage}` claim, and the
Admin page shows "Admin only" to any other user.

### Pre-flight (dry run)

`GET /api/categories/{id}?deletion_preview=true` returns a summary of the effect. It changes
nothing:

```
{
  "categoryId": "01HQ...",
  "name": "Coffee",
  "impact": {
    "budgetRows": 47,        // total Budget rows referencing this category
    "transactions": 312,     // total Transactions referencing this category
    "lockedMonthsAffected": 18,
    "auditEntriesReferencing": 89  // not deleted, but will become unresolvable
  }
}
```

The Admin page makes the admin read this preview first. Only then does it permit the call
that destroys the data.

### Destructive call

```
DELETE /api/categories/{id}
Body: {
  "confirm": true,
  "confirmName": "Coffee",       // must match Category.name exactly, case-sensitive
  "explanation": "..."           // required, non-empty
}
```

What the handler does:

1. It checks the `personal-finance-admin-{stage}` claim. If the claim is absent, it returns `403`.
2. It checks three things: `confirm` is `true`, `confirmName` equals the current `Category.name`,
   and `explanation` is not empty. If any check fails, it returns `400`.
3. It then does these four steps as one operation:
   a. Find and delete every Budget row with `categoryId = id`, in all year-months.
   b. Find and delete every Transaction row with `categoryId = id`, in all year-months.
   c. Delete the Category row.
   d. Write one `CATEGORY_HARD_DELETE` entry into the audit table, which has one partition. Set
      `PK="AUDIT"`, `sortId` to a new ULID, `changedAt` to now in UTC, `effectiveYearMonth` to
      `null`, `categoryId` to `id`, and also `explanation` and `user={sub, email, username}`. Set
      `override=true`, because only an admin can do this — see **Audit entry `override` field**.
      Set `changes={budgetRowsDeleted: N, transactionsDeleted: M, name: previousName}`.
4. It returns `200`, with the counts.

DynamoDB cannot make these steps atomic across tables. The handler therefore runs them in order,
and each one may fail. It writes the audit entry last, on purpose. If that entry exists, the whole
cascade finished, unless someone changed the data by hand. If the write of the audit entry itself
fails, the app tells the admin, and someone must repair the state by hand.

### Effects on history

A hard delete breaks Spec 2 for that category, and it does so on purpose:

- **A summary of a locked month** that held this category no longer holds it. The total actuals for
  those months fall by the amounts of the deleted transactions. This is the design. The admin has
  said that the category should never have existed.
- **An audit log entry** that names the deleted `categoryId` stays. This includes a past `CREATE`,
  `UPDATE`, `CLEAR`, `PIN`, or `UNPIN` entry for that category. The app can no longer find the name, so the UI shows
  `<deleted category {id}>`. A hover shows the original `Category.name`, which the app reads from
  the `changes.name` field of the `CATEGORY_HARD_DELETE` entry.
- **A transaction in a locked month** is deleted. This is the hardest part of the cascade. It is
  also the main reason to keep the hard delete for "this category should never have existed".

### Why not orphan transactions instead?

We thought about the other way: to set `categoryId = null` on each Transaction, and to keep the
rows. We rejected it for two reasons. First, it makes a state with no category, and then every
other part of the app must guard against it, in the summary totals, in the `/replace` checks, and
elsewhere. Second, it does not help the person who needs it. If the admin wants to keep the
transactions under a different category, the admin must move each one to a real category first,
and then hard delete a category that is empty. The present design makes that step necessary.

## Admin Operating Model

This section covers the whole experience of work as an admin. It shows how a person becomes an
admin, how an admin turns the override on in the frontend, what each kind of change looks like
with it, and what the Admin page holds. For the API rules on the `override` flag and the
JWT claim, see **Editability and the Admin Override > Admin override**, above.

### Bootstrap

The CDK makes the `personal-finance-admin-{stage}` Cognito group in `Platform-{stage}-AuthStack`. The
group is **empty after a deploy**. The person who deploys adds themselves, and anyone else who
needs admin rights, with this command:

```
aws cognito-idp admin-add-user-to-group \
  --user-pool-id <pool-id> \
  --username <email> \
  --group-name personal-finance-admin-{stage}
```

The new admin must sign out and sign in again. The new JWT then carries the `cognito:groups` claim.
The app has no page to give or to remove admin rights. This happens rarely, so the AWS CLI stays
the correct tool for it.

### Session model

The app shows a **Use admin override** button **only when the JWT carries `personal-finance-admin-{stage}`**.
The button is in the "Locked month" banner of each page. The override has two states: Off, which is
the default, and On. The pressed button says "Override on".

- **It starts Off** on each page load, in each new tab, and after each sign-in. The state belongs
  to **one tab**. It lives in `useState` only. The app never puts it in `localStorage`, in
  `sessionStorage`, or in a cookie.
- **It lasts for one page and one month.** It goes off when the path changes, or when the month in
  `?month=` changes. A change of `?view=` on Allocations keeps it, because the two modes are one
  page.
- One click turns it on, and one click turns it off. There is no second sign-in, and no confirm
  box. The friction belongs to each action instead.

### Visual treatment

The pressed button, in the warn colour, shows that the override is on. It is on the page that the
override applies to. The override ends at each change of page or month, so it cannot stay on by
mistake.

A user in `personal-finance-admin-dev` is an admin in dev only. To make that user an admin in prod, someone
must add them to `personal-finance-admin-prod` as well. The server enforces this. The Lambda reads its
`STAGE` environment variable on each request. It then rejects an override or a hard delete when the
JWT does not carry the group for that stage.

The frontend builds the same group name from a stage value. The deploy puts that value into
`config.json`. The override button and the Admin item of the sidebar therefore appear only when
the user holds the claim for that stage.

## Accounts for the Budget

The CSV import uses two optional fields of an account, which the user sets on the Accounts page:

- `cashFlowRole`: `SPENDING`, `HOLDING`, `EXTERNAL`, or `NON_CASH`. Absent means the default for the
  account type, so every account has a role.
- `accountNumberLastFour`: a list of 4-digit strings, the last four digits of the account number.
  The import uses them to find the other side of a transfer.

| Account type | Default cash flow role |
|---|---|
| `checking`, `credit_card` | SPENDING: expenses are paid from it |
| `savings`, `brokerage`, `529`, `530a`, `401k`, `403b`, `roth_ira`, `traditional_ira`, `hsa`, `other_asset` | HOLDING: money is kept in it |
| `mortgage`, `other_liability` | EXTERNAL: money that goes to it leaves the household |
| `real_estate`, `vehicle` | NON_CASH: it holds value, but no money moves in or out |

Only a SPENDING or HOLDING account can take a CSV upload.

**The `credit_card` type and the `debt` class.** A credit card is a liability with the fixed asset
class `debt`, and it has no loan terms. `debt` is the fixed class of every liability: `mortgage`,
`other_liability`, and `credit_card`. An asset account can never choose it. The user can set
`excludedFromNetWorth` on a credit card, to keep its balance out of the net worth.

Before the `debt` class, a liability had the fixed class `other`. A one-time migration moved the
stored data of both stages to `debt`.

## LLM-Driven CSV Import (`budget/csv_import/`)

Each upload belongs to one **account**, which the user chooses. The account needs the cash flow role
SPENDING (checking, a credit card) or HOLDING (a savings fund, a brokerage, an IRA). See **Accounts
for the Budget**.

The upload sends as little data as possible to the Anthropic API. Each call reads the API key from
SSM:

1. **Find the columns.** `detect_column_types()` finds a type for each column locally: date,
   number, or text. `map_columns()` sends the header row and the types, and no cell values. The LLM
   returns `date`, `description`, `amount`, an optional `bankCategory`, and an optional
   `amount_invert`.
2. **Set the sign.** The app stores money out as positive. After the LLM's `amount_invert`, a
   local check flips every sign when most rows of a spending account came in negative
   (`spending_account_needs_flip()`). The "flip all signs" button on the review screen sends the
   file again with `flipSigns: true`. The response reports all three in `signCheck`.
3. **Give a kind and a category.** `categorize_transactions()` sends each unique description one
   time, with the active category names. Each LLM call holds at most 50 descriptions. It returns a
   `kind` (expense, refund, income, card_payment, own_transfer) and a category for each one, and
   maps them back to every row. An answer that the token limit cuts off is an error.
4. **Suggest a budget treatment.** The import finds the other side of each row (see below). The
   direction table then gives the budget treatment. A transfer between two own accounts counts one time
   at most, on the side where the money leaves a spending account.
5. **Mark duplicates.** Each row gets a fingerprint (see below). A row whose fingerprint is in the
   table already is a duplicate.

The upload loads the saved transactions of each upload month, and of the month before and after
it, for the duplicates and the pair match. The bank category and the amounts never go to the LLM.

The code names no model. `latest_haiku()` in `claude_models.py` asks the Anthropic Models API for
the newest active model in the Haiku line that supports low effort, so the import moves to a new
Haiku without a code change. Each call asks for low effort, because the API Gateway stops waiting
after 30 seconds, and the model thinks less at low effort. The HSA receipt reader uses the same function. If the Models API fails, or if it lists no
active Haiku, the upload fails. A refusal from the model also fails the upload.

### The other side of a row

After the sign step, an amount is positive for money out and negative for money in, from the point
of view of the upload account. The other side is the outside world, or one of the user's own
accounts. These checks run in order, and the first one with an answer wins. Each row records the
check in `suggestedBy`:

1. **PAIR.** A saved transaction in a different account, with the opposite sign, the same absolute
   amount, and a date at most 4 days away. With one candidate, the other side is that account. With
   more than one, the row is marked, and the import does not choose. The same upload cannot hold
   the other side, because all its rows belong to one account.
2. **ACCOUNT_NUMBER.** A 4-digit group in the description that is in the `accountNumberLastFour` of
   exactly one other account.
3. **BANK.** The bank category of the row, from a short list of generic bank words, such as
   "payroll", "transfer", or "card payment".
4. **LLM.** The kind that the categorization gave the description.
5. **DEFAULT.** No check gave an answer.

An EXTERNAL or NON_CASH account, such as a mortgage, counts as the outside world.

### The direction table

| Upload role | Money | Other side | Suggested budget treatment | Mark for review? |
|---|---|---|---|---|
| SPENDING | out | outside | BUDGET_IMPACTING, LLM category | only if no category |
| SPENDING | out | SPENDING account (pair, account number) | SKIP | no |
| SPENDING | out | HOLDING account (pair, account number) | BUDGET_IMPACTING, LLM category | yes, if the LLM gave no category |
| SPENDING | out | own account, role unknown, LLM says `card_payment` | SKIP | no |
| SPENDING | out | own account, role unknown, LLM says `own_transfer` with a category | BUDGET_IMPACTING, that category | **yes** |
| SPENDING | out | own account, role unknown, no category | SKIP | **yes** |
| SPENDING | in | outside, LLM says `refund` | BUDGET_IMPACTING, LLM category | only if no category |
| SPENDING | in | outside, income | SKIP | no |
| SPENDING | in | any own account | SKIP | no |
| HOLDING | out | outside | OFF_BUDGET | no |
| HOLDING | out | any own account | SKIP | no |
| HOLDING | in | anything | SKIP | no |
| any | any | unknown | SKIP, reason `unknown_direction` | **yes** |

When the import is not sure, it suggests SKIP and marks the row. A missed savings transfer shows as
a `$0` actual in a savings category, and the user sees it. A double count is hard to see.

### Fingerprints

```
fingerprint = sha256(accountId | transactionDate | amount | normalizedDescription | n)
```

- `normalizedDescription` is the description in upper case, with each run of white space replaced
  by one space.
- `n` is the count of earlier rows in the same file with the same first four values. Two real
  coffees on the same day, for the same amount, then get different fingerprints.
- A row from before fingerprints has none, so it never matches. The first upload of a date range
  that overlaps an older upload can therefore make a copy. The user must look for this one time.

### Upload response shape

```
{
  "accountId": "01J...",
  "signCheck": { "llmInverted": bool, "locallyFlipped": bool, "userFlipped": bool },
  "columnMapping": { "date", "description", "amount", "bankCategory"?, "amount_invert"? },
  "transactions": [
    {
      "transactionDate", "description", "amount", "categoryId", "categoryName", "accountId",
      "budgetTreatment": "BUDGET_IMPACTING" | "OFF_BUDGET" | "SKIP",
      "suggestedBy": "PAIR" | "ACCOUNT_NUMBER" | "BANK" | "LLM" | "DEFAULT",
      "pairWith": { "yearMonth", "sortId" } | null,
      "fingerprint": "…",
      "duplicate": bool
    }
  ],
  "validations": [
    { "index": 0, "issues": ["missing_category", "locked_month"],
      "review": ["no_pair_found", "llm_guess", "many_pairs", "unknown_direction"] }
  ]
}
```

An **issue** blocks the commit. `missing_category` applies to a BUDGET_IMPACTING row with no
category, and to each row with a category that does not exist or is deactivated. `locked_month`
applies to a row in a LOCKED month. A **review reason** does not block the commit. It puts the row
in the "For review" table of the Import page.

The upload changes the date of each row to `YYYY-MM-DD`. It reads the common bank formats, such as
`03/15/2026`. A CSV row with too few columns, a date that the code cannot read, or an amount that is
not a number, is **dropped with no error**. If no row is left, or the file has no data row, the
upload returns `400` with the text "The file has no transactions" (`NO_ROWS_MESSAGE`). The Import
page shows its empty state for that text. If the LLM cannot find the three columns, the upload also
returns `400`. The fingerprint of a row uses the date text of the file, so a second import of an old
file still finds the rows that the app saved before.

The Import page shows five tables: "For review", "Budget", "Skip and Off-budget", "Already imported",
and "Removed". A duplicate row goes to "Already imported", and the commit never sends it. The user can
change the budget treatment, the category, and the note of each row before the commit.

### CSV commit semantics

`POST /api/transactions/commit` takes the whole batch in one request. At the API level, the commit
is all or nothing:

```
POST /api/transactions/commit
Body: {
    "rows": [{ "transactionDate", "description", "amount", "categoryId" }, ...],
    "override": false
}
```

What the handler does:

1. It runs `editability(row.transactionDate.yearMonth, now)` for every row.
2. If any row is LOCKED, and no override applies, the response is `409 Conflict`. It reports the
   fault on each row, and the app **writes no rows**. An override does not apply when the client
   did not ask for one, or when the JWT has no `personal-finance-admin-{stage}` claim.
3. If every row passes, or an override applies, the app writes every row. It writes to the
   Transactions table with `BatchWriteItem`. If the retries for a part-written batch run out, the
   request returns `500`.

**A retry is safe for CSV rows.** Just before it writes, the commit loads the months of the batch
and drops each row whose fingerprint exists, and it lists them in `skippedDuplicates`. A retry
after a `500` therefore writes only the rows that are not there yet. Two commits at the same time
can still both write; that is acceptable for one household. A row with no fingerprint (a manual
row, or a row from before fingerprints) is never dropped.

The older path, `POST /api/transactions`, stays. The UI uses it to add one transaction. It is not
the path for a CSV commit.

## Environment Variables

### Budget Handler Lambda

```
+-----------------------------+-----------------------------------+
| Variable                    | Purpose                           |
+-----------------------------+-----------------------------------+
| STAGE                       | "dev" or "prod"; builds the admin |
|                             | group name                        |
| CATEGORY_GROUP_TABLE_NAME   | DynamoDB CategoryGroup table      |
| CATEGORY_TABLE_NAME         | DynamoDB Category table           |
| BUDGET_TABLE_NAME           | DynamoDB Budget table             |
| TRANSACTIONS_TABLE_NAME     | DynamoDB Transactions table       |
| BUDGET_AUDIT_LOG_TABLE_NAME | DynamoDB audit log table          |
| PROFILE_TABLE_NAME          | DynamoDB Profile table            |
| ACCOUNT_TABLE_NAME          | DynamoDB Account table            |
| NETWORTH_SNAPSHOT_TABLE_NAME| DynamoDB NetWorthSnapshot table   |
| NOTE_TABLE_NAME             | DynamoDB Note table               |
| USER_POOL_ID                | Cognito user pool, for the name   |
|                             | of the user who saves the note    |
| INCOME_SOURCE_TABLE_NAME    | DynamoDB IncomeSource table       |
| PLANNED_INCOME_TABLE_NAME   | DynamoDB PlannedIncome table      |
| SSM_API_KEY_PARAM           | SSM path to the Anthropic API key |
| APP_NAME                    | "personal-finance", for the       |
|                             | access check of the groups        |
| COGNITO_CLIENT_ID           | The Cognito client of the stage,  |
|                             | for the sign-in routes            |
| COGNITO_HOSTED_ORIGIN       | The origin of the hosted page,    |
|                             | for the code exchange             |
+-----------------------------+-----------------------------------+
```

The scheduled densify Lambda gets `CATEGORY_TABLE_NAME`, `BUDGET_TABLE_NAME`,
`PLANNED_INCOME_TABLE_NAME`, and `STAGE`. It can read the Category table, and it can read and write
the Budget and PlannedIncome tables.

Every environment variable goes through `get_env_var()`. That function raises an error if the value
is absent or blank.

## Frontend (`web/personal-finance/`)

React and TypeScript, built by Vite. The router is React Router 8 (`react-router`), as a data router
(`createBrowserRouter`), because the leave guard needs `useBlocker`.

The code that every app uses is in `web/shared/src/`, the package `@corderohq/shared`. The app imports
it as `@corderohq/shared/...`. A Vite alias and a TypeScript `paths` entry point that name at the
source, so Vite compiles the shared code as a part of the app, and the shared package has no build.
In the list below, `ui/`, `styles/`, `hooks/`, `theme.ts`, `auth.ts`, the sign-in pages, and the
general components are in `web/shared/src/`.

- `App.tsx` builds the router from `app/routes.tsx`. `AdminProvider` wraps the router.
- `app/FinanceShell.tsx` gives the finance links to the shared shell, `shell/AppShell.tsx`. The
  shell has the sidebar and the main area. The sidebar starts with the app switcher, and its footer
  holds the name of the user, the theme button, "Add a passkey", and "Sign out". The dev banner is a
  thin strip above the shell, in dev only.
- The app switcher (`shell/AppSwitcher.tsx`) is the CorderoHQ brand as a button. It lists the
  current app and each other app of the stage that the groups of the user open
  (`all-access-{stage}` or `{app}-{stage}`), with a link to its site. The URLs come from `appUrls`
  in `config.json`. The shared sign-in of the stage signs the user in on the other site.
- `theme.ts` stores the theme in `localStorage["chq-theme"]` and sets `data-theme` on `<html>`.
  The default is light. `main.tsx` sets it before React renders.
- `styles/tokens.css` holds each design value as a CSS custom property, for both themes.
  `styles/base.css` holds the reset, the body font, and the focus ring. `styles/fonts.css` declares
  Mioya, from `assets/fonts/mioya/`. Instrument Sans and Fraunces come from their `@fontsource-variable`
  packages.
- A component keeps its styles in a CSS Module next to it. `styles/type.module.css` holds the label
  style and the figure style, and `styles/table.module.css` holds the table classes. A page never
  writes a colour, a font, or a border value.
- The app has a phone layout at a width of 760px or less. Each CSS Module holds its phone rules in a
  `@media (max-width: 760px)` block. There are no separate phone components. On a phone, a top bar
  with a menu button replaces the sidebar, and the button opens the sidebar as a drawer. The controls
  are 44px high, the KPIs wrap onto two or three columns, and the save bar goes from edge to edge.
- A table with the `stack` class of `styles/table.module.css` becomes a list of blocks on a phone.
  Each row is a CSS grid or a flex row, and the page gives each cell its place. A cell with
  `data-label` shows that label before its value, because the column heads do not show. The Net Worth
  balances table does not stack. It scrolls to the side, with the account column fixed.

The shared parts of the new pages:

- `ui/` holds the primitives with no domain knowledge: `Button`, `IconButton`, `Icon`, `Field`,
  `TextInput`, `Select`, `MoneyInput`, `ChoiceTile`, `SegmentedControl`, `Switch`,
  `Tag`, `Toggletip`, `Kpi`, `ProgressBar`, `EmptyState`, `InlineConfirm`, `ErrorNotice`,
  `Pagination`, and `MoveButtons`. `MonthPicker` uses the finance month rules, so it stays in the
  `ui/` folder of the finance app.
- `PageHeader`, `SaveBar`, and `LeaveDialog` are in the shared `components/`. The finance
  `components/` holds the parts that know the domain: `MonthStepper`,
  `MonthStateTag`, `LockedMonthBanner`, `Money`, and `CarryMarker` (the
  pin or arrow icon before an amount: "This month only" or "Changes here, carries forward").
- `features/` holds the new pages, one folder for each page. A pure `*.logic.ts` file next to the
  page holds its rules. `features/summary/` is the Summary page. `features/allocations/` is the
  Allocations page, with its two modes: Allocate (`AllocateView`) and Arrange (`ArrangeView`).
  `features/shared/groupCategories.ts` puts category rows into their groups, in the order of the
  groups and of the categories, and `features/shared/carryMarker.ts` holds the rule for the marker.
- The shared `hooks/` holds `useAsyncData` (the data of a page), `useDraftMap` (a draft for each
  changed row), `useSavedFlash` (the "Saved …" message), and `useLeaveGuard` (the question before the
  user leaves a page with unsaved work). `useMonthParam` stays in the finance `hooks/`.
- In dev, `/kit` shows each shared part in each state, in both themes. The sidebar has a "UI kit"
  link in dev only.

The unit tests use Vitest. They test only pure modules, such as `format.ts`, `hooks/draftMap.ts`,
and the `*.logic.ts` files.
Run `npm test` from `web/`. It runs the tests of each package of the workspace.

The routes:

| Path | Page |
|---|---|
| `/` | Summary |
| `/allocations` | Allocations, Allocate mode |
| `/allocations?view=arrange` | Allocations, Arrange mode |
| `/income` | Income |
| `/transactions` | Transactions |
| `/transactions/import` | Import CSV |
| `/notes` | Notes |
| `/net-worth` | Net Worth |
| `/net-worth/record` | Record month |
| `/accounts` | Accounts |
| `/household` | Household |
| `/audit-log`, `/admin` | Audit log, Admin tools |
| `/login`, `/callback` | The sign-in page, the callback of the Cognito hosted page |

The old paths `/budget`, `/categories`, and `/upload` redirect to the new paths. Summary,
Allocations, Income, Transactions, and Record month read the month from `?month=YYYY-MM`
(`hooks/useMonthParam.ts`). With no value, the month is the current month in ET. The sidebar links
between Summary, Allocations, and Income keep the month.

Each page is in `features/`. The shared `pages/SignInPage.tsx` is the sign-in page, and `pages/CallbackPage.tsx`
finishes a sign-in on the hosted page. They and `pages/ConfigError.tsx`, the screen when
`config.json` does not load, are outside the app shell. `pages/RequireAuth.tsx` sends a user with no
session from the shell to the sign-in page. In
dev mode, `components/DevBanner` and `components/DevSimulationInfoModal` control and explain the
simulated date.

`features/household/` is the Household page. It lists each person, with the birth month, the
income sources, and the accounts of the person. Inactive accounts and deactivated sources count,
because the server refuses the delete of a person who owns anything. The adds, the edits, and the
removes collect in a draft, and the save bar saves them. `household.logic.ts` makes the save steps:
the deletes, then the changes, then the new people.

`features/accounts/` is the Accounts page. It shows two tables, Assets and Liabilities, with an edit
panel under the row in edit. Each change goes into a draft: a field edit, a new account, a
deactivation, a reactivation, or a move. `accounts.logic.ts` compares the draft with the server
list and makes the save steps: the creates, the updates, the deactivations and reactivations, then
one reorder request with every account. A create is two requests, because the create route takes
no cash flow role and no last four. The page puts the new id into the draft after the first
request, so a second Save never creates the account again.

`features/networth/` is the Net Worth page. It reads the history, the profiles, and the month view
of the newest month. It shows the KPIs of the newest month, a line chart and a table for the range
(12M, 3Y, or All), and the assets of the newest month by class. `networth.logic.ts` holds the rules.
"Invested" is the total assets minus the real estate accounts that count in net worth. The class
values use the carried value of a class with no stored value. "Change this year" compares with
December of the year before, or with the first month of the year when that December has no record.
The chart axis uses steps of 1, 2, 2.5, 5, or 10 times a power of ten, and does not have to include
zero. A month with no record is not in the chart or the table.

`features/record-month/` is the Record month page, at `/net-worth/record?month=`. It shows each class of
each account in the month view, with the carried value of an earlier month. A stored value shows in
its input. An empty input shows the carried value in grey, and Save sends that value. This also
applies to an input that the user empties. One save sends each class of each account: the typed
value, or else the stored value, or else the carried value. A class with none of them is not in the
request. `recordMonth.logic.ts` holds the rules.

`features/income/` is the Income page. It shows a card for each income source, with the recurring
incomes of the month, and the one-time incomes of the month. A change of a recurring income is a
pending change in the save bar. It applies "From this month on" (`SET`) or "This month only"
(`SET_PIN`). In a dense month, the save sends each recurring income again in the `/replace` body.
The income sources and the one-time incomes save at once. A source whose incomes have pending
changes cannot be deactivated until the user saves or discards them. `income.logic.ts` holds the
rules. `components/OwnerTiles` and `components/DeductionRows` are the owner tiles and the deduction
rows of its forms, and `features/shared/ownersText.ts` makes the owners text, such as "Joint".

`features/transactions/` is the Transactions page. The month comes from a select in the filter bar,
and all the other filters work in the browser. The add form and the edit row share one form, and
each change saves at once with only the changed fields. A new date can move a row to a different
month. `components/TypeTiles` and `components/CategorySelect` are the type tiles and the category
select of its form. The main area of Transactions and Import CSV is 1220px wide, for their tables.

`features/import/` is the Import CSV page. It has three steps: Upload, Review, and Done. The review
puts each row in one of five tables: "For review", "Budget", "Skip and Off-budget", "Already
imported", and "Removed". `import.logic.ts` gives each row at most one flag, from the issues and the
review reasons of the server. A row stays in "For review" until the user accepts or removes it. A
409 from the commit uses the index of a row in the sent list, and the page maps it back to the row.
The commit bar is the `SaveBar` with its own texts.

`types.ts` holds the response types. `parsers.ts` checks each response at run time before the
page uses it, so a new field in a response needs a change in both files.

The shared parts are `auth.ts`, which holds the sign-in, the hosted-page fallback, and the refresh,
and permits one refresh at a time,
and `api.ts`, which holds the typed wrappers.

The CDK stack sends the build output to S3 with a `BucketDeployment`. That step also writes a
`config.json` beside it, which holds the Cognito domain, the Cognito region, the client ID, and the
stage. One bundle
therefore works in every stage. The stage value is what lets the frontend build the
`personal-finance-admin-{stage}` group name it expects.

### Own-value indicator

For any year-month later than the current one, the server adds an `inherited: bool` flag to each
summary row and each budget row. The frontend draws a row with its own value (`inherited: false`)
differently, with a coloured dot or a chip. The user can then see at once which targets hold, and
which ones carry forward (Spec 17). When such a year-month becomes the current, grace, or locked
month, the server stops sending the flag. The row is then a normal dense row.

When the user saves a future value, the response holds `warnings.laterCarriedChanges` and
`warnings.matchesInheritedValue`. The UI shows a box with these warnings, and two buttons: "Keep
them" and "Clear the later values". It reports success only after the user chooses.

### Audit log page

`features/audit-log/AuditLogPage` calls `GET /api/audit-log?limit=N`. The user sets `N` in the UI.
The default is `10`. The server refuses a limit that is not a whole number from 1 to 200 with a
`400`. The page shows the most recent entries, and it marks each entry that the admin override made.

### Notes page

`features/notes/NotesPage` calls `GET /api/notes` and `PUT /api/notes`. The page shows the note as
formatted Markdown with `react-markdown` and `remark-gfm`. The library never renders raw HTML. The
page also drops each image, and keeps only `http` and `https` links. Edit changes the formatted note
into a text box, and the save bar holds Cancel and Save. Save stays off when the text did not change
or when it has more than 50,000 characters. The page loads in its own chunk, because the Markdown
library is large. See **The household note**.

### Admin page

`features/admin/AdminPage` holds the hard delete of a category, for an admin only. It
shows the deletion preview, asks for the exact name of the category and an explanation, and asks
again before the delete. The server needs `confirm: true`, the exact name, and an explanation of at
most 1,000 characters.

## Testing

The Python unit tests are in `lambda/tests/`. These files hold the budget tests:
`test_personal_finance_handler.py`, `test_budget_auth.py`, `test_budget_categories.py`,
`test_budget_category_groups.py`, `test_budget_budget.py`, `test_budget_densify.py`,
`test_budget_editability.py`, `test_budget_transactions.py`, `test_budget_summary.py`,
`test_budget_audit.py`, `test_budget_csv_import.py`, `test_budget_treatment.py`,
`test_budget_income.py`, and `test_budget_directions.py`. The net worth tests are in
`test_networth_*.py`. Every DynamoDB call and every Anthropic call is a mock (`MagicMock`). Run
`uv run pytest` from `lambda/`.

The CDK in `infra/` has no tests.

The frontend unit tests are the `*.test.ts` files in `web/personal-finance/src/` and
`web/shared/src/`. Run `npm test` from `web/`.

## Key Design Decisions

- **An enum for each fixed set of values** — A set of strings that the app stores or sends is a
  `StrEnum`, such as `BudgetTreatment`, `EditabilityState`, `AuditAction`, `CashFlowRole`,
  `PlannedIncomeKind`, `RecurringIncomeAction`, `PayFrequency`, `DeductionKind`, `TransactionKind`, `SuggestedBy`,
  `ReviewReason`, and `RowIssue`. A member is a `str`, so it compares equal to the stored string,
  and JSON and boto3 write its value. A set that never leaves the process is a plain `Enum`, such
  as `BankHint` and `SideKind`.

- **A plan-based budget** — Left to assign = planned net income − targets. The user wants a stable
  monthly plan. A cash-based plan needs work on each payday. The plan counts the same number of
  payments every month, so extra money (a third paycheck, a bonus, an RSU or DCFSA payout) is not in
  the plan unless the user adds a one-time income. The app shows no surplus for it, and gives no
  warning. The app does not track actual income, so a paycheck deposit is SKIP, and there is no
  "income" budget treatment.
- **Gross amount and each deduction are recorded** — The user can then see why the net amount is
  the number that it is. The app does not model a change of the net amount during the year, such as
  the 401k limit or the Social Security wage limit. The user changes the recurring income by hand.
- **A DCFSA is only a pre-tax deduction** — It has no link to a category, because the user can
  spend DCFSA money on any qualified expense.
- **No category balances** — No envelopes and no carryover. Money counts one time, when it goes into
  a fund. Money that leaves a fund is Off-budget.
- **The app saves every row of a CSV import, SKIP rows too** — The fingerprints and the pair match
  need them, and the user can change a row later.
- **No real data in the code** — The repository is public. Employer names, labels, and amounts live
  only in DynamoDB.
- **Import rules, remembered choices, and a stored column mapping are deferred** — They can fit in
  later as one more step before the LLM step.
- **The income plan obeys the budget's month rules** — A locked month shows the same left to
  assign amount for ever. One generic densify step serves both tables.
- **One budget treatment for "the budget must not count this"** — Off-budget covers work travel and
  payments from a fund. Skip covers money that is not an expense. Only Budget rows are actuals.
- **The boundary rule for the CSV import** — Money counts only when it crosses the boundary
  between the outside world, the spending accounts, and the holding accounts. When unsure, the
  import suggests Skip and marks the row, because a double count is harder to see than a missed
  transfer.
- **As little data to the LLM as possible** — Header names and column types for the mapping, and
  unique descriptions for the categories. No amounts, dates, or account names.

- **Two stacks** — The DynamoDB tables stay apart from the web stack. The data then survives a
  deploy of the app, and the prod removal policy can be `RETAIN` without a tie to the Lambda.
- **An amount is an integer in millionths** — Full precision, and no floating-point drift.
- **A ULID for each identifier** — It sorts by the time of creation, it hides nothing in a URL, and
  two writers need no agreement to make one.
- **A sparse future, and a dense present and past** — A value that the user wrote is the only
  Budget row that exists for a future month. The densify step writes the dense rows at the month change, from the cron job or
  from the fallback. The future therefore stays live, and it follows a change in an earlier month.
  A locked month stays a complete record on its own, and it needs no walk-back when the app shows
  it.
- **`POST` for every change, except the hard delete** — `POST` for a budget write, through
  `/replace` or `/update`, and for a transaction write. The body then survives CloudFront, and every
  request has one shape. The hard delete keeps the `DELETE` verb on purpose. It destroys data and
  only an admin can do it, so it deserves the verb that shows danger, although that breaks the rule
  used everywhere else.
- **The sign-in page in the app** — The daily sign-in uses a passkey with `USER_AUTH`. The password
  sign-in (the password, then the TOTP code) stays behind a footer link, and it uses the Cognito API
  with `USER_PASSWORD_AUTH`. The password goes to Cognito over HTTPS, as it does on the
  hosted page. SRP was the other choice. It keeps the password off the network, but it needs the
  Amplify package, and the gain is small for this app.
- **The hosted page for the rare steps** — A new password, the TOTP setup, and a password reset
  happen rarely, so the app sends the user to the Cognito hosted page for them. The hosted page
  uses the authorization-code flow with PKCE, with no client secret in the browser. The Lambda
  does the code exchange, so that it can set the refresh cookie.
- **An LLM finds the columns** — It reads a CSV from any bank, and the app needs no parser for each
  one.
- **An explanation for each budget change** — Every change writes an audit entry with a reason that
  a person can read.
- **Deactivation keeps the history, and a hard delete destroys it** — These are two different
  operations, and not two forms of one. Deactivation is the normal path for "I no longer want to
  budget this". It keeps every Budget row and every Transaction, it drops the future values when the
  user confirms, and the user can undo it. The hard delete is the admin operation for "this
  category should never have existed". It deletes every Budget row and every Transaction in all
  year-months, including the locked ones. It writes a `CATEGORY_HARD_DELETE` audit entry, and it
  breaks Spec 2 for that category on purpose. It needs the `personal-finance-admin-{stage}` group claim and a
  typed name, and only the Admin page offers it. Allocations cannot reach it.
- **The server computes editability** — The app works out the lock state and the grace state from
  ET, on each request that changes data. A client can therefore never make the backend write to a
  locked month. The `personal-finance-admin-{stage}` group claim is the only way to get an override, and the
  override flag means nothing without that claim.
- **One admin group for each stage** — `personal-finance-admin-dev` and `personal-finance-admin-prod` are two separate
  Cognito groups. An admin in dev is therefore not an admin in prod, even for the same person. This
  friction is deliberate, and someone must add the user to each group.
- **The CSV commit checks the whole batch first** — The endpoint checks every row before it writes
  any row, so no row for a locked month gets in. A failure part way through can leave some rows
  written, but a retry is safe: the fingerprints drop each row that the first try wrote.
- **The audit log holds budget targets only** — The app does not audit a change to a transaction.
  The schema stays simple, and it matches how the user reviews the data. What matters is that
  *budget against actual* is correct for a past month, and not a record of who edited which
  transaction.
- **A history of each category name** — A rename is always permitted, and it adds to the
  `nameHistory` list on the category row. A locked month can then find the name that was in use at
  the time. No Budget row and no Transaction row needs a copy of the name.

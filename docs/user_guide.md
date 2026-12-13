# User Guide

## Prerequisites

- The AWS CLI, set up with credentials for the target account
- Node.js 22.22 or later, for the CDK and the personal finance frontend
- Docker, because the CDK builds the Lambdas in a container during a deploy
- Python 3.13
- [uv](https://docs.astral.sh/uv/), the Python package manager

## Setup

```bash
# CDK dependencies
cd infra
npm install

# Lambda dependencies
cd lambda
uv sync

# Frontend dependencies: one npm workspace for every web app
cd web
npm install
```

## Deploy

**Build the frontends first.** The personal finance stack sends `web/personal-finance/dist` to S3,
and the HSA web stack sends `web/hsa/dist`, not the source. `npm run build` in `web/` builds both. If you skip the build, the deploy sends the previous build again.

**Do not use `npx cdk deploy --all`.** The app still holds the two legacy HSA stacks,
`HsaReceiptArchiverStack` and `HsaWebStack`. They run the live prod HSA system until the cutover.
They bundle the current code, so a deploy of them puts the new code in the old system. Name the
stacks that you deploy:

```bash
cd web && npm run build
cd ../infra
npx cdk deploy PlatformStack                # only when the shared resources change
npx cdk deploy "Platform-dev-*"             # the dev Cognito client and the dev groups
npx cdk deploy "PersonalFinance-dev-*"
npx cdk deploy "Hsa-dev-*"
```

Use `prod` in place of `dev` for the prod stacks. The prod HSA stage has no web stack until the
cutover.

The CDK does the rest. It builds the Lambdas, and that includes Ghostscript. It makes the AWS
resources, sends the web UI, and sets the permissions. The Lambda builds run in Docker, because
some dependencies need a compiler.

The stacks deploy in this order: `DnsStack`, then `PlatformStack`, then `Platform-{stage}-AuthStack`,
then the app stacks. To deploy one stack alone, and to leave the stacks it depends on as they are,
use `--exclusively`:

```bash
npx cdk deploy Hsa-dev-WebStack --exclusively
```

### First-time setup, after the first deploy

1. **Delegate the DNS from your registrar to Route 53.** Deploy `DnsStack` on its own first:

    ```bash
    npx cdk deploy DnsStack
    ```

    It makes the single `corderohq.com` hosted zone. Every app records into that zone. Copy its
    four nameservers from the `RootZoneNameServers` output into the nameserver settings at your
    registrar. Then wait until they resolve.

    Do this before you deploy anything else. The shared ACM certificate validates through DNS
    against this zone, so AWS cannot issue it until the delegation is live.

2. **Put the Anthropic API key in SSM Parameter Store:**
    ```bash
    aws ssm put-parameter \
        --name /hsa-receipt-archiver/anthropic-api-key \
        --value "sk-ant-..." \
        --type SecureString
    ```

3. **Set the allowed sender list.** Separate each address with a comma:
    ```bash
    aws ssm put-parameter \
        --name /hsa-receipt-archiver/allowed-senders \
        --value "you@example.com" \
        --type String
    ```

4. **Subscribe to the two SNS topics, to get the notifications by email.** The topics split by
   reader. Subscribe each person to the topic they can act on.

    ```bash
    # hsa-receipt-archiver-notifications — receipt archived, not eligible, or unreadable.
    # Plain words, no developer necessary. Subscribe every household member.
    aws sns subscribe \
        --topic-arn <notification-topic-arn> \
        --protocol email \
        --notification-endpoint you@example.com

    # corderohq-alerts — Lambda error alarms, Python stack traces, and AWS budget alerts.
    # Every app publishes here. Subscribe the developer only.
    aws sns subscribe \
        --topic-arn <alert-topic-arn> \
        --protocol email \
        --notification-endpoint you@example.com
    ```

    Find each topic ARN in the AWS Console under SNS, or in the output of `cdk deploy`. Each
    subscription sends a confirmation email. Click the link, or the topic stays silent.

5. **Make the SES receipt rule set active.** The CDK makes the rule set, but SES does not let the
   CDK activate it. Do this by hand in the AWS Console, under SES > Email Receiving > Rule Sets.

6. **Make a Cognito user.** The user pool does not permit self-signup, so make each user in the
   AWS Console or with the CLI:
    ```bash
    aws cognito-idp admin-create-user \
        --user-pool-id <pool-id> \
        --username you@example.com \
        --user-attributes Name=email,Value=you@example.com Name=email_verified,Value=true \
            Name=given_name,Value=<your first name>
    ```
    You get a temporary password by email. At the first sign-in, click "Sign in with Password" at
    the bottom of the sign-in page. You then set a new password and you set up MFA with TOTP. The
    sign-in page of the app does not show these two steps. After the password, the app sends you
    to the Cognito hosted page for them. Type the email and the temporary password again there.

    After that, click "Add a passkey" in the sidebar of the personal finance app. From then on,
    sign in with the passkey. The sign-in page remembers the email on each browser, so a sign-in
    needs only one click. The password and the TOTP code stay available as a fallback.

    To reset a forgotten password, use the AWS Console: Cognito > User pools > `corderohq-users` >
    Users > the user > Reset password. Cognito sends the user a code by email. At the next sign-in,
    the app sends the user to the hosted page, which asks for the code and a new password. Or set a
    new temporary password with the CLI:
    ```bash
    aws cognito-idp admin-set-user-password \
        --user-pool-id <pool-id> \
        --username you@example.com \
        --password <temporary password> \
        --no-permanent
    ```

    The personal finance app shows `given_name` in the sidebar as the name of the user. With no
    `given_name`, it shows the email. To give a name to a user that exists, run:
    ```bash
    aws cognito-idp admin-update-user-attributes \
        --user-pool-id <pool-id> \
        --username you@example.com \
        --user-attributes Name=given_name,Value=<your first name>
    ```
    The name shows after the next sign-in, because Cognito writes the claims into the token then.

## How to use the web UI

Open your domain in a browser. On the first visit, the app sends you to the sign-in page.

### The ledger editor

The home page shows the receipt ledger in a grid, in the style of a spreadsheet. AG Grid draws it.
You can:

- Change any cell directly
- Add a row
- Delete the rows you select
- Save your changes back to S3

The "Unsaved changes" mark appears when you have local changes that you did not save.

### How to upload a receipt

Click "Upload" in the navigation bar. Choose a receipt file — a PDF, a JPEG, a PNG, a GIF, or a
WebP — and then click "Upload & Analyze". The app then:

- Sends the receipt to Claude, which decides if it is eligible
- Shows the entries it found, in a table
- Shows each rejection, with the reason

Select "Force store" to go past the eligibility check. This helps when Claude rejects a good
receipt.

## How to send a receipt by email

Send an image or a PDF as an attachment, to your SES address. The app reads it, and then sends you
an SNS notification with the result.

To store a receipt that Claude rejects, send the email again with `FORCE_STORE` in the body.

Write `FORCE_STORE` in your own text, at the top. The app reads the new text only, and it ignores
the quoted reply chain below it. A quoted rejection notification holds the word `FORCE_STORE` in
its instructions, and the app must not read that as your decision. A reply works, as long as you
write the word above the quote.

`FORCE_STORE` goes past the eligibility check only. It does **not** go past the date check. The
app still rejects a receipt dated before 2025-01-27, because that date is earlier than the HSA
account.

## How to run the tests

```bash
# Python (113 tests)
cd lambda
uv run pytest              # every test
uv run pytest -v           # more output
uv run pytest tests/test_receipt_handler.py  # one file
```

The CDK in `infra/` has no tests.

## Lint and format

### Python

```bash
cd lambda
uv run ruff check .        # lint
uv run ruff format .       # format
uv run ty check src/       # type check
```

### TypeScript

```bash
cd infra
npm run lint               # eslint
npm run format             # prettier
npm run typecheck          # tsc
```

### Frontends

`web/` is one npm workspace: `shared`, `personal-finance`, and `hsa`. Run these from `web/`:

```bash
cd web
npm run dev -w personal-finance   # the finance dev server on http://localhost:5174
npm run dev -w hsa                # the HSA dev server on http://localhost:5175
npm run typecheck
npm run lint
npm run format:check
npm test
```

### The personal finance app: income, accounts, and uploads

The sidebar has these pages: Summary, Allocations, Income, and Transactions for the budget; Net
Worth and Accounts for the net worth record; and Household, Audit log, and Admin. Import CSV opens
from Transactions, and Record month opens from Net Worth. The month of a page is in its address,
as `?month=YYYY-MM`.

The budget's top line is **left to assign**: the planned net income minus the budget targets. The
goal is `$0`. The Summary page and the Allocations page show it.

**The save bar.** On Allocations, Income, Accounts, Household, and Record month, a change does not
save at once. The dark bar at the bottom of the page counts the changes, and "Save" sends them
together. "Discard" removes them. A page with unsaved changes asks before you leave it.

**A locked month and the admin override.** A past month locks a few days after it ends. A locked
month shows a banner, and its values cannot change. An admin user sees "Use admin override" in
that banner. The override lasts until you change the page or the month, and the audit log records
each budget change that you make with it. To make a user an admin, see **Bootstrap** in
`docs/personal-finance-architecture.md`.

1. **Set up the income.** On the Income page, add one income source for each payer, such as each
   job, each bank, or a landlord business. Then add a recurring income for each stream of money
   from it, such as a salary, or the rent of each property. For a salary, type the gross amount and
   each deduction from a paystub. For an income with no deductions, type only the gross amount. The
   app calculates the net amount. The pay frequency sets the times that the plan counts it in each
   month: weekly 4, every two weeks 2, twice a month 2, and monthly 1. A recurring income starts in
   the month where you add it, and carries forward.
2. **Change a recurring income.** Change it in the month where the change starts, and choose "From
   this month on". The change carries forward to the later months. To change one month only, choose
   "This month only": that value never carries forward. To end an income, set its "Last month", the
   last month that counts it. Only an admin can change an end month that has passed. If the income
   starts again later, add a new recurring income.
3. **Add extra money.** For a bonus, an RSU vest, a third paycheck, or a DCFSA payout that you want
   to budget, add a one-time income in that month. It can name its income source, and it can have
   deductions. Extra money with no one-time income is not part of the plan.
4. **Set up the accounts for imports.** On the Accounts page, each account that takes a CSV import
   needs the cash flow role "Spending" or "Holding". Checking and credit card accounts are "Spending"
   by default. Savings, brokerage, retirement, HSA, and 529 accounts are "Holding" by default. Add
   the last four digits of each account, so that the import can find a transfer to it.
5. **Import a CSV.** On Transactions, click "Import CSV", and choose the account of the file first.
   The review suggests a type for each row: Budget, Off-budget, or Skip. Each row with a flag is in
   "For review" until you accept it or remove it. A row that the app saved from an earlier file is
   in "Already imported", and the import skips it. If the signs of the amounts look wrong, click
   "Flip all signs". Then commit.
6. **Mark a transaction as Off-budget** for work travel that your employer pays back, or for a
   payment with money from a savings fund. Add a note with the reason. The summary shows the
   Off-budget total below the Total.

## Scripts

The scripts are in `lambda/scripts/`. Run them from the `lambda/` folder, with your AWS
credentials for the account.

### Reset the dev data

Empty every dev table of the personal finance app, and fill it with a sample household:

```bash
cd lambda
uv run python scripts/reset_dev.py --confirm
```

The household is made up: Anakin and Padme, and their twins Luke and Leia. It has two jobs and a
small freelance income, about 17 budget categories, two full past months and this month up to today
of transactions, 13 accounts, and 6 recorded months of net worth. All months are relative to the
day of the run, so run the script again to move the data to a new month. It writes only to the
`-dev` tables. Without `--confirm`, it changes nothing.

### Remove the future budget rows of a simulation

A simulated future date in dev writes real Budget rows for each month up to that date. Remove the
rows of the months after the real current month:

```bash
cd lambda
uv run python scripts/wipe_future_budget_rows.py --stage dev
```

Add `--dry-run` to see the rows first. Use it on dev only: in prod, a future month holds real
values that you saved, and the script deletes them too.

## Usual tasks

### How to read the Lambda logs

```bash
aws logs tail /aws/lambda/hsa-receipt-archiver --follow
aws logs tail /aws/lambda/hsa-web-handler --follow
```

### How to change an SSM parameter

```bash
# Change the allowed senders
aws ssm put-parameter \
    --name /hsa-receipt-archiver/allowed-senders \
    --value "user1@example.com,user2@example.com" \
    --type String \
    --overwrite

# Replace the API key
aws ssm put-parameter \
    --name /hsa-receipt-archiver/anthropic-api-key \
    --value "sk-ant-new-key" \
    --type SecureString \
    --overwrite
```

Note: the Lambda keeps each SSM value in its memory. After you change a parameter, the Lambda
reads the new value at its next cold start. To force a cold start, change any environment variable
on the Lambda. You can add a variable that does nothing, and then remove it.

### S3 tasks

```bash
# Get the ledger
aws s3 cp s3://BUCKET/ledger/hsa-receipts.csv ./hsa-receipts.csv

# List the receipts in the archive
aws s3 ls s3://BUCKET/receipts/ --recursive
```

## Costs

`corderohq-monthly-budget` sends an alert at 50%, at 80%, and at 100% of its $10 limit. The
budget has no cost filter, so it measures the whole AWS account and not one app. The alerts go
to the `corderohq-alerts` topic, together with the Lambda error alarms.

These four things cost the most:

- The Claude API calls. Anthropic bills these, and not AWS.
- The Lambda run time
- The S3 storage
- The SNS email delivery

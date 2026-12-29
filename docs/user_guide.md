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

Use `./deploy.sh` from the repo root. Run `./deploy.sh --help` to see the commands and the options.

```bash
aws login                # the script uses the AWS credentials of your shell
./deploy.sh status       # what dev and prod run now
./deploy.sh dev          # every dev stack
./deploy.sh prod         # the shared stacks, then every prod stack
./deploy.sh all          # the shared stacks and every dev stack, then every prod stack
```

A deploy does these steps:

1. For `prod` and `all`, it checks for the branch `main`, a clean working tree, and
   `main == origin/main`. Then it asks you to type `prod`.
2. It runs `./check.sh --no-fix`. A failure stops the deploy.
3. It removes the synthesized templates and the old builds. Then it builds the web apps and runs
   `cdk synth`. It keeps the asset folders in `infra/cdk.out`, so Docker builds a Lambda bundle
   again only when its source changed. After the synth, it removes each asset that no stack uses.
4. It deploys each stack of the target with `cdk deploy --exclusively`, at most 4 stacks at one
   time by default. A stack still waits for the stacks that it depends on.
5. It shows the status.

`--concurrency 1` deploys one stack at a time. Use it when a deploy stops with "security-sensitive
updates, but concurrency is greater than 1". The CDK then shows each security change, such as a new
IAM permission, and asks you to approve it.

`--force` skips step 2 for `dev`. For `prod` and `all`, you must give `--force` and
`--seriously-force-on-prod` together. Then the script skips steps 1 and 2.

The script puts each stack in a group by its name. A name with `-dev-` or `-prod-` belongs to that
stage. A name with no stage, such as `PlatformStack`, is shared. A shared stack deploys only with
`prod` or `all`. Give a new stack a name that obeys this rule.

### The deploy marker

On each synth, `infra/lib/deploy-marker.ts` reads the git state: the commit, the branch, and
whether the working tree is dirty. A dirty tree also gets a hash of the uncommitted changes. The
marker goes into every stack as an SSM parameter and as the stack output `DeployMarker`.

Every deploy writes the marker, also a deploy with `npx cdk deploy`. `./deploy.sh status` reads the
output of each stack and compares dev with prod in your local git history. A stage shows **MIXED**
when its stacks run different states, and **UNKNOWN** when no stack has a marker.

### Deploy by hand

You can still deploy one stack with the CDK. The status command shows the result. To deploy one
stack alone, and to leave the stacks it depends on as they are, use `--exclusively`:

```bash
cd web && npm run build
cd ../infra
npx cdk deploy Hsa-dev-WebStack --exclusively
```

**Do not use `npx cdk deploy --all`.** It deploys every prod stack too.

The CDK does the rest. It builds the Lambdas, and that includes Ghostscript. It makes the AWS
resources, sends the web UI, and sets the permissions. The Lambda builds run in Docker, because
some dependencies need a compiler.

The stacks deploy in this order: `DnsStack`, then `PlatformStack`, then `Platform-{stage}-AuthStack`,
then the app stacks.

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

2. **Put the HSA parameters of each stage in SSM Parameter Store.** Use `dev` or `prod` for
   `STAGE`. The patient names are in capitals, separated by commas. Dev gets false names, because
   real names never go to dev:
    ```bash
    aws ssm put-parameter --name /hsa/STAGE/anthropic-api-key --value "sk-ant-..." --type SecureString
    aws ssm put-parameter --name /hsa/STAGE/allowed-senders --value "you@example.com" --type SecureString
    aws ssm put-parameter --name /hsa/STAGE/patients --value "NAME1,NAME2" --type SecureString
    ```

3. **Fill the dev bucket with false data,** after the deploy of the dev HSA stacks:
    ```bash
    cd lambda && uv run python scripts/reset_hsa_dev.py --confirm
    ```

4. **Subscribe to the two SNS topics, to get the notifications by email.** The topics split by
   reader. Subscribe each person to the topic they can act on.

    ```bash
    # hsa-notifications-prod — receipt archived, not eligible, not accepted, or unreadable.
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

5. **Make the SES receipt rule set `corderohq-inbound` active.** The CDK makes the rule set, but SES
   does not let the CDK activate it. Do this one time:
    ```bash
    aws ses set-active-receipt-rule-set --rule-set-name corderohq-inbound
    ```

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

7. **Give the user access.** The groups decide what the user can open. `all-access-STAGE` opens
   every app of the stage, and `personal-finance-admin-STAGE` gives the finance admin rights:
    ```bash
    aws cognito-idp admin-add-user-to-group --user-pool-id <pool-id> --username <username> \
        --group-name all-access-prod
    ```
    Use the `Username` of the user, from `aws cognito-idp list-users`. The change takes effect at
    the next token refresh.

## How to use the web UI

Open your domain in a browser. On the first visit, the app sends you to the sign-in page.

### The HSA app

Open `hsa.corderohq.com`, or `dev.hsa.corderohq.com` for dev. One sign-in covers every site of a
stage, and the CorderoHQ brand at the top of the sidebar switches between the apps.

- **Ledger.** The receipt ledger as a table. Sort by a column, filter each column, or search.
  Change a cell, add a row, or delete the rows you select. The save bar counts the changes, and
  "Save" sends them together. A cell with a problem has an orange outline, and Save stays off. If
  someone else saved after you loaded the page, the save is refused: discard, reload, and edit
  again. "Download CSV" saves the ledger with the date and time in the file name.
- **Upload Receipt.** Drop or choose a file — a PDF, a JPEG, a PNG, a GIF, or a WebP, up to 10 MB —
  and click "Upload & analyze". Claude reads it, and the page shows the entries that it found.
  Edit or remove them, then click Save to add them to the ledger. "Force store" goes past the
  eligibility check. "Store only" archives the receipt with no analysis and no ledger row.
- **Drift Detector.** "Run detection" lists the receipts in S3 that no row points to, and the rows
  whose receipt is missing. You can view or delete an orphaned receipt.

On a phone, the Ledger shows one card for each row, with Edit.

## How to send a receipt by email

Send an image or a PDF as an attachment to `receipts@hsa.corderohq.com`, or to
`receipts@dev.hsa.corderohq.com` for dev. The sender must be in the allowed senders of the stage.
The app reads the receipt, adds the rows to the ledger, and sends an SNS notification with the
result.

If the receipt is the email itself, forward that email with no attachment. The app makes a PDF from
the body, and writes "Made from the email body" in the Notes column. Look at these PDFs from time to
time. The app also keeps the raw email in S3, under `email-sources/`.

If the email has an attachment, the app reads the attachment first. It reads the body only if no
attachment shows an expense. If the body and an attachment are two different receipts, send two emails.

One email can have at most 3 attachments. With more, the app reads none of them, and sends a notification.
An image can have at most 50 megapixels.

The app cannot read a HEIC photo or a Word file. A notification names each file that the app skipped.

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
aws logs tail /aws/lambda/hsa-receipt-archiver-prod --follow   # email and the upload analysis
aws logs tail /aws/lambda/hsa-api-handler-prod --follow        # the HSA API
```

### How to change an SSM parameter

```bash
# Change the allowed senders
aws ssm put-parameter \
    --name /hsa/prod/allowed-senders \
    --value "user1@example.com,user2@example.com" \
    --type SecureString \
    --overwrite

# Replace the API key
aws ssm put-parameter \
    --name /hsa/prod/anthropic-api-key \
    --value "sk-ant-new-key" \
    --type SecureString \
    --overwrite
```

Note: the Lambda keeps each SSM value in its memory. After you change a parameter, the Lambda
reads the new value at its next cold start. To force a cold start, change any environment variable
on the Lambda. You can add a variable that does nothing, and then remove it.

### Update Chromium

The render Lambda carries Chromium, and Chromium gets frequent security fixes. Each Playwright
version brings one Chromium version. To update it, change the version in
`lambda/renderer/requirements.txt` to the newest one, and then deploy.

Each new image stays in ECR and costs a few cents each month. To delete the images that no stack
uses, run this from `infra/`. The command asks before it deletes:

```bash
npx cdk gc --unstable=gc --type=ecr
```

### S3 tasks

```bash
# The prod bucket is corderohq-hsa-receipts-prod-ACCOUNT-us-east-1.
# Get the ledger
aws s3 cp s3://BUCKET/ledger/hsa-receipts.csv ./hsa-receipts.csv

# List the receipts in the archive
aws s3 ls s3://BUCKET/receipts/ --recursive

# Get the raw email of a receipt from an email body
aws s3 cp s3://BUCKET/email-sources/YEAR/NAME.eml ./receipt.eml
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

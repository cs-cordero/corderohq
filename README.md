# <img src="web/shared/favicon.svg" alt="" width="64" height="64" align="center"> corderohq

Personal tools for the Cordero family.

## Apps

### HSA Receipt Archiver — [hsa.corderohq.com](https://hsa.corderohq.com)

The app keeps HSA receipts for many years. You send a receipt by email, or you upload it in the
web UI. Claude reads each receipt and decides if it is eligible. The app then converts the
document to PDF/A and adds a line to a CSV ledger.

- **Web UI** — Upload a receipt, read the result from Claude, and edit the ledger.
- **Email** — Send a receipt as an attachment to the SES address. No other step is necessary.

### Personal Finance — [finance.corderohq.com](https://finance.corderohq.com)

A finance app for the family. It has two features today: a monthly budget, and a net worth record.

- **Summary** — Compare the budget with the actual amounts, one month at a time.
- **Allocations** — Give each category an amount, and arrange the groups and the categories. The
  app carries each amount forward, and keeps a full audit history.
- **Income** — Plan the recurring and the one-time income of each month.
- **Transactions** — Add and change transactions. Import CSV reads an export from a bank or a
  credit card. Claude maps the columns and suggests a category for each line.
- **Net Worth** — See the total over time, and record the balance of each account for a month.
- **Accounts and Household** — Keep the accounts and debts, and the people who own them.

This app has two stages, `dev` and `prod`. The dev app is at `dev.finance.corderohq.com`.

### Landing page — [corderohq.com](https://corderohq.com)

One page for the domain itself. `www.corderohq.com` returns a 301 redirect to it.

## Infrastructure

Two facts about this account are unusual, and both are deliberate.

**One hosted zone.** `corderohq.com` holds every DNS record. No subdomain has a zone of its own.

**One certificate.** A single ACM certificate covers every hostname, through these five names:
`corderohq.com`, `*.corderohq.com`, `auth.corderohq.com`, `*.hsa.corderohq.com`, and
`*.finance.corderohq.com`.

The CDK app makes these stacks:

| Stack | What it holds |
| --- | --- |
| `DnsStack` | The hosted zone. Deploy this one first. |
| `PlatformStack` | The shared certificate, the Cognito user pool, the landing page, the alert topic, and the shared SES rule set |
| `Platform-{dev,prod}-AuthStack` | The Cognito client and the access groups of each stage |
| `Hsa-{dev,prod}-DataStack` | The HSA receipts bucket of each stage: the ledger and the receipts |
| `Hsa-{dev,prod}-ReceiptsStack` | The receipt Lambda, the SES rule, and the mail records of each stage |
| `Hsa-{dev,prod}-WebStack` | The HSA API and the HSA site of each stage |
| `PersonalFinance-{dev,prod}-DynamoDbStack` | The tables for each stage |
| `PersonalFinance-{dev,prod}-WebStack` | The API, the Lambda, and the frontend for each stage |

## Project Structure

```
infra/                     AWS CDK infrastructure (TypeScript)
lambda/                    Lambda functions (Python 3.13)
web/                       All frontend source
    hsa/                   HSA Receipts frontend (React + Vite + TypeScript)
    root/                  corderohq.com landing page (HTML/CSS)
    personal-finance/      Personal Finance frontend (React + Vite + TypeScript)
    shared/                @corderohq/shared: the shell, the sign-in, and the UI kit of the React apps, and the favicon
docs/                      Documentation
```

Each frontend reads the favicon from `web/shared/` through a symlink. Change that one file and
every app changes.

## Quick Start

```bash
# CDK dependencies
cd infra && npm install

# Lambda dependencies
cd lambda && uv sync

# Frontend dependencies: one npm workspace for every web app
cd web && npm install
```

## Tests

```bash
cd lambda && uv run pytest
```

## Deploy

**Build the frontends first.** The personal finance stack deploys `web/personal-finance/dist`, and
the HSA web stack deploys `web/hsa/dist`, not the source. `npm run build` in `web/` builds both. If you skip the build, the deploy sends the previous build again.

**Do not use `npx cdk deploy --all`.** It deploys every prod stack too. Name the stacks that you
deploy, and deploy a prod stack only from main. See `docs/user_guide.md`.

```bash
cd web && npm run build
cd ../infra && npx cdk deploy "PersonalFinance-dev-*"
```

For a new AWS account, read `docs/user_guide.md` before you deploy. `DnsStack` must be
authoritative in public DNS first. Until it is, the shared certificate cannot complete its DNS
validation, and the deploy waits.

## Lint and type checks

```bash
# Python
cd lambda
uv run ruff check .
uv run ruff format --check .
uv run ty check src/

# CDK
cd infra
npx eslint .
npx prettier --check .
npx tsc --noEmit

# Frontends (the npm workspace in web/)
cd web
npm run typecheck
npm run lint
npm run format:check
npm test
```

## Documentation

- `docs/hsa-architecture.md` — the HSA receipts app
- `docs/personal-finance-architecture.md` — the personal finance app
- `docs/user_guide.md` — setup, deploy steps, and daily use

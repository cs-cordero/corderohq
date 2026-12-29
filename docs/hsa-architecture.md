# Architecture

## What this project does

This app keeps HSA (Health Savings Account) receipts and a ledger of them. It has two stages, each
with its own site, data, and email address:

| Stage | Site | Email address |
|---|---|---|
| prod | `hsa.corderohq.com` | `receipts@hsa.corderohq.com` |
| dev | `dev.hsa.corderohq.com` | `receipts@dev.hsa.corderohq.com` |

You can add a receipt in two ways:

1. **Email** — Send a photo or a PDF to the address of the stage, or forward an email that shows the
   receipt in its body. The app reads it, adds rows to the ledger, and sends a notification with the
   result.
2. **Web** — Sign in, upload a receipt, review the entries that Claude found, and save them.

The site has three pages: the **Ledger** (a table that you can sort, filter, and edit), **Upload
Receipt**, and the **Drift Detector** (the receipts with no ledger row, and the rows with no
receipt). Each page has a phone layout.

For a receipt, the app does these steps:

1. For email, it checks the email authentication and the sender.
2. It sends the receipt to Claude. Claude decides if each expense is eligible.
3. It converts the receipt to PDF/A, a format that lasts many years.
4. It puts the PDF in S3, with a name that follows a set pattern.
5. It adds one row to the CSV ledger for each expense, with a conditional write.
6. It reports the result: an SNS notification for email, or the review step on the page.

## Project layout

```
infra/                  AWS CDK infrastructure (TypeScript)
lambda/                 Lambda function code (Python 3.13)
    renderer/           The container image of the render Lambda (Chromium)
    src/corderohq/      Source code
    tests/              Unit tests
    scripts/            reset_hsa_dev.py (false data for dev), migrate_hsa_prod.py (the 2026 cutover)
web/hsa/                React frontend (Vite), in the npm workspace of web/
docs/                   Documentation
```

## Infrastructure overview

The HSA app uses the shared stacks of CorderoHQ and three stacks of its own for each stage.

### Shared: DnsStack and PlatformStack

`DnsStack` holds the single hosted zone, `corderohq.com`. `PlatformStack` holds the resources that
every app shares: the TLS certificate, the Cognito user pool `corderohq-users`, the alert topic
`corderohq-alerts`, the monthly budget, and the SES receipt rule set `corderohq-inbound`. SES
permits one active rule set in an account, so every app and stage puts its rules in that one set.

### Shared: Platform-{stage}-AuthStack

The Cognito client `corderohq-web-{stage}` that every site of the stage uses, and the access groups
of the stage. See "Who can open each app" in `personal-finance-architecture.md`.

### Hsa-{stage}-DataStack

The receipts bucket `corderohq-hsa-receipts-{stage}-{account}-{region}`. It has versions, and
lifecycle rules for the temporary prefixes. The prod bucket has RETAIN, and the prod stack has
termination protection.

| Prefix | Holds | Expires |
|---|---|---|
| `ledger/hsa-receipts.csv` | The ledger | Never |
| `receipts/{year}/` | The stored PDF/A receipts | Never |
| `raw-emails/` | The emails from SES | 7 days after processing, else 30 days |
| `raw-uploads/` | The files of the web upload, before the analysis | 1 day |
| `pending/` | The analyzed receipts that wait for the review step | 1 day |
| `render/` | The HTML and the PDF of an email body, between the two Lambdas | 1 day |
| `email-sources/{year}/` | The raw email of each receipt from an email body | Never |

### Hsa-{stage}-ReceiptsStack

The email pipeline and the analysis. It holds the receipt Lambda `hsa-receipt-archiver-{stage}`,
which carries Ghostscript with it. It also holds the household topic `hsa-notifications-{stage}`,
the SES rule `hsa-receipts-{stage}` in `corderohq-inbound`, the SES identity of the mail domain with
Easy DKIM, its three DKIM records, and its MX record. The prod identity has RETAIN.

It also holds the render Lambda `hsa-email-renderer-{stage}`. This one runs from a container image,
because Chromium is too large for a zip package. It has no permission except its logs.

### Hsa-{stage}-WebStack

The site. It holds the API Lambda `hsa-api-handler-{stage}`, the HTTP API with a Cognito JWT
authorizer, the assets bucket `corderohq-hsa-assets-{stage}-{account}-{region}`, and a CloudFront
distribution. The distribution sends `/api/*` to the API, and each other path to the React build.
A CloudFront function sends each app route to `/index.html`.

### How they connect

```
DnsStack (corderohq.com)
    |
    +-- PlatformStack (certificate, user pool, alert topic, corderohq-inbound)
            |
            +-- Platform-{stage}-AuthStack (Cognito client, access groups)
            |
            +-- Hsa-{stage}-DataStack (receipts bucket)
                    |
                    +-- Hsa-{stage}-ReceiptsStack (receipt Lambda, SES rule, mail domain)
                            |
                            +-- Hsa-{stage}-WebStack (API, site; also uses the auth stack)
```

## Email flow

```
Email --> SES (corderohq-inbound) --> S3 (raw-emails/) + receipt Lambda
                                            |
                                      The Lambda then:
                                        1. Checks the email authentication (SPF, DKIM, and DMARC)
                                        2. Compares the sender against the allowed senders
                                        3. Sends each attachment to Claude
                                        4. Converts each eligible receipt to PDF/A
                                        5. Puts it in S3 (receipts/{year}/...)
                                        6. Adds the rows to the ledger with a conditional write
                                        7. Sends an SNS notification
```

An email receipt goes into the ledger at once, with no review step.

### A receipt in the email body

The app reads the attachments first. It reads the body in these two cases only:

- The email has no attachment. An image that the HTML body shows inline, such as a logo, does not count
  as an attachment.
- The app read every attachment, and Claude found no expense in any of them.

An email can hold the same receipt in its body and in an attachment, so the app does not read both when
an attachment shows an expense. This is also true for an expense that is not eligible. The steps before
Claude are then:

```
receipt Lambda   1. Makes one HTML document from the body (hsa/email_html.py), with the original subject at the
                    top if the body does not already show it
                 2. Downloads the remote images, and puts each image in the HTML as data
                 3. Puts the HTML in render/{messageId}.html
                 4. Calls the render Lambda, and waits
render Lambda    5. Reads the HTML, and writes render/{messageId}.pdf, through two presigned URLs
receipt Lambda   6. Reads the PDF, and continues as for an attached PDF
```

The app then does three more things for this type of receipt:

- It keeps the raw email at `email-sources/{year}/`, with the same name as the PDF.
- It writes "Made from the email body" in the Notes column of each row, and in the notification.
- It sends a "Not Accepted" notification if the body is empty, or if Claude finds no expense in it.

An email can have at most 3 attachments, without the inline images. With more, the app reads none of them,
and sends a "Not Accepted" notification. AWS does not run a failed email again, because a second run would
add the same receipts to the ledger again.

The app cannot read some file types, such as HEIC and Word. It skips such a file, and a notification
names it. A PGP signature or key gets no notification.

Claude reads the PDF, and not the HTML. An unreadable PDF thus gives no amount, provider, or date,
and the app rejects it.

**The images** (`hsa/remote_images.py`). The code downloads from public https addresses only. It
checks each address again after a redirect, and it connects to the address that it checked. It
limits the count, the size, and the total time. It removes the images that a reader cannot see,
because they track the reader. A labeled box, such as "Image not available: Acme logo", takes the
place of an image that did not arrive.

**The render Lambda** (`lambda/renderer/`). Chromium runs with no JavaScript and no network. The
function has a limit of 60 seconds, and the receipt Lambda has 5 minutes. The receipt Lambda
reports each failure of the render Lambda, so the render Lambda has no alarm.

## Web flow

```
Browser --> CloudFront --> S3 (React build)
                |
                +--> /api/* --> API Gateway --> API Lambda
```

The upload has a review step:

1. **Upload.** The page asks `POST /api/uploads` for a presigned POST, and sends the file straight
   to S3, under `raw-uploads/`. S3 refuses a file of another type or a larger size.
2. **Analyze.** `POST /api/receipts/analyze` calls the receipt Lambda synchronously. The Lambda
   reads the file with Claude, makes the PDF/A at `pending/{uploadId}.pdf`, and returns the
   proposed entries. The ledger does not change. "Store only" puts the PDF/A in `receipts/` at
   once, and adds no row. "Force store" skips the eligibility check.
3. **Review.** The user edits or removes the entries on the page.
4. **Save.** `POST /api/receipts/commit` checks the entries, moves the PDF to `receipts/{year}/`, and
   adds the rows to the ledger with a conditional write. A discard leaves the PDF in `pending/`,
   and the lifecycle rule deletes it after 1 day.

The sign-in is the shared sign-in of the stage, through `/api/auth/*`. See "The sign-in routes" in
`personal-finance-architecture.md`.

## Source code structure

### `lambda/src/corderohq/`

```
receipt_handler.py      The receipt Lambda: SES events and the web analysis
hsa_api_handler.py      The API Lambda of the HSA site
auth_routes.py          The shared sign-in routes, /api/auth/*
access.py               The access check of the groups, for every API
claude_client.py        The Claude call for the HSA eligibility
util.py                 Shared helpers (get_env_var, parse_date, today)

aws/                    AWS service wrappers
    s3.py               The receipts, the ledger with conditional writes, the uploads, the pending files
    ses.py              The email parsing, the attachments, and the body parts
    email_renderer.py   The call to the render Lambda
    sns.py              The notifications
    ssm.py              SSM Parameter Store

hsa/                    The HSA logic
    fields.py           The categories, the Reimbursed values, and the patient list
    ledger.py           The CSV ledger, with a check for duplicates
    ledger_rows.py      The ledger rows as JSON, and the server checks of a save
    ledger_store.py     The append of email rows, with a new try after a conflict
    limits.py           The size, page, and date limits
    email_html.py       The HTML document from an email body
    remote_images.py    The safe download of the images of an email
    images.py           The images for Claude
    pdf.py              The PDF/A conversion through Ghostscript
    processor.py        The analysis of one receipt
```

### `web/hsa/`

```
index.html              The page that loads the app
vite.config.ts          The dev server on port 5175. It sends /api to the dev HSA API.
config.dev.json         The config of the local dev server. Each deploy writes the real config.json.
public/favicon.svg      Symlink to web/shared/favicon.svg
src/
    main.tsx            Loads the config, restores the session from the cookie, then renders
    app/routes.tsx      The sign-in page, the callback, and the shell with the three pages
    features/ledger/    The Ledger page: the table, the cards for a phone, and the checks
    features/upload/    The Upload Receipt page and the review step
    features/drift/     The Drift Detector page
    api.ts              The typed client of the HSA API
    parsers.ts          The checks of each API response, and the request bodies
    receipts.ts         Opens a stored receipt through a presigned URL
    types.ts            The types of the HSA API
```

The shell, the app switcher, the sign-in page, and the UI kit come from `@corderohq/shared`
(`web/shared/src/`). The finance app uses the same parts.

### The API (`hsa_api_handler.py`)

`handle` sends `/api/auth/*` to `auth_routes.py`. For every other path, it checks the groups of the
user first: `all-access-{stage}` or `hsa-{stage}`. Then it routes by method and path:

| Route | What it does |
|---|---|
| `GET /api/ledger` | The rows, the ETag, the reimbursable total, and the values and limits that the page checks |
| `PUT /api/ledger` | Saves the rows. `409` if the ledger changed after the page read it. `400` with each problem by row and field. |
| `GET /api/receipt?key=` | A presigned GET of one receipt |
| `DELETE /api/receipt?key=` | Deletes an orphaned receipt, and its raw email. `409` if a ledger row points to it. |
| `POST /api/uploads` | A presigned POST for one file |
| `POST /api/receipts/analyze` | The analysis of an upload, with the force-store and store-only flags |
| `POST /api/receipts/commit` | The save of the reviewed entries |
| `GET /api/drift` | The orphaned receipts and the broken references |

The server checks every rule that the page checks, and returns `400` when a rule fails.

### The receipt Lambda (`receipt_handler.py`)

`process_receipt` accepts two kinds of event:

- **SES events**, from email. It checks the SPF, DKIM, and DMARC verdicts, gets the raw email from S3,
  compares the sender against the allowed senders, and reads each attachment. If no attachment
  shows an expense, it reads the body.
- **`web-analyze` events**, from the API. It reads the uploaded file, and returns the entries for
  the review, or the URI of a stored receipt.

### Claude (`claude_client.py`)

The app uses Claude Haiku, because it costs less. The code names no model. `latest_haiku()` in
`claude_models.py` asks the Anthropic Models API for the newest active model in the Haiku line
that accepts images and PDFs. If the Models API fails, or if no model qualifies, the receipt
fails, and the failure email tells you. The system prompt tells Claude to find each
out-of-pocket transaction on its own. Claude keeps what the patient pays — the copay, the
coinsurance, and the deductible. It ignores what the insurance pays, and it ignores adjustments.
The patient names come from the SSM parameter of the stage, so they stay out of the repo.

Each result holds the eligibility, a description, a category, an amount, a provider, the dates,
the patient, and the reason. A PDF of 3 to 10 pages becomes one image for each page, and Claude
reads each page on its own. The app rejects a PDF of more than 10 pages, and a file of more than
10 MB.

### PDF/A conversion (`hsa/pdf.py`)

Ghostscript makes the PDF/A-2b output, and the Lambda carries Ghostscript with it. Pillow converts
an image to a PDF first, at 300 DPI, and Ghostscript then converts that PDF. A PDF goes to
Ghostscript directly.

The build copies the Ghostscript shared libraries to `/var/task/lib`. That directory includes a
`libcrypto.so.3` from the build image. `pdf.py` puts the directory on `LD_LIBRARY_PATH` for the
Ghostscript subprocess only. A function-level `LD_LIBRARY_PATH` would make the Python `ssl`
module load that `libcrypto.so.3` in place of the runtime library. The two OpenSSL versions
differ, the import of `ssl` then fails, and the Lambda fails to import its handler module.

### The ledger (`hsa/ledger.py`, `hsa/ledger_rows.py`)

One CSV file in S3. It has these columns: Id, Service Date, Payment Date, Vendor/Provider,
Patient/For, Category, Description, Amount, Receipt S3 URI, Reimbursed, Creation Date, Notes, Prob.
of Duplicate.

- **Conditional writes.** Each write sends the ETag that it read. The email path reads, appends,
  and tries again if S3 returns `412`. A web save returns `409` when the ledger changed after the
  page loaded it.
- **Duplicates.** Each new entry gets the next ID, and a score from 0 to 100 for the probability
  that it is a duplicate. The score compares the provider, the amount, and the service date.
- **Server checks.** A save checks each field: the dates, the amounts, the patient, the category,
  Reimbursed (Yes or No), the receipt URI of this bucket, the text lengths, and the IDs.

## SSM parameters

| Parameter | Value |
|---|---|
| `/hsa/{stage}/anthropic-api-key` | The Anthropic API key |
| `/hsa/{stage}/allowed-senders` | The email addresses that can send a receipt |
| `/hsa/{stage}/patients` | The patient names, in capitals and separated by commas. Dev gets false names. |

## Environment variables

### Receipt Lambda

| Variable | Purpose |
|---|---|
| `BUCKET_NAME` | The receipts bucket of the stage |
| `SNS_TOPIC_ARN` | The household topic of the stage |
| `SNS_ALERT_TOPIC_ARN` | The shared `corderohq-alerts` topic |
| `SSM_API_KEY_PARAM` | The SSM path to the Anthropic API key |
| `SSM_ALLOWED_SENDERS_PARAM` | The SSM path to the allowed senders |
| `SSM_PATIENTS_PARAM` | The SSM path to the patient names |
| `RENDERER_FUNCTION_NAME` | The render Lambda to call for an email body |

`LD_LIBRARY_PATH` and `GS_LIB` are not function environment variables. `pdf.py` sets them on
the Ghostscript subprocess only. See the note in the PDF/A conversion section.

### API Lambda

| Variable | Purpose |
|---|---|
| `BUCKET_NAME` | The receipts bucket of the stage |
| `PROCESSOR_FUNCTION_NAME` | The receipt Lambda to call for the analysis |
| `SSM_PATIENTS_PARAM` | The SSM path to the patient names |
| `APP_NAME` | `hsa`, for the access check of the groups |
| `STAGE` | `dev` or `prod` |
| `COGNITO_CLIENT_ID` | The Cognito client of the stage, for the sign-in routes |
| `COGNITO_HOSTED_ORIGIN` | The origin of the hosted page, for the code exchange |

Every environment variable goes through `get_env_var()`. That function raises an error if the
value is absent or blank.

## Notifications and alerts

Two SNS topics exist, and the split is by reader. Subscribe each person to the topic they can
act on.

### `hsa-notifications-{stage}` — the household topic

Both household members read the prod topic. Each message is in plain words, and it needs no
developer. Only the email path sends these messages.

| Message | Sent when |
|---|---|
| HSA Receipt Archived | A receipt goes into the ledger |
| HSA Receipt Not Eligible | Claude rejects a receipt |
| HSA Receipt Not Accepted | The receipt is over a limit, or the app finds no expense in an email |
| HSA File Not Read | An email has a file of a type that the app cannot read |
| HSA Receipt Processing Failed | The app cannot read an attachment |

### `corderohq-alerts` — the shared alert topic

`PlatformStack` holds this topic, and every app publishes to it. Only a developer reads it.

| Message | Published by |
|---|---|
| A Lambda function reported an error | A CloudWatch alarm |
| A Python stack trace | `notify_detailed_failure` in `sns.py` |
| AWS cost over 50 / 80 / 100% of $10 | AWS Budgets |

### Why the CloudWatch alarms exist

Two layers report a failure, and each layer catches what the other cannot.

**Layer 1 — the handler code.** `sns.py` publishes from inside the handler. It gives the detail:
the file name, the reason, and the stack trace.

**Layer 2 — the CloudWatch alarm.** Each prod Lambda function has an alarm on its `Errors` metric.
CloudWatch runs the alarm outside the function.

Layer 1 can report only a failure that happens while the handler runs. These failures stop the
handler, so only layer 2 reports them:

| Failure | Layer 1 | Layer 2 |
|---|---|---|
| Claude rejects a receipt | Yes | No |
| One attachment fails | Yes | No |
| The handler module fails to import | No | **Yes** |
| The function hits its timeout | No | **Yes** |
| The function runs out of memory | No | **Yes** |
| The error handler itself fails | No | **Yes** |

A missing layer 2 is how an import error ran silently in October 2026. The SES rule calls the
Lambda asynchronously, so Lambda tried 3 times and then dropped the event. No code ran, so no
code could publish.

The alarms cover `hsa-receipt-archiver-prod`, `hsa-api-handler-prod`,
`personal-finance-handler-prod`, and `budget-scheduled-densify-prod`. The dev stage has no alarm,
because a dev failure is normal during development.

## Tests

- **Python** — Every AWS call is a mock. Run `uv run pytest` from `lambda/`.
- **TypeScript** — The pure logic of each page has Vitest tests. Run `npm test` from `web/`. The
  CDK in `infra/` has no tests.

The fixtures in `conftest.py` set dummy AWS credentials and SNS topic ARNs. Without them, the
`boto3.client()` calls at module level fail during the import.

## The 2026 cutover

On 2026-12-13, the prod data moved from the old bucket `hsa-receipts-{account}-us-east-1` to the
new prod bucket, with `lambda/scripts/migrate_hsa_prod.py`. The old stacks are deleted. The old
bucket stays untouched as a frozen backup, with its full version history, until 2027-03-13. After
that date, delete it by hand.

## Key decisions

- **Two stages** — Dev gets false data only. Prod data never goes to dev, and never into the repo.
- **One sign-in for each stage** — One Cognito client for every site of the stage, and an HttpOnly
  refresh cookie on `.corderohq.com`. The tokens stay in memory.
- **Groups give access** — Each grant is for one app and one stage. Every API checks the groups.
- **The Haiku model** — It gives good results for a receipt, and it costs little.
- **PDF/A-2b** — A format made for storage that lasts many years.
- **A CSV ledger** — It is simple, it moves easily, and a person can edit it. No database is
  necessary. Conditional writes stop one save from writing over another.
- **A review step on the web** — The user checks the entries of Claude before they go into the
  ledger. Email has no review step.
- **One Claude call for each page** — A large document is too big for one call.
- **FORCE_STORE** — A way past the eligibility check, for when Claude rejects a good receipt.
  The app reads the flag from `top_body`, which holds the new text of the email only. The
  rejection notification names `FORCE_STORE` in its instructions, so a quoted copy of that
  notification would otherwise turn the flag on against the wish of the sender. The flag does
  not go past the date check.
- **Quote detection by pattern** — `ses.py` finds the start of the quoted reply chain by a set
  of patterns, one group for each mail client. ProtonMail is the client in daily use, and it
  has tests of its own. Gmail, Apple Mail, and Outlook each have patterns too. A client that no
  pattern matches keeps its quote in `top_body`. The log line in `receipt_handler.py` prints
  the length of `top_body` next to the length of `body`, and a pair of equal lengths on a reply
  shows that no pattern matched.
- **SPF, DKIM, and DMARC checks** — They stop an attacker who makes a false email address. DMARC proves
  that the domain in the From address sent the email. A sender domain must publish a DMARC record.
- **S3 versions** — They protect the ledger if someone writes over it by mistake.
- **Ghostscript inside the Lambda** — It is part of the deployment, and not a Lambda layer. One
  fewer thing to manage.
- **Chromium in its own Lambda** — Chromium shows an email as a mail client does. Its own function
  keeps the HTML of strangers away from the ledger and the API key.
- **The raw email stays** — No person checks a PDF from an email body, so the source is always
  available.
- **The images go into the PDF at once** — The links in an old email stop working.
- **A CloudFront function for the app routes** — It sends each route of the React app to
  `/index.html`. The distribution has no error pages, so an API error stays an API error.

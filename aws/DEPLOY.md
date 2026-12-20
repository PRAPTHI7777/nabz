# Deploying Nabz on AWS

> **Honest status: not yet deployed.** This backend is deploy-ready — SAM
> template + Lambda handler are written and syntax-checked — but no AWS
> account has been connected and nothing has been deployed yet. The steps
> below are the exact path to take it live.
>
> **Important:** the Nabz web app works **fully offline / localStorage
> without this backend** (postmortem, Pulse, forecast, readings, drift all
> run in the browser). This backend adds cross-device sync of readings,
> photo storage, and a daily slab-crossing alarm by email. If deploy runs
> into trouble before the deadline, demo the app as-is — it is complete.

## What gets created

| Resource | Purpose |
|---|---|
| API Gateway (HttpApi) | `POST /forecast`, `POST /readings`, `GET /readings`, `POST /pulse-estimate` |
| Lambda `nabz-api-<stage>` (nodejs20.x) | All routes + daily alarm; least-privilege IAM |
| DynamoDB `nabz-readings-<stage>` (pk/sk, on-demand) | Meter readings + history |
| S3 `nabz-photos-<account>-<stage>` (private) | Bill / meter photos |
| EventBridge schedule | Daily 09:00 IST slab-alarm check |
| SNS topic `nabz-slab-alerts-<stage>` | Email alert if costly-slab crossing ≤ 3 days |

## Prerequisites

1. **AWS account** — sign up at <https://aws.amazon.com> (a card is required
   for verification even on free tier; set a billing alarm, see costs below).
2. **Student verification via AWS Builder Center** — for the hackathon's
   student credits/verification: go to <https://builder.aws.com>, sign in
   with your AWS Builder ID, and complete the student verification flow
   there before deploying, so credits apply to the account you deploy into.
3. **AWS CLI** — <https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html>,
   then `aws configure` (access key from IAM; never commit keys to git).
4. **AWS SAM CLI** — <https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html>
   (`sam --version` to verify).
5. Node.js 20+ locally (only for `node --check`; Lambda runtime is managed).

## Deploy the backend

From the project root:

```bash
cd aws
node --check lambda/index.mjs   # sanity check the handler
sam build
sam deploy --guided
```

Answer the guided prompts:

- **Stack Name:** `nabz` (any name works)
- **AWS Region:** e.g. `ap-south-1` (Mumbai)
- **Parameter AlertEmail:** your email for slab alerts (or leave empty to skip)
- **Parameter StageName:** `prod`
- **Confirm changes before deploy:** `Y`
- **Allow SAM CLI IAM role creation:** `Y`
- **Disable rollback:** `N`
- **Save arguments to configuration file:** `Y` (writes `samconfig.toml` for repeat deploys)

When it finishes, note the **Outputs**: `ApiUrl`, `PhotosBucketName`,
`ReadingsTableName`, `AlertTopicArn`.

Smoke-test the API (replace `<ApiUrl>`):

```bash
# Forecast — sample: 286 units in 18 days, 12 left, target 400, recent burn 15.23/day
curl -s -X POST <ApiUrl>/forecast -H 'Content-Type: application/json' \
  -d '{"unitsSoFar":286,"daysElapsed":18,"daysRemaining":12,"targetUnits":400,"burnPerDay":15.23}'
# Expect roughly: projectedUnits 468.8, projectedBill.total 3010,
# crossingInDays 0.92, dailyBudgetUnits 9.5, signal "RED"

# Pulse estimate — 2250 W at 3200 imp/kWh blinks every 0.5 s
curl -s -X POST <ApiUrl>/pulse-estimate -H 'Content-Type: application/json' \
  -d '{"blinkTimestampsMs":[0,500,1000,1500,2000],"impPerKwh":3200}'
# Expect watts 2250

# Save + list a reading
curl -s -X POST <ApiUrl>/readings -H 'Content-Type: application/json' \
  -d '{"householdId":"demo-home","readingKwh":12480,"unitsSoFar":286,"daysElapsed":18,"daysRemaining":12,"targetUnits":400,"burnPerDay":15.23}'
curl -s "<ApiUrl>/readings?householdId=demo-home"
```

## Confirm the SNS email subscription

If you gave `AlertEmail`, AWS sends a **"AWS Notification — Subscription
Confirmation"** email. Click **Confirm subscription** — until you do, slab
alerts will not be delivered. (Check spam/promotions if it doesn't arrive.)

## Host the frontend on Amplify Hosting

The app is static (`index.html`, `styles.css`, `js/` ES modules, no build step).

**Option A — connect the repo (recommended):**
1. Push the project to GitHub.
2. AWS Console → **Amplify** → *Create new app* → *Host web app* → connect
   GitHub and pick the repo/branch.
3. Build settings: no build command; output/artifacts directory = project
   root (the folder containing `index.html`). If the app is in a subfolder
   of the repo, set the app root to that subfolder.
4. Deploy. Amplify gives you an `https://…amplifyapp.com` URL. HTTPS matters:
   the Pulse camera (`getUserMedia`) only works on HTTPS or localhost.

**Option B — drag and drop:**
1. Zip the project folder contents (`index.html` at the zip root).
2. Amplify Console → *Create new app* → *Deploy without Git provider* →
   drag the zip in.

## Point the app at the backend (optional)

Set the API base URL in the app to the `ApiUrl` output (see the app's
settings/config if present). With no API URL set, everything still works
offline in localStorage — the backend only adds sync + daily email alarms.
Do not put AWS keys in the frontend; the API needs none.

## Cost estimate (hackathon scale)

Rough monthly cost at demo/pilot scale (a few households, daily alarm):

| Service | Usage assumption | Estimate |
|---|---|---|
| Lambda | < 10k requests, 256 MB | $0 (free tier: 1M req/mo) |
| API Gateway HttpApi | < 10k requests | ~$0.01 (free tier covers 1M/mo for 12 months) |
| DynamoDB on-demand | < 10k reads/writes, tiny storage | ~$0 (free tier / pennies on-demand) |
| S3 | < 1 GB photos | ~$0.02 |
| EventBridge | 30 scheduled invocations | $0 |
| SNS | < 100 emails | $0 (first 1,000 emails free) |
| Amplify Hosting | static site, low traffic | $0–0.15 (free tier) |
| **Total** | | **≈ $0–1/month** |

Set a billing alarm anyway: Console → Billing → Budgets → create a $5
budget alert. Prices vary by region; this is an estimate, not a quote.

## Teardown

```bash
cd aws
sam delete          # removes stack: API, Lambda, table, bucket, schedule, topic
```

Note: `sam delete` fails if the S3 bucket still holds photos — empty it
first (`aws s3 rm s3://<PhotosBucketName> --recursive`), then re-run.
Delete the Amplify app separately in the Amplify console. DynamoDB data is
deleted with the table — export readings first if you want to keep them.

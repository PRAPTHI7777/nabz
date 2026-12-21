# Nabz

Nabz explains a home electricity bill in simple words and helps the user
see what may happen next month if usage stays the same.

**Live app:** https://prapthi7777.github.io/nabz/

Built solo for WeMakeDevs Bharat Builds Tour — Winter Hacks 2026.

## How it works

1. Upload a photo of the electricity bill, or enter the billed units.
2. Check the values Nabz reads from the bill and correct them if needed.
3. Read the report one card at a time:
   - the bill in plain words;
   - where the money went;
   - which appliances likely used the electricity;
   - the next month's estimate, shown on a graph; and
   - practical changes, ranked by the money they may save.
4. After the report, Nabz offers a live meter check. Upload a short video
   of the meter, tap its blinking LED, and Nabz estimates the home's
   current power use from the time between blinks.

A subsidy or entitlement is used only when it is printed on the uploaded
bill or confirmed by the user. The example bill in the app is a real
140-unit, ₹574 bill, so its printed 54-unit entitlement is included.

## Meter pulse

Many Indian electricity meters have an LED that blinks once for a fixed
amount of energy. The rate, such as 3200 imp/kWh, is printed on the meter.

```text
Power (W) = 3,600,000 / (imp/kWh × seconds between blinks)
```

In a test at home, the meter showed about 222 W at baseline and about
1,607 W with the geyser on — a measured increase of about 1,385 W. The
geyser label said 2,000 W. Nabz uses the measured value because the bill
depends on actual use, not the label.

## AWS

The live frontend is hosted on GitHub Pages and works on its own.

The repository also contains a deploy-ready AWS backend in [`aws/`](aws/),
defined with AWS SAM. It uses API Gateway, Lambda, Amazon Textract,
DynamoDB, S3, EventBridge, and SNS for bill reading, saved readings,
forecasts, and alerts. The backend is not deployed yet. See
[`aws/DEPLOY.md`](aws/DEPLOY.md) for the deployment steps.

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Tests

```bash
node --test tests/
node eval/run-eval.mjs
```

The project has 107 passing tests.

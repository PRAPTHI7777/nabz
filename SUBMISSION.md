# Nabz: Bill Ka Postmortem — Submission Draft

**Title:** Nabz: Bill Ka Postmortem
**Tagline:** Bill ka postmortem, meter ki nabz se.
**Event:** WeMakeDevs Bharat Builds Tour — Winter Hacks (17–20 Dec 2026)
**Demo video:** [TODO: paste demo video link]
**Repository:** [TODO: paste GitHub repo link]
**Live app:** https://prapthi7777.github.io/nabz/ (GitHub Pages)

## Problem

Winter in an Indian home means heater + geyser + guests + festive lights —
and a January electricity bill nobody can explain. The sample in our app:
468 units, ₹3,004. Papa blames the heater; nobody has proof. Worse, the
damage is done by thresholds: in the sample slab tariff, cross 300 units
and every extra unit is billed at the top rate (₹8); on the builder's real
Karnataka LT-1 bill, cross the 54-unit Gruha Jyothi entitlement and extra
units become chargeable while the entitlement subsidy still applies. Yet
families only learn this when the bill arrives — too late to change anything.

## Solution

Nabz is a single-user, offline-first web app that proves the culprit and
warns before the costly threshold:

1. **Bill postmortem** — bill photo upload (in-browser OCR, values shown
   with confidence + source lines and applied only after confirmation;
   photo never leaves the device), manual entry + labelled sample bill,
   generic slab breakdown or Karnataka gross/subsidy/net breakdown, culprit
   ranking (Heater 240 units/51.3%, Geyser 120/25.6%,
   Fridge 45, Lights+TV 36, Kitchen+washing 16, inferred remainder 11;
   98% coverage) with **measured/manual/inferred source labels +
   confidence** on every row. A plain bill only states total units, so
   **appliance-split inference** (`js/inference.js`) estimates the split
   backwards: tick the appliances you have and constrained weighted least
   squares finds hours/day per appliance that stay close to typical-use
   priors (fridge continuous duty, geyser 0.5–1.5 h/day, fans long hours)
   while reproducing the billed total exactly — output as ranges +
   confidence, with an explicit unexplained remainder when the selected
   appliances cannot explain the bill. On the real 140-unit bill (geyser
   at Pulse-measured 1,385W): fridge ~44 units (31%), geyser ~40 (29%),
   fans+lights ~37 (26%), kitchen ~14, washing ~5.
2. **Pulse mode** — the phone camera reads the meter's impulse LED blink
   rate (imp/kWh printed on the meter) and computes live watts:
   `W = 3,600,000 / (impPerKwh × seconds between blinks)`
   (2250 W at 3200 imp/kWh = 0.5 s interval). **Real pilot (20 Dec,
   builder's home meter, 3200 imp/kWh): baseline 6 blinks, median gap
   5.07 s ≈ 222 W; geyser ON 29 blinks in 20.6 s, median gap 0.70 s
   ≈ 1,607 W — a measured jump of ≈ +1,385 W**, cross-checked against
   the meter display (~7.95–8.02 A at ~200.6 V ≈ 1,595–1,609 VA).
   The geyser is rated 2,000 W, but that rating assumes 230–240 V;
   supply during the clip was ~200.6 V and a resistive element's power
   scales as V²/R, so ≈1,521 W (230 V rating) to ≈1,397 W (240 V
   rating) was expected — the measured jump matches, with the small
   remainder explained by baseline loads cycling and element tolerance.
   Nabz measures actual draw at your home's voltage, not label watts,
   and the bill is charged on actual units.
   Chart: `pilot-proof.png` in the repo. Includes load-jump labelling, confidence, a manual
   appliance fallback inside the detection panel (opens automatically if
   the camera fails), and a clearly-labelled simulated pulse demo.
3. **Threshold forecast** — generic editable slabs, or the selectable
   **Karnataka LT-1 + Gruha Jyothi (real bill)** preset. Real anonymised
   pilot: reading date 11-12-2026, sanctioned 3 kW, previous consumption
   187, readings 6991/6851, consumption 140 units, entitlement/subsidy
   54 units, chargeable 86; fixed ₹450 + energy ₹812 + FPPCA ₹4.20 +
   P&G ₹49 + tax ₹73.08 = gross ₹1,388.28, minus subsidy ₹811.91 =
   ₹576.37, minus ₹2.48 others = **₹574 net payable** (due 28-12-2026).
   No name/address/account identifiers are published. Forecast shows the
   entitlement crossing and a clearly labelled **user-set 200-unit danger
   target** (not a verified scheme rule). Generic sample: 286 units in
   18 days, 12 left, target 400 → projected 468.8 units / ₹3,010, crossing
   in ~0.92 days, budget 9.5 units/day, RED; heater 1 h/day less saves
   24 units ≈ ₹192.
4. **Meter readings + drift** in localStorage, and a plain-English
   **agent report** — while deterministic engines decide every number.

## Winter fit

The entire product is the winter moment: heater/geyser/guests/festive
lights pushing the winter bill past a costly slab or subsidy entitlement,
the family argument
over who caused it, and a warning that arrives while there is still time
to act. Demoable solo at home with a phone and laptop.

## AWS services

**Honest status: deploy-ready, not yet deployed** (no AWS account was
connected during the build; the app is complete offline without the
backend). The SAM template in `aws/template.yaml` defines:

- **Frontend live on GitHub Pages** (HTTPS, camera needs it); AWS SAM backend deploy-ready in `aws/` — not claimed live
- **Amazon API Gateway (HttpApi)** — `POST /forecast`, `POST/GET /readings`, `POST /pulse-estimate`, `POST /bill-ocr`
- **Amazon Textract** — production bill-photo OCR behind `POST /bill-ocr`
  (photo in private S3 → text lines → same client parser + confirmation)
- **AWS Lambda (nodejs20.x)** — self-contained handler (`aws/lambda/index.mjs`)
- **Amazon DynamoDB** (pk/sk, on-demand) — readings/history + drift
- **Amazon S3** (private, encrypted) — bill/meter photos
- **Amazon EventBridge** — daily 09:00 IST threshold-alarm check
- **Amazon SNS** — email alert when threshold crossing is within 3 days
- **IAM** least-privilege policies scoped to the stack's own resources

Exact deploy steps, smoke tests, cost estimate (≈ $0–1/month at hackathon
scale) and teardown: `aws/DEPLOY.md`.

## What was built solo

Static web app (`index.html` + `js/` ES modules: `tariff.js`,
`forecast.js`, `pulse.js`, `inference.js`, `agent.js`, `bill-ocr.js`; no build step), node unit tests (99/99),
a synthetic eval (method + results in `eval/EVAL_REPORT.md`), the AWS SAM
backend above, architecture diagram, README, demo script and this
write-up — built solo at home during the hackathon window.

Existing solutions (Desi Utility bill explainer, Bharat Smart Services,
Wattly) explain past bills, sell hardware, or warn from manual readings.
Nabz's difference: **no hardware** — camera-measured live watts and
appliance jump proof from the meter already on the wall, source/confidence
labels, and drift memory. Camera LED readers (Energy Meter Reader, My
Electric Meter, Stroom Meter) and India's WattReceipt Opto (clip-on
optical hardware + bill prediction) already exist — we do not claim to be
first or only. The difference is the no-hardware combination for an
Indian winter home: postmortem + phone nabz + manual fallback/calibration
+ threshold forecast/alarm.

## Limitations

- Pulse needs the meter LED visible to the camera; locked meter boxes,
  glare, or a wrong imp/kWh value degrade it — confidence is shown, manual
  entry is always the fallback, and the simulated demo is labelled as such.
- Bill-photo OCR (Tesseract.js in browser) can misread crumpled, tilted
  or low-light photos and unusual DISCOM layouts; every extracted value
  shows confidence + its source line and must be confirmed before it is
  applied, and manual entry always remains. First OCR use needs network
  to load the OCR library; the rest of the app works offline.
- Sample tariff/data are labelled sample; generic tariff is editable per
  DISCOM. The Karnataka preset models only what the one anonymised real
  bill shows; wider Gruha Jyothi rules are not claimed, and the 200-unit
  line is labelled a user-set danger target.
- Backend is deploy-ready but not yet deployed (see above); the daily
  alarm scans the readings table, fine at hackathon scale.

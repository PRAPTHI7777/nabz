# Nabz: Bill Ka Postmortem

> Winter means geyser, heater, guests and festive lights — and a January
> bill nobody can explain. My real bill was **140 units, Rs 574**, but that
> one number cannot say which appliance used the electricity, or when my
> 54-unit Gruha Jyothi entitlement runs out. Nabz answers with
> measurement, not guesses: it reads the meter's own pulse.

**Live app:** https://prapthi7777.github.io/nabz/ (GitHub Pages, HTTPS)
**Repository:** https://github.com/Prapthi7777/nabz
**AWS:** deploy-ready SAM backend in `aws/` (API Gateway, Lambda,
Textract, DynamoDB, S3, EventBridge, SNS) — see `aws/DEPLOY.md`. The
frontend runs fully without the backend; no AWS hosting is claimed live.
The deployed `index.html` is a single-file build of this same app
(modular source: `app.js`, `styles.css`, `js/`), kept single-file so the
live page can never break on a partial upload.

Built solo for **WeMakeDevs Bharat Builds Tour — Winter Hacks**
(17-20 Dec 2026, winter/festive theme).

---

## The winter moment

Winter is when the Indian home's electricity bill quietly explodes:
room heaters, geysers, guests staying over, festive lights. The damage is
done by *thresholds* — in the sample slab tariff, cross 300 units and every
extra unit costs the top rate; on the builder's real Karnataka LT-1 bill,
cross the 54-unit Gruha Jyothi entitlement and extra units become chargeable
while the entitlement subsidy still applies.
But families only find out when the bill arrives, and then it's an argument,
not evidence: who ran what, for how long, and what will next month cost if
nothing changes?

Nabz answers three questions with numbers, not opinions:

1. **Postmortem:** which appliance actually ate the bill. A plain bill
   only states total units, so Nabz infers the split backwards from that
   total (typical-use priors, constrained least squares), or uses manual
   hours / Pulse-measured watts — every row labelled measured, manual, or
   inferred, with ranges and confidence shown.
2. **Pulse:** what is the house drawing *right now*, read off the meter's
   own blinking LED with a phone camera. No hardware to buy.
3. **Forecast:** when do we cross the costly slab or subsidy entitlement,
   what's the daily budget,
   and which single change saves the most rupees?

## Demo flow (under 3 minutes)

1. Open the app → sample bill loaded (labelled **sample**): 468 units,
   ₹3,004. Or upload a bill photo in section 02 (choose/take photo, or
   try the labelled sample bill image): values are read in the browser,
   shown with confidence and source lines, and applied only after you
   confirm. Breakdown shows where the money went. Selecting
   **Karnataka LT-1 + Gruha Jyothi (real bill)** loads the anonymised real
   pilot: 140 units, 54 entitlement units, 86 chargeable, ₹574 net payable.
2. Culprit ranking: **Heater 240 units (51.3%)**, Geyser 120 (25.6%),
   Fridge 45, Lights+TV 36, Kitchen+washing 16, inferred remainder 11 —
   98% coverage, every row labelled measured/manual/inferred + confidence.
   On the Karnataka real bill, **Estimate my appliance split** turns on
   automatically: tick the appliances you have and Nabz estimates hours/day
   and share backwards from the 140-unit total (see below).
3. **Pulse mode:** real pilot on the builder's meter: baseline blink gap
   5.07 s (~222 W), geyser ON gap 0.70 s (~1,607 W) — see pilot proof
   below. The app also has a clearly-labelled simulated pulse demo.
4. **Forecast:** 286 units in 18 days, 12 days left, target 400 →
   projected **468.8 units, ₹3,010**, costly-slab (300) crossing in
   **~0.92 days**, daily budget **9.5 units/day**, signal **RED**.
   Top action: heater 1 h/day less for 12 days saves 24 units ≈ **₹192**
   at the ₹8 top rate.
5. Meter readings + drift; plain-English agent report of the same numbers.
6. Tests/eval + AWS deploy-ready backend (see below).

## Features

- **Bill photo reading** — upload or photograph the bill; OCR runs in the
  browser (Tesseract.js, loaded on demand), a deterministic parser
  (`js/bill-ocr.js`) extracts units, amount payable, fixed/energy/other
  charges, meter readings, reading date, entitlement/subsidy/chargeable
  units and billing period, each with confidence and
  the source line it came from. Values are editable and applied only on
  confirmation — never silently. The photo is not uploaded. A labelled
  sample bill image (`sample-bill.svg`) tests the flow end to end.
- **Bill postmortem** — bill photo, manual entry + labelled sample bill,
  generic slab breakdown or Karnataka gross/subsidy/net breakdown, culprit
  ranking with source labels
  (**measured / manual / inferred**) and confidence per appliance.
- **Appliance-split inference** (`js/inference.js`) — a plain bill reading
  is not useful on its own: it states total units, not which appliance used
  what. Tick the appliances you have (geyser, fridge, fans+lights, heater,
  AC, washing, kitchen…), optionally correct their watts, and Nabz solves
  backwards for hours/day per appliance: constrained weighted least squares
  keeps estimated hours as close as possible to typical-use priors (fridge
  continuous duty, geyser 0.5–1.5 h/day bursts, fans long hours…) while
  reproducing the billed total exactly. Output is ranges + confidence,
  never fake exactness; if the selected appliances cannot explain the bill
  within plausible hours, the gap is shown as an **unexplained remainder**
  instead of being forced. Pulse-measured watts can replace label watts
  and raise that row's confidence. Manual hours entry remains available.
- **Manual appliance fallback, inside the detection panel** — a
  subordinate "Camera not available? Add appliances manually" expander
  under the camera, not a separate section. Add/edit/remove appliances
  with presets (heater, geyser, fridge…). It opens automatically if the
  camera fails or cannot see a clear LED pulse, and the same list labels
  camera-detected load jumps.
- **Pulse mode** — phone camera reads the meter impulse LED blink rate
  (imp/kWh printed on the meter) → live watts, load-jump labelling against
  your appliance list, confidence score, graceful fallback. Plus a
  clearly-labelled **simulated pulse demo** with heater/geyser toggles.
- **Threshold forecast** — generic editable slabs with costly-slab crossing,
  or Karnataka LT-1 + Gruha Jyothi preset with entitlement crossing plus a
  clearly labelled user-set 200-unit danger target; projected units + bill,
  daily budget, RED/AMBER/GREEN signal, ranked rupee actions.
- **Meter readings + drift** — save readings, see units/day drift between
  them; persisted in `localStorage`.
- **Agent report** — plain-English explanation of the results.
  **Deterministic engines decide every number**; the agent never invents
  a figure.

## How Pulse works

Almost every Indian digital meter has an impulse LED that blinks once per
fixed amount of energy; the rate (e.g. **3200 imp/kWh**) is printed on the
meter. Blink faster = drawing more power:

```
Power (W) = 3,600,000 / (impPerKwh × seconds between blinks)
```

Example: at 3200 imp/kWh, a blink every 0.5 s means
3,600,000 / (3200 × 0.5) = **2250 W** — heater + a bit more. Switch the
heater off and the interval stretches; that jump (or drop) is *measured*
proof of what the heater costs, labelled against your appliance list with
a confidence value. No smart plug, no CT clamp, no hardware.

## Sample data (labelled sample in the app)

Sample tariff: 0–100 units ₹3, 101–200 ₹4.5, 201–300 ₹6.5, >300 ₹8;
fixed ₹150, other ₹110. Sample bill: **468 units = ₹3,004**
(energy ₹2,744). Burn 15.23 units/day. Forecast sample: 286 units in
18 days, 12 remaining, target 400 → projected 468.8 units, ₹3,010,
crossing in ~0.92 days, daily budget 9.5 units/day, **RED**.
All sample figures are labelled as sample in the UI; tariff is editable
for your own DISCOM. The Karnataka preset below is separate real-bill data,
anonymised.
### Real bill pilot (anonymised, Karnataka MESCOM LT-1)

The builder's real December bill (reading date 11-12-2026; name, address and
all account/consumer/RR/bill numbers removed) is now a selectable preset:
**Karnataka LT-1 + Gruha Jyothi (real bill)**.

| Item | Bill value |
|---|---|
| Sanctioned load | 3 kW |
| Previous consumption | 187 units |
| Present / previous reading | 6991 / 6851 |
| Consumption | **140 units** |
| Entitlement / subsidy units | **54** |
| Chargeable units | **86** |
| Fixed charges | 3 × ₹150 = ₹450.00 |
| Energy charges | 140 × ₹5.80 = ₹812.00 |
| FPPCA | 140 × ₹0.03 = ₹4.20 |
| P&G surcharge | 140 × ₹0.35 = ₹49.00 |
| Tax (9% of energy) | ₹73.08 |
| Gross subtotal | ₹1,388.28 |
| Gruha Jyothi subsidy | −₹811.91 (fixed ₹450 + 54 units: energy ₹313.20 + FPPCA ₹1.62 + P&G ₹18.90 + tax ₹28.19) |
| Bill amount | ₹576.37 |
| Others adjustment | −₹2.48 |
| Net payable | **₹574** (due 28-12-2026) |

This changes the winter story for this home: it is not only a generic slab.
The geyser pushes consumption past the **54-unit subsidy entitlement**, after
which extra units are chargeable at about **₹6.70/unit** on this bill model
(₹5.80 + ₹0.03 + ₹0.35 + 9% tax on energy), while the entitlement subsidy
still applies. Nabz therefore forecasts two lines for this preset: the
entitlement crossing, and a **user-set 200-unit danger target**. The
200-unit line is a warning target set in the app; the bill itself does not
verify a Gruha Jyothi rule at 200 units, and Nabz does not claim one.

#### Inferred appliance split for this real bill

The bill alone does not say which appliance used the 140 units. Selecting
the Karnataka preset turns on split inference with the home's appliances —
geyser at its **Pulse-measured 1,385W** (not the 2,000W label), fridge,
fans+lights, washing machine, kitchen. Estimated split (inferred, ranges
shown in the app):

| Appliance | Est. h/day | Units | Share |
|---|---|---|---|
| Fridge | ~9.8 (7.4–12.2) | 44.1 | 31.5% |
| Geyser (measured watts) | ~1.0 (0.7–1.2) | 39.9 | 28.5% |
| Fans + lights | ~4.9 (2.0–7.9) | 36.8 | 26.3% |
| Kitchen | ~0.6 (0–1.2) | 13.8 | 9.9% |
| Washing machine | ~0.7 (0.3–1.2, 15 days) | 5.4 | 3.9% |

Estimated hours reproduce the billed 140 units exactly; typical-use priors
alone would give ~155 units, so the solver trims hours slightly. Many
combinations can produce the same total — that is why rows carry ranges
and medium/low confidence, and why daily meter readings + Pulse jumps
sharpen the estimate over time.


## Architecture

![Nabz architecture](architecture.svg)

```mermaid
flowchart LR
    subgraph Browser["Browser / phone (offline-first)"]
        UI["index.html + js/ modules<br/>tariff · forecast · pulse · inference · agent"]
        LS[("localStorage<br/>readings + drift")]
        CAM["📷 Camera → meter LED<br/>live watts"]
        UI --- LS
        CAM --> UI
    end
    AMP["GitHub Pages<br/>static + HTTPS"] -->|serves| UI
    UI -.->|optional sync| API["API Gateway HttpApi"]
    API --> LAM["Lambda nodejs20.x"]
    LAM --> DDB[("DynamoDB pk/sk<br/>readings/history")]
    LAM --> S3[("S3 private<br/>bill/meter photos")]
    EB["EventBridge<br/>daily 09:00 IST"] --> LAM
    LAM -->|crossing ≤ 3 days| SNS["SNS email alert"]
```

Details: [ARCHITECTURE.md](ARCHITECTURE.md) ·
Deploy steps: [aws/DEPLOY.md](aws/DEPLOY.md)

## Run locally

ES modules require HTTP — opening `index.html` via `file://` will not work.

```bash
# from this folder:
python3 -m http.server 8000
# or:
npx serve .
```

Then open <http://localhost:8000>. Camera (Pulse) works on `localhost`;
on a phone it needs an HTTPS URL (the live GitHub Pages link above).

## Tests & eval

```bash
node --test tests/        # unit tests for tariff / forecast / pulse engines
node eval/run-eval.mjs    # synthetic eval (see eval/EVAL_REPORT.md)
```

Method: synthetic households/bills with known ground truth are run through
the deterministic engines to check culprit ranking, forecast and pulse
maths. Results: see `eval/EVAL_REPORT.md` (not restated here, so this
README never drifts from the actual report).

## AWS

Deploy-ready backend in [`aws/`](aws/): SAM template
([`aws/template.yaml`](aws/template.yaml)) + Lambda
([`aws/lambda/index.mjs`](aws/lambda/index.mjs)) — API Gateway HttpApi,
Lambda, DynamoDB, private S3, EventBridge daily slab alarm, SNS alerts,
least-privilege IAM. Frontend live on GitHub Pages over HTTPS.

**Honest status: not yet deployed** (no AWS account connected during the
build). Exact steps, smoke tests, cost estimate (≈ $0–1/month at
hackathon scale) and teardown: [aws/DEPLOY.md](aws/DEPLOY.md).
The app is complete offline without the backend; AWS adds sync + the
daily "crossing in 3 days" email that arrives *before* the January bill.

## How is this different from existing solutions?

These exist, and Nabz does not claim to be first or only:

| | Desi Utility AI Bill Explainer | Bharat Smart Services | Wattly | **Nabz** |
|---|---|---|---|---|
| Explains a past bill | ✅ core feature | ✅ | Partial | ✅ postmortem + slab breakdown |
| Slab-crossing warning | — | — | ✅ | ✅ crossing date + daily budget + RED/AMBER/GREEN |
| Manual meter readings | — | — | ✅ | ✅ + drift memory |
| Appliance estimates | — | ✅ | ✅ estimates | ✅ manual presets + ranking |
| **Measured live watts, no hardware** | — | Sells smart plugs/hardware | — | ✅ **camera reads meter LED pulse** |
| Appliance jump proof (heater ON = +2000 W) | — | Via its hardware | — | ✅ from pulse, labelled + confidence |
| Source/confidence per culprit | — | — | — | ✅ measured/manual/inferred |

Camera LED readers also already exist — obscure ones like **Energy Meter
Reader** and **My Electric Meter** (Android) and **Stroom Meter** (iOS)
read the blinking LED with an imp/kWh setting, and in India
**WattReceipt Opto** does optical pulse sensing + bill prediction with a
clip-on hardware sensor you buy and install. Nabz is **not first and does
not claim to be**. The defensible difference is the combination, for an
Indian winter home, with **no extra hardware**: last bill ka postmortem +
phone-camera nabz for live heater/geyser culprit proof + manual appliance
fallback/calibration when the LED is not visible + Indian slab
forecast/alarm before January repeats December.

> "Camera LED readers exist. Bill explainers exist. Slab warnings exist.
> Nabz connects them for an Indian winter home — no smart plug, no
> clip-on sensor."

### Pulse timing (honest physics)

`P(W) = 3,600,000 / (imp_per_kWh × seconds_between_pulses)`. At
3200 imp/kWh: a 180 W baseline pulses every **6.25 s**, 100 W every
11.25 s, 1 kW every 1.125 s, and 2,180 W (baseline + heater) every
**~0.52 s**. So heater/geyser jumps are fast and dramatic, but low loads
need patience — the UI shows "waiting for next nabz…" with elapsed time
and confidence instead of faking instant watts, and estimates use the
median interval so one missed blink does not wreck the reading.

### 2-minute meter test (the test used for the pilot above)

1. Photograph the meter faceplate only — do not open the box, touch
   wiring, or break seals.
2. Note the imp/kWh value and whether the pulse LED is visible/accessible.
3. Record 20–30 s baseline, then heater or geyser on for 20–30 s if safe
   and normally used.
4. Compare the measured jump with the appliance label / manual entry.
5. If the LED is inaccessible, the demo still works: manual insertion +
   postmortem + drift. Pulse is "supported where visible", not a single
   point of failure.

## Real pilot proof (20 Dec 2026, builder's home)

Pulse was tested on a real home meter (3200 imp/kWh, red CAL LED),
frame by frame from phone video:

| State | Blinks | Median gap | Pulse estimate |
|---|---|---|---|
| Baseline | 6 in ~30 s | 5.07 s | **~222 W** |
| Geyser ON | 29 in 20.6 s | 0.70 s | **~1,607 W** |

Measured jump: **≈ +1,385 W** when the geyser was switched on.
Cross-check: the meter display showed ~7.95–8.02 A at ~200.6 V with the
geyser on (≈1,595–1,609 VA), matching the pulse estimate. This is one
home, one meter, phone video — pilot proof, not billing-grade metering.

**Why not the full 2,000 W on the geyser's label?** That rating assumes
its rated supply voltage (typically 230–240 V), but the meter showed
only ~200.6 V during the clip. A geyser element is a resistor, so its
power scales with V²/R: at 200.6 V a 2,000 W element would draw
≈ 2,000 × (200.6/230)² ≈ **1,521 W** if rated at 230 V, or
≈ 2,000 × (200.6/240)² ≈ **1,397 W** if rated at 240 V. The measured
jump of ≈ +1,385 W sits right against that range; the small remainder
is baseline loads cycling between the two clips and normal element
tolerance. That is the point of Nabz: it measures the actual draw in
your home at your voltage, not the number printed on the label — and
the bill is charged on actual units, not label watts.

![Real meter pilot proof](pilot-proof.png)

## Limitations (honest failure cases)

- **Pulse needs the LED visible:** bright sunlight, a meter inside a locked
  box / far from home, or a dirty meter window can defeat the camera.
  Manual appliance entry and the simulated demo are the fallbacks, and
  confidence drops visibly when the blink rhythm is unsteady.
- **Wrong imp/kWh = wrong watts.** The value must be read off the meter;
  Nabz shows the formula and the assumed value rather than hiding it.
- **Camera frame rate** limits how fast a blink can be resolved at very
  high loads; Pulse is measured-with-confidence, not billing-grade.
- **Tariff varies by DISCOM/state/scheme** — sample tariff is labelled
  sample and editable; the Karnataka preset models only what the one real
  bill shows and does not assert wider Gruha Jyothi rules. Nabz does not
  auto-fetch your DISCOM's latest order.
- **Backend not yet deployed** (see AWS section). Daily alarm scans the
  readings table — fine at hackathon scale, would need a GSI/Streams
  design at real scale.
- Inferred remainder (11 units in the sample) is honestly labelled
  inferred — Nabz shows the gap instead of forcing 100%.

## Roadmap

- Deploy the SAM backend; daily SNS alarm live for pilot homes.
- Wire the confirmation UI to the deployed `POST /bill-ocr` Textract
  route for harder photos (route + IAM already in the SAM template).
- More DISCOM tariff presets (state-wise) with source links.
- Pulse calibration flow: known-load check (heater on/off) to auto-verify
  imp/kWh.
- WhatsApp-style alert delivery alongside email.

---

*Solo build, Winter Hacks 2026. Sample data is labelled sample; real-bill
pilot data is anonymised; every number above matches the engines' maths.*

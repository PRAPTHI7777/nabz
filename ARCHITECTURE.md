# Nabz — Architecture

![Nabz architecture](architecture.svg)

## Principle: deterministic engines decide numbers

Every rupee, unit, watt and date in Nabz comes from plain deterministic
code (`js/tariff.js`, `js/forecast.js`, `js/pulse.js`) — never from an LLM.
The agent report layer (`js/agent.js`) only *explains* numbers the
engines already computed, and every culprit carries a source label
(**measured / manual / inferred**) plus a confidence value, so the user can
see what is proof and what is a guess.

## Frontend (works fully offline)

- Static web app: `index.html` + `styles.css` + ES modules in `js/`
  (`tariff.js`, `forecast.js`, `pulse.js`, `agent.js`, `bill-ocr.js`).
  No build step.
- **Bill photo reading** runs in the browser: Tesseract.js (loaded from
  CDN only when a photo is uploaded) reads the text, `js/bill-ocr.js`
  deterministically extracts units/charges/readings/period with
  confidence + source lines, and the user confirms before applying.
  The photo is not uploaded. First OCR use needs network for the
  library; everything else works offline.
- State (appliances, tariff, meter readings, drift history) persists in
  **localStorage**. No account, no network needed for the core demo.
- **Pulse mode** uses the phone camera (`getUserMedia`, needs HTTPS or
  localhost) to watch the meter's impulse LED. Blink interval + the
  meter's printed imp/kWh gives live watts:
  `Power(W) = 3,600,000 / (impPerKwh × seconds between blinks)`
  (e.g. 2250 W at 3200 imp/kWh = one blink every 0.5 s).
  A clearly-labelled **simulated pulse demo** (heater/geyser toggles)
  exists for when no meter is reachable.
- Hosted live on **GitHub Pages** (static, HTTPS); AWS SAM backend deploy-ready in `aws/`, not claimed live.

## Backend (deploy-ready, not yet deployed — see `aws/DEPLOY.md`)

The backend adds sync and proactive alerts; the app does not depend on it.

| Piece | Role |
|---|---|
| **API Gateway (HttpApi)** | `POST /forecast`, `POST /readings`, `GET /readings`, `POST /pulse-estimate`, `POST /bill-ocr`; CORS enabled |
| **Textract** | `DetectDocumentText` behind `POST /bill-ocr`: bill photo in private S3 (or small base64) → text lines → same client parser + confirmation UI. Production path for harder photos than in-browser OCR handles |
| **Lambda** (nodejs20.x, `aws/lambda/index.mjs`) | Self-contained handler; duplicates the minimal tariff/forecast/pulse maths because SAM packages only `lambda/` (comment in code explains why) |
| **DynamoDB** (pk/sk, on-demand) | Readings/history: `pk=HOUSEHOLD#<id>`, `sk=READING#<iso-date>`; drift computed from consecutive readings |
| **S3** (private, encrypted, public access blocked) | Bill / meter photos |
| **EventBridge** (daily 09:00 IST) | Invokes Lambda slab-alarm check |
| **SNS** | Email alert when costly-slab crossing is within 3 days |

IAM is least-privilege: the Lambda can CRUD only its own table and bucket,
and publish only to its own SNS topic.

## Data flow

1. **Postmortem:** bill photo OCR (browser Tesseract, or Textract via
   `POST /bill-ocr` when deployed) → user-confirmed values, or manual
   entry / sample bill → `tariff.js` slab breakdown → culprit ranking.
   A plain bill only states total units, so `inference.js` estimates the
   appliance split backwards from that total: constrained weighted least
   squares over typical-use hours priors, solved via the Lagrange
   multiplier with bisection, hours clamped to prior bounds, unexplained
   remainder reported instead of forced. Rows are source=inferred with
   hours ranges and confidence; Pulse-measured watts may replace label
   watts. Manual hours entry remains the alternative and drives the
   forecast. Either way, culprit rows carry source + confidence.
2. **Pulse:** camera blink timestamps → `pulse.js` → live watts →
   load-jump labelling against the manual appliance list (heater ON =
   ~2000 W jump = measured proof, not a guess).
3. **Forecast:** units so far + recent burn → `forecast.js` → projected
   units/bill, threshold crossing date (costly slab, or subsidy entitlement + user-set danger target), daily budget, RED/AMBER/GREEN,
   ranked rupee actions. Same maths runs server-side in `POST /forecast`.
4. **Readings + drift:** manual meter readings saved locally (and synced
   via `POST /readings` when the backend is connected); drift = units/day
   between readings, feeding the burn rate.
5. **Alarm:** EventBridge → Lambda scans latest readings → crossing ≤ 3
   days → SNS email. The warning arrives *before* the costly slab, not
   after the January bill.

## Honest limitations

- Pulse accuracy depends on LED visibility, lighting, camera frame rate,
  and entering the correct imp/kWh. It is measured-with-confidence, not
  billing-grade. Manual appliance entry is always available as fallback.
- The daily alarm scans the table (fine at hackathon scale; a GSI/Streams
  design would replace the scan at real scale).
- Backend is deploy-ready but **not yet deployed**; no AWS account was
  connected during the build. `aws/DEPLOY.md` has the exact steps.

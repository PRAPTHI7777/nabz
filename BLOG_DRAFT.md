# Draft — AWS Builder Center

## My meter was blinking the answer all along: building Nabz for Winter Hacks

*Draft for AWS Builder Center. Student voice, honest status: the app is
built and works offline; the AWS backend is deploy-ready and next to go
live. Replace bracketed links before publishing.*

---

January at home follows a script. Heater on, geyser on, relatives staying
over, festive lights still up. Then the electricity bill arrives — in the
sample I built my app around, **468 units, ₹3,004** — and the house starts
its own investigation. Papa says it's the heater. Someone else says it's
the geyser. Nobody has proof, and by the time the bill arrives, the money
is already gone.

I built **Nabz: Bill Ka Postmortem** solo for the WeMakeDevs Winter Hacks
hackathon to fix exactly that moment. Tagline: *bill ka postmortem, meter
ki nabz se* — the bill's postmortem, from the meter's pulse.

### The postmortem: proof, labelled

You enter your bill (or load the clearly-labelled sample) and your
appliances — presets for heater, geyser, fridge, or add your own. Nabz
breaks the bill slab by slab (sample tariff: ₹3/₹4.5/₹6.5/₹8 across the
100/200/300-unit slabs, ₹150 fixed, ₹110 other) and ranks the culprits:
heater 240 units (51.3%), geyser 120 (25.6%), fridge 45, lights+TV 36,
kitchen+washing 16, and an 11-unit remainder it honestly labels
**inferred**. Every row carries a source label — measured, manual, or
inferred — plus a confidence value. 98% coverage, and the gap is shown,
not hidden.

That labelling mattered to me. Existing tools already explain bills
(Desi Utility), sell smart plugs (Bharat Smart Services), or warn about
slabs from manual readings (Wattly). I wasn't going to claim "first" or
"only". What I wanted was *measurement without buying hardware*.

### The pulse: your phone is the sensor

Look at your electricity meter. That little LED blinks once per fixed
amount of energy, and the rate — say **3200 imp/kWh** — is printed right
on the meter. Blink interval gives you live power:

```
Power (W) = 3,600,000 / (impPerKwh × seconds between blinks)
```

A blink every 0.5 seconds at 3200 imp/kWh is 2250 W. So Nabz's Pulse mode
points your phone camera at the LED, reads the blink rate, and shows live
watts. Switch the heater on and watch the jump — around 2000 W. That's
not an estimate from a form; that's the house, measured, with a
confidence score. There's also a clearly-labelled simulated pulse demo
with heater/geyser toggles, because not everyone's meter is reachable —
mine included, some days. Manual entry is always the fallback.

### The forecast: warn before the slab, not after

The part I care about most. In the sample, the house has used 286 units
in 18 days with 12 days left. At the current burn of 15.23 units/day,
Nabz projects **468.8 units and a ₹3,010 bill**, crossing the costly
300-unit slab in about **0.92 days**. Signal: RED. Daily budget to stay
on target: 9.5 units. And the top action is concrete: run the heater one
hour less each day for the remaining 12 days, save 24 units, roughly
**₹192** at the ₹8 top rate. Meter readings and drift are remembered in
localStorage, and the agent report explains all of it in plain English,
while deterministic engines,
never the LLM, decide every number.

### The AWS side (deploy-ready, honestly not deployed yet)

The app is a static site (`index.html` + ES modules, no build step) that
works fully offline. For hosting and the proactive alarm, I wrote a SAM
template, frontend live on **GitHub Pages** (HTTPS matters — the
camera API requires it), **API Gateway (HttpApi)** in front of a
**Lambda** (nodejs20.x) handling `/forecast`, `/readings` and
`/pulse-estimate`, **DynamoDB** (pk/sk, on-demand) for readings and drift
history, a private **S3** bucket for bill/meter photos, **EventBridge**
running a daily 09:00 IST slab-alarm check, and **SNS** emailing you when
the costly-slab crossing is within three days. IAM is least-privilege,
scoped to the stack's own resources. At hackathon scale the whole thing
should cost roughly $0–1 a month.

Honest status: I have **not deployed it yet** — no AWS account was
connected during the build, and I'd rather say that plainly than fake a
live link. The template, handler and step-by-step deploy guide are in the
repo [repo link], and deploying + confirming the SNS subscription is my
first post-hackathon task. The daily alarm currently scans the readings
table, which is fine at this scale and something I'd redesign with
Streams/GSIs before real users.

### What I learned

- The sensor you need might already be on the wall. The meter was
  broadcasting live power the whole time; I just had to read the blink.
- Honesty is a feature: sample labels, source labels, confidence, a
  simulated demo that *says* simulated. Users trust numbers that admit
  where they came from.
- Deterministic code for money, language models for language. The agent
  explains; the engines decide.

Nabz: bill ka postmortem, meter ki nabz se. Demo video [link] · Repo
[link]. If your January bill starts an argument this year, I hope your
meter gets to testify.

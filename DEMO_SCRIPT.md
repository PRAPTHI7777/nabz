# Nabz — Demo Script (< 3 minutes, solo at home)

**Setup before recording:** app open on laptop (sample bill loaded),
phone charged for the meter shot, heater in frame if possible. Record
screen + face cam, or screen only with voiceover. Keep it under 3:00.

---

## 0:00–0:25 — Hook: the January bill

*Show: app home / sample bill ₹3,004. If time allows, first upload the
sample bill image in section 02 and apply the confirmed values — that is
the bill-photo flow judges asked about; keep it to ~15 seconds.*

> "January. Heater chal raha hai, geyser chal raha hai, mehmaan aaye hue
> hain. Bill aaya — teen hazaar chaar rupaye. Papa bole: heater ne kiya
> hoga. Par proof kisi ke paas nahi. Main hoon [name], aur ye hai
> **Nabz: Bill Ka Postmortem** — bill ka postmortem, meter ki nabz se."

## 0:25–1:05 — Postmortem: the culprit, with proof labels

*Show: breakdown, then culprit ranking. Point at source labels. If using
the real-bill preset, select Karnataka LT-1 + Gruha Jyothi first and show
140 units / 54 entitlement / 86 chargeable / ₹574. The preset also turns on
**Estimate my appliance split** — scroll to that table: it is the answer to
"the bill only says total units, who used what?"*

> "Ye sample bill hai — 468 units, ₹3,004 — app mein clearly 'sample'
> labelled hai. Slab breakdown dikhata hai paisa gaya kahan. Aur culprit
> ranking: **heater 240 units, 51 percent**. Geyser 120. Fridge 45.
> Aur ye mera asli Karnataka bill preset hai — anonymised: 140 units,
> 54 entitlement units, 86 chargeable, net payable ₹574. Yahan kahani
> sirf slab ki nahi hai; geyser entitlement ke paar dhakelta hai, uske
> baad har extra unit chargeable hai.
> Har row pe label hai — measured, manual, ya inferred — aur confidence.
> 98 percent coverage, aur jo 11 units samajh nahi aaye, Nabz unhe
> 'inferred' bolke honestly dikhata hai. Numbers deterministic engine
> se aate hain, AI guess nahi karta.
>
> Aur asli bill pe ek problem hai: bill sirf total bolta hai — 140 units.
> Kaun sa appliance kitna kha gaya, bill nahi batata. Isiliye Nabz
> backwards solve karta hai: aap appliances tick karo, Nabz typical-use
> priors ke saath constrained least squares se hours estimate karta hai
> jo total ko exactly match kare. Mere ghar mein: fridge ~44 units,
> geyser ~40 — geyser ke watts label wale 2000 nahi, meter se measured
> 1385 hain — fans+lights ~37. Har estimate ke saath range hai, fake
> exact number nahi. Aur agar selected appliances bill explain hi nahi
> kar sakte, toh unexplained remainder alag dikhta hai."

## 1:05–1:50 — Pulse: the meter's heartbeat

*Show: Pulse mode. First the simulated demo (say so), toggle heater.*

> "Par manual entry toh estimate hai. Asli proof meter pe hai. Har meter
> ki LED blink karti hai — 3200 imp per kWh. Formula simple hai:
> watts barabar 36 lakh divided by imp-per-kWh guna blink ke beech ka
> time. Ye simulated demo hai — clearly labelled — heater ON…"
> *(toggle)* "…live watts seedha ~2000 watt jump. Heater OFF, wapas neeche."

*Cut to the real meter clip / pilot-proof.png — this was filmed at home on 20 Dec.*

> "Aur ye mera asli meter hai — 3200 imp per kWh. Baseline pe blink
> har 5.07 second, matlab ~222 watt. Geyser ON kiya toh gap gir gaya
> 0.70 second pe — ~1,607 watt. Jump: ~1,385 watt, measured. Meter
> display bhi ~8 ampere, ~200 volt dikha raha tha — cross-check match.
> Geyser pe 2,000 watt likha hai, par wo rating 230–240 volt pe hoti
> hai; mere ghar us waqt ~200 volt aa rahe the, aur resistive load ka
> power V-square se girta hai — expected hi ~1,400–1,520 watt tha.
> Nabz label nahi, asli draw measure karta hai — bill bhi asli units
> pe banta hai. Koi smart plug nahi, koi hardware nahi — phone hi
> sensor hai."

**Fallback if the meter LED is not visible** (locked box, too far, bad
light): stay on the simulated demo and say it plainly —

> "Mera meter is waqt camera ke saamne nahi hai, isliye ye simulated
> pulse hai — app mein bhi aise hi labelled hai. Ghar pe meter dikhe toh
> wahi screen real camera se chalti hai, aur na dikhe toh detection
> panel ke andar hi manual entry fallback khul jata hai."

Honesty here scores more than a faked "real" shot. Never pass the
simulation off as a real reading. Also say the existing-solutions line
out loud — judges respect it:

> "Camera LED readers pehle se hain, bill explainers bhi, slab warnings
> bhi. Nabz inhe Indian winter home ke liye jodta hai — postmortem,
> meter ki nabz, manual fallback, threshold alarm. No smart plug, no clip-on
> sensor."

**Timing honesty:** real pilot numbers — baseline gap 5.07 s (~222 W),
geyser ON gap 0.70 s (~1,607 W), jump ≈ +1,385 W, cross-checked against
the meter display (~7.95–8.02 A at ~200.6 V). If asked why the jump is
not the geyser's 2,000 W label: the rating assumes 230–240 V, supply was
~200.6 V, and resistive power scales as V²/R, so ≈1,397–1,521 W was
expected; the rest is baseline loads cycling and element tolerance.
Nabz measures actual draw, not the label. Low loads pulse slowly;
wait for it on camera, don't cut it away. That contrast *is* the demo.

## 1:50–2:25 — Forecast: warning before the threshold

*Show: forecast screen, RED signal.*

> "Ab asli sawaal: agla bill? 18 din mein 286 units ho chuke hain,
> 12 din baaki. Isi burn rate pe projection hai **468.8 units,
> ₹3,010** — aur costly slab, 300 units, sirf **0.92 din** mein cross
> hoga. Signal RED hai. Daily budget: 9.5 units. Aur sabse bada action:
> heater roz ek ghanta kam, 12 din — 24 units bache, top rate ₹8 pe
> **₹192 ki bachat**. Warning bill ke baad nahi, pehle milti hai.
> Karnataka preset mein do linein dikhti hain: 54-unit entitlement
> crossing, aur 200-unit danger target — dusri line app mein set ki hui
> warning hai, verified scheme rule nahi, aur app waisa hi label karta hai."

*Quick show: meter readings + drift, agent report.*

> "Meter readings se drift yaad rehta hai, aur agent report yehi
> numbers plain English mein samjhata hai."

## 2:25–3:00 — Eval + AWS close

*Show: terminal tests/eval briefly, then architecture.svg.*

> "Peeche deterministic engines hain — tariff, forecast, pulse — node
> tests aur synthetic eval ke saath, report repo mein hai. AWS pe
> GitHub Pages frontend, deploy-ready AWS SAM: API Gateway, Lambda, DynamoDB, S3, EventBridge ka
> daily threshold alarm aur SNS email alert — backend deploy-ready hai,
> template aur steps repo mein hain. Nabz: bill ka postmortem,
> meter ki nabz se. Dhanyavaad!"

---

## Recording tips

- **Rehearse once with a timer.** If over 3:00, cut the drift line first,
  never the Pulse jump or the RED forecast.
- **Zoom the browser to 125–150%** so ₹ figures are readable on a phone.
- Pre-load the sample bill; don't type live. Pre-open Pulse simulated demo.
- Meter shot: film separately, close-up, shade the LED from glare, hold
  steady 5–10 seconds. Splice it in — nobody needs one continuous take.
- Quiet room, phone mic close. Say numbers slowly: "468 units… ₹3,004."
- End card (2 s): name, project title, repo/live link placeholders filled.
- Export 1080p; check audio levels and that "simulated" label is visible
  in the Pulse segment before uploading.

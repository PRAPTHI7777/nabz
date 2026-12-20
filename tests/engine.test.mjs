// Engine tests for Nabz: Bill Ka Postmortem.
// Run: npm test   (node --test tests/)
// Every expected number below is hand-computed from the slab table /
// appliance list, not copied from engine output.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SLABS, billForUnits, marginalRate, costlySlabThreshold, validateSlabs,
  KARNATAKA_LT1_GRUHA_JYOTHI, gruhaJyothiBill, gruhaJyothiMarginalRate,
} from "../js/tariff.js";
import {
  applianceMonthlyKwh, applianceDailyKwh, totalDailyKwh, rankCulprits,
  forecast, rankedActions, meterDrift, isoDate,
} from "../js/forecast.js";
import {
  wattsFromInterval, intervalForWatts, detectBlinks, estimateWatts,
  classifyJump, simulatePulseTimestamps, simulateBrightnessSamples,
} from "../js/pulse.js";
import { explain, pulseVerdict } from "../js/agent.js";
import { parseBillText, parseOcrNumber } from "../js/bill-ocr.js";
import {
  APPLIANCE_PRIORS, KARNATAKA_INFERENCE_DEFAULTS,
  buildInferenceAppliances, inferApplianceSplit,
} from "../js/inference.js";

// Verified sample household (winter): heater + geyser dominate the bill.
const APPS = [
  { name: "Heater", watts: 2000, hoursPerDay: 4, days: 30 },          // 240 kWh
  { name: "Geyser", watts: 2000, hoursPerDay: 2, days: 30 },          // 120 kWh
  { name: "Fridge", watts: 150, hoursPerDay: 10, days: 30 },          //  45 kWh
  { name: "Lights+TV", watts: 200, hoursPerDay: 6, days: 30 },        //  36 kWh
  { name: "Kitchen+washing", watts: 800, hoursPerDay: 1, days: 20 },  //  16 kWh
]; // explained = 457 kWh of a 468-unit bill
const FIXED = 150, OTHER = 110;
const TODAY = new Date(2026, 11, 20); // 2026-12-20 local

const near = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual - expected) <= tol, msg ?? `${actual} not within ${tol} of ${expected}`);

// ---------------------------------------------------------------- tariff
describe("tariff: billForUnits", () => {
  it("0 units = ₹0 energy, no effective rate", () => {
    const b = billForUnits(0, DEFAULT_SLABS, 0, 0);
    assert.equal(b.energyCharge, 0);
    assert.equal(b.total, 0);
    assert.equal(b.effectiveRate, 0);
  });

  it("100 units stays entirely in slab 1: 100 × ₹3 = ₹300", () => {
    const b = billForUnits(100);
    assert.equal(b.energyCharge, 300);
    assert.equal(b.breakdown.length, 1);
    assert.deepEqual(b.breakdown[0], { from: 0, to: 100, units: 100, rate: 3, amount: 300 });
  });

  it("101st unit is billed at slab-2 rate: 300 + 1 × ₹4.5 = ₹304.5", () => {
    const b = billForUnits(101);
    assert.equal(b.energyCharge, 304.5);
    assert.equal(b.breakdown.length, 2);
    assert.equal(b.breakdown[1].units, 1);
    assert.equal(b.breakdown[1].rate, 4.5);
  });

  it("200 units: 300 + 100 × ₹4.5 = ₹750", () => {
    assert.equal(billForUnits(200).energyCharge, 750);
  });

  it("300 units (top of slab 3): 300 + 450 + 100 × ₹6.5 = ₹1400", () => {
    const b = billForUnits(300);
    assert.equal(b.energyCharge, 1400);
    assert.equal(b.breakdown.length, 3);
  });

  it("sample bill: 468 units, fixed 150, other 110 → energy ₹2744, total ₹3004", () => {
    const b = billForUnits(468, DEFAULT_SLABS, FIXED, OTHER);
    assert.equal(b.energyCharge, 2744); // 300+450+650+168×8
    assert.equal(b.total, 3004);
    assert.equal(b.fixedCharges, 150);
    assert.equal(b.otherCharges, 110);
    assert.equal(b.effectiveRate, 6.42); // 3004/468
    assert.deepEqual(b.breakdown.map((r) => r.units), [100, 100, 100, 168]);
    assert.deepEqual(b.breakdown.map((r) => r.amount), [300, 450, 650, 1344]);
    assert.equal(b.breakdown.at(-1).to, null); // open-ended top slab
  });

  it("fixed + other charges apply even at 0 units", () => {
    assert.equal(billForUnits(0, DEFAULT_SLABS, FIXED, OTHER).total, 260);
  });

  it("negative / garbage units clamp to 0, never a negative bill", () => {
    assert.equal(billForUnits(-50).total, 0);
    assert.equal(billForUnits("abc").total, 0);
  });

  it("custom single flat slab works (no costly threshold)", () => {
    const flat = [{ upTo: null, rate: 5 }];
    assert.equal(billForUnits(200, flat).energyCharge, 1000);
    assert.equal(costlySlabThreshold(flat), null);
  });
});

describe("tariff: marginalRate / costlySlabThreshold / validateSlabs", () => {
  it("marginal rate steps up exactly at slab edges", () => {
    assert.equal(marginalRate(0), 3);
    assert.equal(marginalRate(99), 3);
    assert.equal(marginalRate(100), 4.5); // next unit enters slab 2
    assert.equal(marginalRate(199), 4.5);
    assert.equal(marginalRate(200), 6.5);
    assert.equal(marginalRate(299), 6.5);
    assert.equal(marginalRate(300), 8);
    assert.equal(marginalRate(9999), 8);
  });

  it("costly slab threshold = start of top slab = 300", () => {
    assert.equal(costlySlabThreshold(DEFAULT_SLABS), 300);
    assert.equal(costlySlabThreshold([{ upTo: 50, rate: 2 }, { upTo: null, rate: 9 }]), 50);
  });

  it("validateSlabs accepts the default table", () => {
    assert.equal(validateSlabs(DEFAULT_SLABS), null);
  });

  it("validateSlabs rejects empty, negative rate, non-increasing, misplaced open slab", () => {
    assert.match(validateSlabs([]), /at least one slab/);
    assert.match(validateSlabs([{ upTo: 100, rate: -1 }]), /rate must be 0 or more/);
    assert.match(
      validateSlabs([{ upTo: 100, rate: 3 }, { upTo: 100, rate: 4 }]),
      /upper limit must increase/);
    assert.match(
      validateSlabs([{ upTo: null, rate: 3 }, { upTo: 100, rate: 4 }]),
      /Only the last slab can be open-ended/);
  });
});

describe("tariff: Karnataka LT-1 + Gruha Jyothi real-bill preset", () => {
  it("reconciles the anonymised real bill: 140 units, 54 entitlement, net ₹574", () => {
    const b = gruhaJyothiBill(140, { otherAdjustment: -2.48 });
    assert.equal(b.fixedCharges, 450);       // 3 kW × ₹150
    assert.equal(b.energyCharge, 812);       // 140 × ₹5.80
    assert.equal(b.fppca, 4.2);              // 140 × ₹0.03
    assert.equal(b.pgSurcharge, 49);         // 140 × ₹0.35
    assert.equal(b.tax, 73.08);              // 9% of energy charge only
    assert.equal(b.grossSubtotal, 1388.28);
    assert.equal(b.subsidy, 811.91);         // fixed + 54 entitlement units
    assert.equal(b.subsidyUnits, 54);
    assert.equal(b.chargeableUnits, 86);
    assert.equal(b.billAmount, 576.37);
    assert.equal(b.total, 573.89);           // after Others −2.48
    assert.equal(b.payableRounded, 574);
  });

  it("at or below entitlement, subsidy covers fixed + unit charges", () => {
    const b = gruhaJyothiBill(54);
    assert.equal(b.chargeableUnits, 0);
    assert.equal(b.total, 0);
    assert.equal(gruhaJyothiMarginalRate(20), 0);
  });

  it("marginal rate beyond entitlement includes energy, FPPCA, P&G and tax", () => {
    // 5.80 + 0.03 + 0.35 + 0.09×5.80 = 6.702 → ₹6.70/unit
    assert.equal(gruhaJyothiMarginalRate(54), 6.7);
    assert.equal(gruhaJyothiBill(55).total, 6.7);
  });

  it("entitlement and sanctioned load are configurable", () => {
    const b = gruhaJyothiBill(100, { sanctionedKw: 2, entitlementUnits: 40 });
    assert.equal(b.fixedCharges, 300);
    assert.equal(b.subsidyUnits, 40);
    assert.equal(b.chargeableUnits, 60);
    near(b.total, 60 * 6.702, 0.01);
  });
});

// ------------------------------------------------------- appliance maths
describe("appliance energy", () => {
  it("monthly kWh = W × h/day × days / 1000", () => {
    assert.equal(applianceMonthlyKwh(APPS[0]), 240); // heater
    assert.equal(applianceMonthlyKwh(APPS[1]), 120); // geyser
    assert.equal(applianceMonthlyKwh(APPS[2]), 45);  // fridge
    assert.equal(applianceMonthlyKwh(APPS[4]), 16);  // kitchen, 20 days
  });

  it("daily burn of sample household = 457/30 ≈ 15.23 units/day", () => {
    near(totalDailyKwh(APPS), 15.2333, 0.001);
    near(applianceDailyKwh(APPS[0]), 8, 1e-9); // heater alone: 8/day
  });
});

// ---------------------------------------------------------------- culprits
describe("rankCulprits", () => {
  const c = rankCulprits(APPS, 468);

  it("ranks Heater first: 240 kWh = 51.28% of the 468-unit bill", () => {
    assert.equal(c.rows[0].name, "Heater");
    assert.equal(c.rows[0].kwh, 240);
    assert.equal(c.rows[0].sharePct, 51.28);
    assert.equal(c.rows[1].name, "Geyser");
    assert.equal(c.rows[1].kwh, 120);
  });

  it("rows are sorted descending by kWh", () => {
    const kwhs = c.rows.map((r) => r.kwh);
    assert.deepEqual(kwhs, [...kwhs].sort((a, b) => b - a));
  });

  it("unexplained remainder becomes one inferred row: 468 − 457 = 11 kWh", () => {
    const last = c.rows.at(-1);
    assert.equal(last.source, "inferred");
    assert.equal(last.kwh, 11);
    assert.equal(last.confidence, "low");
    assert.equal(c.remainderKwh, 11);
    assert.equal(c.explainedKwh, 457);
  });

  it("coverage = 457/468 ≈ 0.98 → manual rows get medium-high confidence", () => {
    assert.equal(c.coverage, 0.98);
    assert.equal(c.rows[0].source, "manual");
    assert.equal(c.rows[0].confidence, "medium-high");
  });

  it("shares sum to ~100% including the inferred remainder", () => {
    near(c.rows.reduce((s, r) => s + r.sharePct, 0), 100, 0.1);
  });

  it("Pulse-measured source is labelled measured with high confidence", () => {
    const m = rankCulprits([{ ...APPS[0], source: "measured" }], 468);
    assert.equal(m.rows[0].source, "measured");
    assert.equal(m.rows[0].confidence, "high");
  });

  it("low coverage downgrades manual confidence and grows the remainder", () => {
    const partial = rankCulprits([APPS[2]], 468); // fridge only: 45/468 ≈ 0.10
    assert.equal(partial.coverage, 0.1);
    assert.equal(partial.rows[0].confidence, "low");
    assert.equal(partial.remainderKwh, 423);
  });

  it("over-explaining the bill caps coverage at 1 and adds no inferred row", () => {
    const over = rankCulprits(APPS, 300); // 457 explained > 300 billed
    assert.equal(over.coverage, 1);
    assert.equal(over.remainderKwh, 0);
    assert.ok(over.rows.every((r) => r.source !== "inferred"));
  });

  it("empty appliance list: everything is inferred, coverage 0", () => {
    const empty = rankCulprits([], 468);
    assert.equal(empty.coverage, 0);
    assert.equal(empty.rows.length, 1);
    assert.equal(empty.rows[0].kwh, 468);
    assert.equal(empty.rows[0].source, "inferred");
  });
});

// ---------------------------------------------------------------- forecast
describe("forecast", () => {
  const base = { slabs: DEFAULT_SLABS, fixedCharges: FIXED, otherCharges: OTHER, today: TODAY };

  it("sample: 286 used, 18 elapsed, 12 left, burn 15.23 → 468.8 units, ₹3010.4, red", () => {
    const f = forecast({
      ...base, unitsSoFar: 286, daysElapsed: 18, daysRemaining: 12,
      burnPerDay: totalDailyKwh(APPS), targetUnits: 400,
    });
    assert.equal(f.burnPerDay, 15.23);
    assert.equal(f.projectedUnits, 468.8);
    assert.equal(f.projectedBill.total, 3010.4);
    assert.equal(f.signal, "red");
    assert.equal(f.marginalRateNow, 6.5);
    assert.equal(f.topRate, 8);
  });

  it("sample crossing: threshold 300 in 0.92 days → date 2026-12-21", () => {
    const f = forecast({
      ...base, unitsSoFar: 286, daysElapsed: 18, daysRemaining: 12,
      burnPerDay: totalDailyKwh(APPS), targetUnits: 400,
    });
    assert.equal(f.crossing.threshold, 300);
    assert.equal(f.crossing.status, "crosses-this-cycle");
    assert.equal(f.crossing.daysToCross, 0.92); // (300−286)/15.2333
    assert.equal(f.crossing.date, "2026-12-21");
  });

  it("daily budget for target 400: (400−286)/12 = 9.5 units/day", () => {
    const f = forecast({
      ...base, unitsSoFar: 286, daysElapsed: 18, daysRemaining: 12,
      burnPerDay: totalDailyKwh(APPS), targetUnits: 400,
    });
    assert.equal(f.dailyBudget, 9.5);
    assert.ok(f.burnPerDay > f.dailyBudget);
  });

  it("already crossed: 350 used → red, status already-crossed, marginal = top rate", () => {
    const f = forecast({ ...base, unitsSoFar: 350, daysElapsed: 20, daysRemaining: 10, burnPerDay: 10, targetUnits: 400 });
    assert.equal(f.crossing.status, "already-crossed");
    assert.equal(f.crossing.daysToCross, 0);
    assert.equal(f.crossing.date, "2026-12-20");
    assert.equal(f.signal, "red");
    assert.equal(f.marginalRateNow, 8);
    assert.equal(f.projectedUnits, 450);
    assert.equal(f.dailyBudget, 5);
  });

  it("exactly at threshold counts as already crossed", () => {
    const f = forecast({ ...base, unitsSoFar: 300, daysElapsed: 20, daysRemaining: 10, burnPerDay: 5 });
    assert.equal(f.crossing.status, "already-crossed");
  });

  it("safe + green: low burn, inside budget, far from threshold", () => {
    const f = forecast({ ...base, unitsSoFar: 100, daysElapsed: 15, daysRemaining: 15, burnPerDay: 5, targetUnits: 300 });
    assert.equal(f.projectedUnits, 175);
    assert.equal(f.crossing.status, "safe-this-cycle");
    assert.equal(f.crossing.daysToCross, 40); // (300−100)/5, beyond cycle
    assert.equal(f.signal, "green");
    assert.equal(f.dailyBudget, 13.33);
  });

  it("amber when burn exceeds daily budget even though slab is safe", () => {
    const f = forecast({ ...base, unitsSoFar: 100, daysElapsed: 10, daysRemaining: 20, burnPerDay: 8, targetUnits: 200 });
    assert.equal(f.crossing.status, "safe-this-cycle");
    assert.equal(f.dailyBudget, 5); // (200−100)/20 < burn 8
    assert.equal(f.signal, "amber");
  });

  it("amber when projection lands within 90% of the costly threshold", () => {
    const f = forecast({ ...base, unitsSoFar: 200, daysElapsed: 20, daysRemaining: 10, burnPerDay: 8 });
    assert.equal(f.projectedUnits, 280); // > 0.9 × 300, still safe
    assert.equal(f.crossing.status, "safe-this-cycle");
    assert.equal(f.signal, "amber");
    assert.equal(f.dailyBudget, null); // no target given
  });

  it("zero burn never crosses and is green", () => {
    const f = forecast({ ...base, unitsSoFar: 100, daysElapsed: 10, daysRemaining: 20, burnPerDay: 0 });
    assert.equal(f.crossing.status, "safe-this-cycle");
    assert.equal(f.crossing.daysToCross, null);
    assert.equal(f.projectedUnits, 100);
    assert.equal(f.signal, "green");
  });

  it("target already exceeded → daily budget floors at 0", () => {
    const f = forecast({ ...base, unitsSoFar: 450, daysElapsed: 25, daysRemaining: 5, burnPerDay: 10, targetUnits: 400 });
    assert.equal(f.dailyBudget, 0);
  });

  it("Karnataka preset: entitlement crossing + user-set 200 danger target", () => {
    const f = forecast({
      slabs: DEFAULT_SLABS, today: TODAY,
      tariffPreset: KARNATAKA_LT1_GRUHA_JYOTHI.id,
      gruhaJyothi: { sanctionedKw: 3, entitlementUnits: 54, dangerThresholdUnits: 200 },
      unitsSoFar: 40, daysElapsed: 10, daysRemaining: 20,
      burnPerDay: 5, targetUnits: 200,
    });
    assert.equal(f.projectedUnits, 140);
    assert.equal(f.projectedBill.total, 576.37); // no other adjustment in forecast
    assert.equal(f.crossing.threshold, 54);
    assert.equal(f.crossing.status, "crosses-this-cycle");
    assert.equal(f.crossing.daysToCross, 2.8);   // (54−40)/5
    assert.equal(f.dangerCrossing.threshold, 200);
    assert.equal(f.dangerCrossing.status, "safe-this-cycle");
    assert.equal(f.dangerCrossing.daysToCross, 32); // (200−40)/5, beyond cycle
    assert.equal(f.signal, "amber"); // past entitlement, below danger target
    assert.equal(f.topRate, 6.7);
    assert.equal(f.marginalRateNow, 0); // still within entitlement
  });

  it("Karnataka preset: danger target crossing turns signal red", () => {
    const f = forecast({
      slabs: DEFAULT_SLABS, today: TODAY,
      tariffPreset: KARNATAKA_LT1_GRUHA_JYOTHI.id,
      gruhaJyothi: { entitlementUnits: 54, dangerThresholdUnits: 200 },
      unitsSoFar: 180, daysElapsed: 20, daysRemaining: 10,
      burnPerDay: 5, targetUnits: 200,
    });
    assert.equal(f.crossing.status, "already-crossed");
    assert.equal(f.dangerCrossing.status, "crosses-this-cycle");
    assert.equal(f.dangerCrossing.daysToCross, 4);
    assert.equal(f.signal, "red");
    assert.equal(f.marginalRateNow, 6.7);
  });

  it("isoDate formats local dates as YYYY-MM-DD", () => {
    assert.equal(isoDate(new Date(2026, 0, 5)), "2026-01-05");
    assert.equal(isoDate(TODAY), "2026-12-20");
  });
});

// ----------------------------------------------------------------- actions
describe("rankedActions", () => {
  it("top lever: heater −1h/day × 12 days = 24 units × ₹8 = ₹192", () => {
    const actions = rankedActions(APPS, 12, 8);
    assert.equal(actions.length, 3); // top 3 only
    assert.equal(actions[0].appliance, "Heater");
    assert.equal(actions[0].cutHoursPerDay, 1);
    assert.equal(actions[0].unitsSaved, 24);
    assert.equal(actions[0].rupeesSaved, 192);
  });

  it("actions are sorted by rupees saved, descending", () => {
    const actions = rankedActions(APPS, 12, 8);
    const rs = actions.map((a) => a.rupeesSaved);
    assert.deepEqual(rs, [...rs].sort((a, b) => b - a));
  });

  it("short-use appliances get a 0.5h cut step, valued at the given rate", () => {
    const [a] = rankedActions([{ name: "Kitchen+washing", watts: 800, hoursPerDay: 1, days: 20 }], 12, 8);
    assert.equal(a.cutHoursPerDay, 0.5);
    assert.equal(a.unitsSaved, 4.8); // 0.8kW × 0.5h × 12
    assert.equal(a.rupeesSaved, 38); // 4.8 × 8 = 38.4 → 38
  });

  it("zero-hour / zero-watt appliances produce no actions", () => {
    assert.deepEqual(rankedActions([{ name: "Off", watts: 0, hoursPerDay: 0, days: 30 }], 12, 8), []);
  });
});

// -------------------------------------------------------------- meter drift
describe("meterDrift", () => {
  const r = (date, reading) => ({ date, reading });

  it("on-track: 150 units in 10 days = 15/day vs expected 15 → drift 0%", () => {
    const d = meterDrift([r("2026-12-02", 100), r("2026-12-12", 250)], 15);
    assert.equal(d.status, "ok");
    assert.equal(d.actualBurnPerDay, 15);
    assert.equal(d.driftPct, 0);
    assert.equal(d.verdict, "on-track");
  });

  it("burning faster: 20/day vs 15 expected → +33.33%", () => {
    const d = meterDrift([r("2026-12-02", 100), r("2026-12-12", 300)], 15);
    assert.equal(d.verdict, "burning-faster");
    assert.equal(d.driftPct, 33.33);
  });

  it("burning slower: 10/day vs 15 expected → −33.33%", () => {
    const d = meterDrift([r("2026-12-02", 100), r("2026-12-12", 200)], 15);
    assert.equal(d.verdict, "burning-slower");
    assert.equal(d.driftPct, -33.33);
  });

  it("unsorted readings are sorted before computing", () => {
    const d = meterDrift([r("2026-12-12", 250), r("2026-12-02", 100)], 15);
    assert.equal(d.status, "ok");
    assert.equal(d.fromDate, "2026-12-02");
    assert.equal(d.unitsUsed, 150);
  });

  it("one reading → need-two-readings", () => {
    assert.equal(meterDrift([r("2026-12-02", 100)], 15).status, "need-two-readings");
    assert.equal(meterDrift([], 15).status, "need-two-readings");
  });

  it("reading going backwards is flagged, not turned into negative burn", () => {
    assert.equal(
      meterDrift([r("2026-12-02", 300), r("2026-12-12", 200)], 15).status,
      "reading-went-backwards");
  });

  it("same-day readings cannot give a burn rate", () => {
    assert.equal(
      meterDrift([r("2026-12-02", 100), r("2026-12-02", 110)], 15).status, "same-day");
  });
});

// ------------------------------------------------------------------- pulse
describe("pulse maths", () => {
  it("2250W at 3200 imp/kWh blinks every 0.5s (verified sample)", () => {
    assert.equal(intervalForWatts(2250, 3200), 0.5);
    assert.equal(wattsFromInterval(0.5, 3200), 2250);
  });

  it("watts ↔ interval round-trips across loads and meter constants", () => {
    for (const imp of [1600, 3200]) {
      for (const w of [60, 150, 500, 1000, 2000, 3500]) {
        near(wattsFromInterval(intervalForWatts(w, imp), imp), w, 1e-9);
      }
    }
  });

  it("invalid inputs return null instead of NaN/Infinity", () => {
    assert.equal(wattsFromInterval(0, 3200), null);
    assert.equal(wattsFromInterval(0.5, 0), null);
    assert.equal(intervalForWatts(0, 3200), null);
    assert.equal(intervalForWatts(-100, 3200), null);
  });

  it("low load = long interval: 150W @1600 imp → one blink per 15s", () => {
    assert.equal(intervalForWatts(150, 1600), 15);
  });
});

describe("estimateWatts from simulated blink timestamps", () => {
  const estimate = (cfg) =>
    estimateWatts(simulatePulseTimestamps({ watts: 2000, impPerKwh: 3200, durationSec: 20, seed: 42, ...cfg }), 3200);

  it("clean signal: within 2% of 2000W, high confidence", () => {
    const e = estimate({});
    near(e.watts, 2000, 40);
    assert.equal(e.confidence, "high");
    assert.ok(e.blinkCount >= 30);
  });

  it("5% interval jitter: median keeps error within 8%", () => {
    near(estimate({ jitterPct: 5 }).watts, 2000, 160);
  });

  it("10% missed blinks: median interval is robust (error within 5%)", () => {
    // Missed blinks create 2× intervals; a mean would sag ~10%, median doesn't.
    near(estimate({ missRate: 0.1 }).watts, 2000, 100);
  });

  it("jitter + missed combined: still within 8%", () => {
    near(estimate({ jitterPct: 5, missRate: 0.1 }).watts, 2000, 160);
  });

  it("fewer than 2 blinks → watts null, confidence none (honest no-reading)", () => {
    for (const times of [[], [1000]]) {
      const e = estimateWatts(times, 3200);
      assert.equal(e.watts, null);
      assert.equal(e.confidence, "none");
    }
  });

  it("low camera contrast downgrades high confidence to medium", () => {
    const times = simulatePulseTimestamps({ watts: 2000, impPerKwh: 3200, durationSec: 20, seed: 42 });
    assert.equal(estimateWatts(times, 3200, { contrast: 10 }).confidence, "medium");
    assert.equal(estimateWatts(times, 3200, { contrast: 180 }).confidence, "high");
  });

  it("simulation is deterministic for a fixed seed", () => {
    const a = simulatePulseTimestamps({ watts: 1000, impPerKwh: 1600, jitterPct: 5, missRate: 0.1, seed: 9 });
    const b = simulatePulseTimestamps({ watts: 1000, impPerKwh: 1600, jitterPct: 5, missRate: 0.1, seed: 9 });
    assert.deepEqual(a, b);
  });
});

describe("detectBlinks on simulated brightness samples", () => {
  it("recovers ~2000W from a 30fps brightness stream (within 5%)", () => {
    const { samples, trueBlinks } = simulateBrightnessSamples({
      watts: 2000, impPerKwh: 3200, durationSec: 30, noise: 6, seed: 7,
    });
    const { blinks, contrast } = detectBlinks(samples);
    // First true blink sits at t=0 (already above threshold), so detected
    // count is true−1 by design; the interval estimate is unaffected.
    assert.ok(Math.abs(blinks.length - (trueBlinks.length - 1)) <= 1,
      `detected ${blinks.length}, true ${trueBlinks.length}`);
    assert.ok(contrast > 100);
    near(estimateWatts(blinks, 3200, { contrast }).watts, 2000, 100);
  });

  it("recovers a low 150W load given a long enough window", () => {
    const { samples } = simulateBrightnessSamples({
      watts: 150, impPerKwh: 3200, durationSec: 60, noise: 6, seed: 7,
    });
    const { blinks, contrast } = detectBlinks(samples);
    near(estimateWatts(blinks, 3200, { contrast }).watts, 150, 15);
  });

  it("too few samples → no blinks, no crash", () => {
    assert.deepEqual(detectBlinks([{ t: 0, brightness: 200 }]).blinks, []);
    assert.deepEqual(detectBlinks([]).blinks, []);
  });

  it("flat brightness (no LED in frame) yields no confident reading", () => {
    const flat = Array.from({ length: 300 }, (_, i) => ({ t: i * 33, brightness: 40 }));
    const { blinks, contrast } = detectBlinks(flat);
    assert.equal(contrast, 0);
    assert.equal(estimateWatts(blinks, 3200, { contrast }).watts, null);
  });
});

describe("classifyJump", () => {
  it("+1950W jump matches Heater ON (within ±35% of rated 2000W)", () => {
    const j = classifyJump(1950, APPS);
    assert.equal(j.matched, true);
    assert.equal(j.label, "Heater");
    assert.equal(j.direction, "on");
    assert.equal(j.matchErrorPct, 3);
  });

  it("−2000W jump matches an appliance switching OFF", () => {
    const j = classifyJump(-2000, APPS);
    assert.equal(j.matched, true);
    assert.equal(j.direction, "off");
    assert.equal(j.matchErrorPct, 0);
  });

  it("nearest appliance wins when several are in range", () => {
    // 700W is 12.5% from Kitchen+washing (800W), far from everything else.
    assert.equal(classifyJump(700, APPS).label, "Kitchen+washing");
  });

  it("400W matches nothing in the sample list → Unknown load", () => {
    const j = classifyJump(400, APPS); // 100% off Lights+TV, 50% off Kitchen
    assert.equal(j.matched, false);
    assert.equal(j.label, "Unknown load");
    assert.equal(j.matchErrorPct, null);
  });
});

// ------------------------------------------------------------------- agent
describe("agent explanation layer", () => {
  const culprits = rankCulprits(APPS, 468);
  const f = forecast({
    slabs: DEFAULT_SLABS, fixedCharges: FIXED, otherCharges: OTHER, today: TODAY,
    unitsSoFar: 286, daysElapsed: 18, daysRemaining: 12,
    burnPerDay: totalDailyKwh(APPS), targetUnits: 400,
  });
  const lines = explain({ culprits, forecastResult: f, actions: rankedActions(APPS, 12, 8), drift: null });
  const text = lines.join("\n");

  it("names the top culprit with its share", () => {
    assert.match(text, /Heater/);
    assert.match(text, /51\.28%/);
  });

  it("states the costly-slab crossing date and top rate", () => {
    assert.match(text, /2026-12-21/);
    assert.match(text, /300 units/);
    assert.match(text, /₹8/);
  });

  it("states projected units, bill, and the daily budget gap", () => {
    assert.match(text, /468\.8 units/);
    assert.match(text, /9\.5 units/);
  });

  it("warns when coverage is low instead of sounding certain", () => {
    const low = explain({ culprits: rankCulprits([APPS[2]], 468), forecastResult: null, actions: [], drift: null });
    assert.match(low.join("\n"), /only 10% of the bill/);
  });

  it("Karnataka agent lines label entitlement and user-set danger target honestly", () => {
    const gf = forecast({
      slabs: DEFAULT_SLABS, today: TODAY,
      tariffPreset: KARNATAKA_LT1_GRUHA_JYOTHI.id,
      gruhaJyothi: { entitlementUnits: 54, dangerThresholdUnits: 200 },
      unitsSoFar: 180, daysElapsed: 20, daysRemaining: 10,
      burnPerDay: 5, targetUnits: 200,
    });
    const text = explain({ culprits, forecastResult: gf, actions: [], drift: null }).join("\n");
    assert.match(text, /Subsidy entitlement \(54 units\) is already crossed/);
    assert.match(text, /user-set 200-unit danger target crosses/);
    assert.match(text, /not a verified scheme rule/);
  });

  it("pulseVerdict reports live watts and the matched jump", () => {
    const v = pulseVerdict(
      { watts: 2250, confidence: "high", blinkCount: 12 },
      classifyJump(2000, APPS));
    assert.match(v, /2,250W/);
    assert.match(v, /Heater switching ON/);
  });

  it("pulseVerdict with no reading falls back to manual entry, no fake watts", () => {
    const v = pulseVerdict({ watts: null, confidence: "none" }, null);
    assert.match(v, /No pulse detected/);
    assert.match(v, /manual/);
  });
});


// ------------------------------------------------------------------- bill OCR
describe("bill photo OCR parser (synthetic Indian bill text)", () => {
  const CLEAN = `
    SAMPLE ELECTRICITY BILL
    Billing Period: 01/12/2026 to 31/12/2026
    Previous Reading: 1286
    Current Reading: 1754
    Units Consumed: 468
    Energy Charges: Rs 2744.00
    Fixed Charges: Rs 150.00
    Other Charges: Rs 110.00
    Amount Payable: Rs 3004.00
    Due Date: 15/01/2027`;

  it("extracts every field from a clean bill with source lines", () => {
    const { fields } = parseBillText(CLEAN);
    assert.equal(fields.units.value, 468);
    assert.equal(fields.units.confidence, "high");
    assert.match(fields.units.source, /Units Consumed/);
    assert.equal(fields.amountPayable.value, 3004);
    assert.equal(fields.fixedCharges.value, 150);
    assert.equal(fields.energyCharges.value, 2744);
    assert.equal(fields.otherCharges.value, 110);
    assert.equal(fields.previousReading.value, 1286);
    assert.equal(fields.currentReading.value, 1754);
    assert.equal(fields.billingPeriod.value, "01/12/2026 to 31/12/2026");
  });

  it("handles commas, rupee symbol, duty lines and Net Payable wording", () => {
    const { fields } = parseBillText(`
      Total Units Billed 1,240
      Energy Charges 9,850.50
      Fixed Charge 250
      Electricity Duty 412.00
      Regulatory Surcharge 88.00
      Net Amount Payable ₹ 10,600.50`);
    assert.equal(fields.units.value, 1240);
    assert.equal(fields.energyCharges.value, 9850.5);
    assert.equal(fields.fixedCharges.value, 250);
    assert.equal(fields.otherCharges.value, 500); // 412 duty + 88 surcharge
    assert.equal(fields.otherCharges.confidence, "medium");
    assert.equal(fields.amountPayable.value, 10600.5);
  });

  it("derives units from previous/current reading difference", () => {
    const { fields } = parseBillText(`
      Previous Meter Reading 45210
      Present Reading 45678
      Amount Due Rs. 3004`);
    assert.equal(fields.units.value, 468);
    assert.equal(fields.units.confidence, "medium");
    assert.match(fields.units.source, /Derived/);
    assert.equal(fields.amountPayable.value, 3004);
  });

  it("derives other charges so payable reconciles (payable - energy - fixed)", () => {
    const { fields } = parseBillText(`
      Units Consumed 468
      Energy Charges 2744
      Fixed Charges 150
      Amount Payable 3004`);
    assert.equal(fields.otherCharges.value, 110);
    assert.match(fields.otherCharges.source, /Derived/);
  });

  it("survives OCR confusions O/0 and l/1 inside numbers", () => {
    const { fields } = parseBillText(`
      Units Consumed: 468
      Fixed Charges: Rs l5O.OO
      Amount Payable: Rs 3,OO4.OO`);
    assert.equal(fields.fixedCharges.value, 150);
    assert.equal(fields.amountPayable.value, 3004);
    assert.equal(parseOcrNumber("1,28O"), 1280);
    assert.equal(parseOcrNumber("not-a-number"), null);
  });

  it("does not mistake slab-table rows or per-unit rates for units/charges", () => {
    const { fields } = parseBillText(`
      Slab 0-100 units 100 @ Rs 3.00/unit 300.00
      Slab 101-200 units 100 @ Rs 4.50/unit 450.00
      Units Consumed 468
      Energy Charges 2744.00`);
    assert.equal(fields.units.value, 468);
    assert.equal(fields.energyCharges.value, 2744);
  });

  it("missing fields stay missing instead of being invented", () => {
    const { fields } = parseBillText("Thank you for paying on time.\nHelpline 1912");
    assert.deepEqual(Object.keys(fields), []);
    assert.deepEqual(parseBillText("").fields, {});
    assert.deepEqual(parseBillText(null).fields, {});
  });

  it("partial bill: only the fields present are returned", () => {
    const { fields } = parseBillText("Units Consumed: 212\nAmount Payable: 1180");
    assert.equal(fields.units.value, 212);
    assert.equal(fields.amountPayable.value, 1180);
    assert.equal(fields.fixedCharges, undefined);
    assert.equal(fields.energyCharges, undefined);
  });
});


describe("bill OCR parser: anonymised Karnataka MESCOM LT-1 structure", () => {
  // Synthetic text with the same labels/layout as the real bill.
  // No name, address, consumer, RR or bill numbers are included.
  const MESCOM = `
    Electricity Bill
    Tariff LT-1
    Sanc Load 3.00KW
    Reading Date 11-12-2026
    PREV CONS: 187
    Average(FY22-23) 44
    Entitlement Units 54
    Pres Rdg 6991
    Prev Rdg 6851.00
    Consumption(Units) 140
    Recorded MD 2.83KW
    Subsidy Units 54
    Chargeable Units 86
    Bill For Consumed Units
    Fixed Charges(Unit,Rate,Amt)
    3.00 150.00 450.00
    Energy Charges(Unit,Rate,Amt)
    140.00 5.80 812.00
    FPPCA(Unit,Rate,Amt)
    140 0.03 4.20
    P and G Surcharge
    140 0.35 49.00
    Tax(9%) 73.08
    Sub Total-1 1388.28
    Gruha Jyothi Subsidy
    Fixed Charges(Unit,Rate,Amt)
    3.00 150.00 450.00
    Energy Charges(Unit,Rate,Amt)
    54.00 5.80 313.20
    FPPCA(Unit,Rate,Amt)
    54.00 0.03 1.62
    P and G Surcharge
    54.00 0.35 18.90
    Tax(9%) 28.19
    Sub Total-2 811.91
    Bill Amount(1-2) 576.37
    Others -2.48
    Cur.Demand Payable 573.89
    Net Payable(Rs) 574.00
    Due Date 28-12-2026`;

  it("extracts MESCOM labels, two-line charges and subsidy fields", () => {
    const { fields } = parseBillText(MESCOM);
    assert.equal(fields.currentReading.value, 6991);
    assert.equal(fields.previousReading.value, 6851);
    assert.equal(fields.readingDate.value, "11-12-2026");
    assert.equal(fields.units.value, 140);
    assert.equal(fields.entitlementUnits.value, 54);
    assert.equal(fields.subsidyUnits.value, 54);
    assert.equal(fields.chargeableUnits.value, 86);
    assert.equal(fields.fixedCharges.value, 450);
    assert.equal(fields.energyCharges.value, 812);
    assert.equal(fields.amountPayable.value, 574);
    assert.equal(fields.otherCharges.value, -2.48);
  });

  it("parsed values reconcile through the Karnataka preset", () => {
    const { fields } = parseBillText(MESCOM);
    const b = gruhaJyothiBill(fields.units.value, {
      entitlementUnits: fields.entitlementUnits.value,
      otherAdjustment: fields.otherCharges.value,
    });
    assert.equal(b.payableRounded, fields.amountPayable.value);
    assert.equal(b.chargeableUnits, fields.chargeableUnits.value);
  });
});

// ------------------------------------------------ appliance-hours inference
describe("inferApplianceSplit", () => {
  const karnatakaApps = () => buildInferenceAppliances(
    KARNATAKA_INFERENCE_DEFAULTS.selectedIds, KARNATAKA_INFERENCE_DEFAULTS);

  it("Karnataka real bill: 140 units split matches the billed total", () => {
    const r = inferApplianceSplit({ totalUnits: 140, days: 30, appliances: karnatakaApps() });
    assert.equal(r.status, "matched");
    assert.equal(r.matchedTotal, true);
    near(r.explainedUnits, 140, 0.05);
    near(r.rows.reduce((s, x) => s + x.units, 0), 140, 0.05);
    near(r.rows.reduce((s, x) => s + x.sharePct, 0), 100, 0.1);
    assert.equal(r.unexplainedRemainderUnits, 0);
    assert.equal(r.coverage, 1);
  });

  it("geyser uses measured 1385W, not the 2000W label, and stays in prior bounds", () => {
    const r = inferApplianceSplit({ totalUnits: 140, days: 30, appliances: karnatakaApps() });
    const geyser = r.rows.find((x) => x.id === "geyser");
    assert.equal(geyser.watts, 1385);
    assert.equal(geyser.wattsSource, "measured");
    assert.equal(geyser.source, "inferred"); // hours inferred even when watts measured
    assert.ok(geyser.estimatedHoursPerDay >= 0.5 && geyser.estimatedHoursPerDay <= 1.5);
    // ~1 h/day at 1385W for 30 days is ~41.6 units; estimate must be near it
    near(geyser.units, (1385 * geyser.estimatedHoursPerDay * 30) / 1000, 0.1);
    assert.ok(geyser.units > 30 && geyser.units < 50);
  });

  it("every row respects prior bounds and its range contains the estimate", () => {
    const priors = Object.fromEntries(APPLIANCE_PRIORS.map((p) => [p.id, p]));
    for (const total of [90, 140, 220]) {
      const r = inferApplianceSplit({ totalUnits: total, days: 30, appliances: karnatakaApps() });
      for (const row of r.rows) {
        const p = priors[row.id];
        assert.ok(row.estimatedHoursPerDay >= p.minHours - 1e-9, `${row.id} below min at ${total}`);
        assert.ok(row.estimatedHoursPerDay <= p.maxHours + 1e-9, `${row.id} above max at ${total}`);
        assert.ok(row.hoursRange.low <= row.estimatedHoursPerDay);
        assert.ok(row.hoursRange.high >= row.estimatedHoursPerDay);
        assert.ok(row.hoursRange.low >= p.minHours && row.hoursRange.high <= p.maxHours);
        assert.ok(row.unitsRange.low <= row.units && row.units <= row.unitsRange.high);
        assert.equal(row.source, "inferred");
        assert.notEqual(row.confidence, "high"); // inferred hours are never "high"
      }
    }
  });

  it("higher billed total moves estimated hours up, not down", () => {
    const low = inferApplianceSplit({ totalUnits: 100, days: 30, appliances: karnatakaApps() });
    const high = inferApplianceSplit({ totalUnits: 200, days: 30, appliances: karnatakaApps() });
    const hours = (r, id) => r.rows.find((x) => x.id === id).estimatedHoursPerDay;
    assert.ok(hours(high, "geyser") > hours(low, "geyser"));
    assert.ok(hours(high, "fans-lights") > hours(low, "fans-lights"));
    near(high.explainedUnits, 200, 0.05);
  });

  it("unexplainable bill reports a remainder instead of forcing a fit", () => {
    const r = inferApplianceSplit({ totalUnits: 900, days: 30, appliances: karnatakaApps() });
    assert.equal(r.status, "under-explained");
    assert.equal(r.matchedTotal, false);
    near(r.explainedUnits, r.maxExplainableUnits, 0.05);
    near(r.explainedUnits + r.unexplainedRemainderUnits, 900, 0.05);
    assert.ok(r.coverage < 0.5);
    for (const row of r.rows) assert.equal(row.atBound, "max");
  });

  it("bill below minimum plausible use reports over-explained, hours at minimums", () => {
    const r = inferApplianceSplit({ totalUnits: 40, days: 30, appliances: karnatakaApps() });
    assert.equal(r.status, "over-explained");
    near(r.explainedUnits, r.minExplainableUnits, 0.05);
    near(r.explainedUnits - r.overExplainedUnits, 40, 0.05);
    assert.equal(r.unexplainedRemainderUnits, 0);
    for (const row of r.rows) assert.equal(row.atBound, "min");
  });

  it("single appliance: hours solved exactly from the total", () => {
    // 1000W, 30 days: 60 units = 2 h/day exactly.
    const r = inferApplianceSplit({
      totalUnits: 60, days: 30,
      appliances: [{ name: "Heater", watts: 1000, priorHours: 3, minHours: 0, maxHours: 8 }],
    });
    assert.equal(r.status, "matched");
    near(r.rows[0].estimatedHoursPerDay, 2, 0.01);
    near(r.rows[0].sharePct, 100, 0.01);
  });

  it("daysUsed scales units (washing machine on 15 days, not 30)", () => {
    const r = inferApplianceSplit({ totalUnits: 140, days: 30, appliances: karnatakaApps() });
    const washing = r.rows.find((x) => x.id === "washing");
    assert.equal(washing.daysUsed, 15);
    near(washing.units, (500 * washing.estimatedHoursPerDay * 15) / 1000, 0.1);
  });

  it("measured watts raise confidence versus typical watts", () => {
    const base = { name: "Geyser", watts: 1385, priorHours: 1, minHours: 0.5, maxHours: 1.5 };
    const fridge = { name: "Fridge", watts: 150, priorHours: 10, minHours: 6, maxHours: 14 };
    const typical = inferApplianceSplit({ totalUnits: 100, days: 30, appliances: [base, fridge] });
    const measured = inferApplianceSplit({
      totalUnits: 100, days: 30,
      appliances: [{ ...base, wattsSource: "measured" }, fridge],
    });
    assert.ok(
      measured.rows.find((x) => x.name === "Geyser").confidenceScore >
      typical.rows.find((x) => x.name === "Geyser").confidenceScore);
  });

  it("empty selection and zero units fail honestly, remainder = whole bill", () => {
    const none = inferApplianceSplit({ totalUnits: 140, days: 30, appliances: [] });
    assert.equal(none.status, "no-appliances");
    assert.equal(none.unexplainedRemainderUnits, 140);
    assert.deepEqual(none.rows, []);
    const zero = inferApplianceSplit({ totalUnits: 0, days: 30, appliances: karnatakaApps() });
    assert.equal(zero.status, "no-units");
    assert.deepEqual(zero.rows, []);
  });

  it("agent explains the inferred split with ranges, not fake exactness", () => {
    const inference = inferApplianceSplit({ totalUnits: 140, days: 30, appliances: karnatakaApps() });
    const culprits = {
      rows: inference.rows.map((r) => ({
        name: r.name, kwh: r.units, sharePct: r.sharePct, source: "inferred",
        confidence: r.confidence, hoursPerDay: r.estimatedHoursPerDay, hoursRange: r.hoursRange,
      })),
      coverage: inference.coverage, inferredSplit: true,
    };
    const text = explain({ culprits, forecastResult: null, actions: [], drift: null, inference }).join("\n");
    assert.match(text, /inferred backwards from the billed total/);
    assert.match(text, /plausible range/);
    assert.match(text, /bill itself only states 140 units/);
  });
});

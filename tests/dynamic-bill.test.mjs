// Regression: bill change must move forecast, graph inputs and suggestions.
// (Bug: forecast burn came from the static appliance list, so uploading a
// bill changed nothing in section 03.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveForecastFromBill, forecast, rankedActionsFromCulprits } from "../js/forecast.js";
import { inferApplianceSplit, buildInferenceAppliances, KARNATAKA_INFERENCE_DEFAULTS } from "../js/inference.js";

function pipeline(billUnits) {
  const d = deriveForecastFromBill({ billUnits, entitlementUnits: 54, daysElapsed: 10, daysRemaining: 20 });
  const fc = forecast({
    unitsSoFar: d.unitsSoFar, daysElapsed: d.daysElapsed, daysRemaining: d.daysRemaining,
    burnPerDay: d.unitsSoFar / d.daysElapsed, slabs: [{ upTo: null, rate: 8 }],
    targetUnits: d.targetUnits, tariffPreset: "karnataka-lt1-gruha-jyothi",
    gruhaJyothi: { sanctionedKw: 3, entitlementUnits: 54, dangerThresholdUnits: 200, otherAdjustment: 0 },
  });
  const inference = inferApplianceSplit({
    totalUnits: billUnits, days: 30,
    appliances: buildInferenceAppliances(KARNATAKA_INFERENCE_DEFAULTS.selectedIds, KARNATAKA_INFERENCE_DEFAULTS),
  });
  const rows = inference.rows.map((r) => ({ name: r.name, kwh: r.units, sharePct: r.sharePct }));
  if (inference.unexplainedRemainderUnits > 0.5) {
    rows.push({ name: "Unexplained remainder", kwh: inference.unexplainedRemainderUnits, sharePct: 0 });
  }
  const actions = rankedActionsFromCulprits(rows, {
    daysRemaining: 20, cycleDays: 30, ratePerUnit: fc.topRate, billUnits,
  });
  // Graph endpoint/today-point inputs
  const graph = { today: d.unitsSoFar, projected: fc.projectedUnits };
  return { d, fc, actions, graph, top: rows.sort((a, b) => b.kwh - a.kwh)[0] };
}

test("140 -> 300 bill units changes forecast, graph, budget, suggestions", () => {
  const a = pipeline(140), b = pipeline(300);
  assert.equal(a.d.unitsSoFar, 46.67);
  assert.equal(b.d.unitsSoFar, 100);
  assert.ok(Math.abs(a.fc.projectedUnits - 140) < 1, `140 projected ${a.fc.projectedUnits}`);
  assert.ok(Math.abs(b.fc.projectedUnits - 300) < 1, `300 projected ${b.fc.projectedUnits}`);
  assert.notEqual(a.fc.projectedBill.total, b.fc.projectedBill.total);
  assert.notEqual(a.fc.dailyBudget, b.fc.dailyBudget);
  assert.notEqual(a.graph.today, b.graph.today);
  assert.notEqual(a.graph.projected, b.graph.projected);
  assert.notEqual(a.actions[0].action, b.actions[0].action);
  assert.ok(b.actions[0].rupeesSaved > a.actions[0].rupeesSaved);
  // crossing behaviour changes too: 300 crosses the 200 danger target
  assert.equal(b.fc.dangerCrossing.status, "crosses-this-cycle");
  assert.equal(a.fc.dangerCrossing.status, "safe-this-cycle");
});

test("app wiring: OCR apply and bill edits sync forecast from bill", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  for (const src of [app, html]) {
    assert.match(src, /syncForecastFromBill\("your uploaded bill"\)/);
    assert.match(src, /syncForecastFromBill\("your edited bill"\)/);
    assert.match(src, /rankedActionsFromCulprits\(culprits\.rows/);
    assert.match(src, /state\.forecast\.unitsSoFar \/ state\.forecast\.daysElapsed/);
  }
  assert.match(html, /id="forecastSource"/);
  assert.match(html, /Forecast updated from your bill/);
});

test("guided presentation flow is primary, dashboard collapsed", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  for (const marker of ["Upload bill photo", "Use my example bill (140 units",
    'data-gstep="0"', 'data-gstep="1"', 'data-gstep="2"', 'data-gstep="3"',
    "Prove it live", "Advanced details", 'id="advancedDetails" hidden']) {
    assert.ok(html.includes(marker), `index missing ${marker}`);
  }
  for (const src of [app, html]) {
    assert.match(src, /function guidedCards\(\)/);
    assert.match(src, /function showReport\(\)/);
    assert.match(src, /guidedMeterConclusion\(est\)/);
    assert.match(src, /Your bill, in plain words/);
    assert.match(src, /Who likely used it/);
    assert.match(src, /Next month, if nothing changes/);
  }
  assert.ok(!/postmortem/i.test(html));
});

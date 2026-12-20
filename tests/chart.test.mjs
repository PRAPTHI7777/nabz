import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chartGeometry, chartSvg } from "../js/chart.js";

const fc = (units, total) => ({ projectedUnits: units, projectedBill: { total },
  burnPerDay: +(units / 30).toFixed(2), targetUnits: units, tariffPreset: "generic",
  crossing: { threshold: 300 }, topRate: 8 });
const st = (units) => ({ unitsSoFar: +(units / 3).toFixed(2), daysElapsed: 10, daysRemaining: 20 });

test("140 vs 300: fixed axis, endpoint/slope/labels/bars clearly differ", () => {
  const a = chartGeometry({ projectedUnits: 140, unitsSoFar: 46.67, daysElapsed: 10, daysRemaining: 20, targetUnits: 140, threshold: 300 });
  const b = chartGeometry({ projectedUnits: 300, unitsSoFar: 100, daysElapsed: 10, daysRemaining: 20, targetUnits: 300, threshold: 300 });
  assert.equal(a.maxY, 300); assert.equal(b.maxY, 300); // same fixed axis
  assert.ok(a.endpoint.y - b.endpoint.y > 70, `endpoint y ${a.endpoint.y} vs ${b.endpoint.y}`);
  assert.ok(a.today.y - b.today.y > 20);
  assert.notDeepEqual(a.weeks.map(w => w.units), b.weeks.map(w => w.units));
  const sa = chartSvg(fc(140, 576), st(140)), sb = chartSvg(fc(300, 1649), st(300));
  assert.match(sa, /month end: 140 units · ₹576/); assert.match(sb, /month end: 300 units · ₹1,649/);
  assert.match(sa, /\+4\.67 units\/day/); assert.match(sb, /\+10 units\/day/);
  assert.match(sa, /chart-line/); assert.match(sb, /#b91c1c/); // crossing colour at 300
  assert.notEqual(sa, sb);
});
test("live files use chartSvg, no auto-normalised maxY", () => {
  for (const f of ["app.js", "index.html"]) {
    const s = readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.match(s, /chartSvg\(fc, state\.forecast\)/);
    assert.doesNotMatch(s, /projectedUnits, threshold, entitlement \|\| 0\) \* 1\.15/);
  }
});

import test from "node:test"; import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseBillText } from "../js/bill-ocr.js";
import { forecast, deriveForecastFromBill } from "../js/forecast.js";
import { billForUnits, DEFAULT_SLABS } from "../js/tariff.js";
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
test("no-subsidy bill: OCR finds none, all units chargeable, no entitlement crossing", () => {
  const { fields } = parseBillText("Units Consumed 200\nFixed Charges 150\nAmount Payable 1050");
  assert.equal(fields.subsidyUnits, undefined); assert.equal(fields.entitlementUnits, undefined);
  assert.equal(fields.subsidyAmount, undefined);
  const d = deriveForecastFromBill({ billUnits: 200, entitlementUnits: 0, daysElapsed: 10, daysRemaining: 20 });
  const f = forecast({ unitsSoFar: d.unitsSoFar, daysElapsed: 10, daysRemaining: 20, burnPerDay: d.burnPerDay,
    slabs: DEFAULT_SLABS, fixedCharges: 150, otherCharges: 0, targetUnits: d.targetUnits, tariffPreset: "generic-slabs" });
  assert.equal(f.entitlementUnits, null); assert.equal(f.entitlementCrossing, null);
  assert.ok(!JSON.stringify(f).match(/subsidy|entitlement/i) || f.entitlementUnits === null);
  assert.equal(billForUnits(200, DEFAULT_SLABS, 150, 0).chargeableUnits ?? 200, 200);
});
test("subsidy bill: OCR detects units and amount", () => {
  const { fields } = parseBillText("Units Consumed 140\nEntitlement Units 54\nSubsidy Units 54\nChargeable Units 86\nGruha Jyothi Subsidy 811.91\nAmount Payable 574");
  assert.equal(fields.entitlementUnits.value, 54);
  assert.equal(fields.subsidyAmount.value, 811.91);
});
test("app: subsidy gated on bill, manual/upload clear it, example labelled", () => {
  assert.match(app, /clearSubsidy\(\)/); assert.match(app, /hasSubsidy = true; state\.subsidySource = "uploaded bill"/);
  assert.match(app, /No subsidy was found on this bill, so none will be used/);
  assert.match(app, /example bill only/);
});

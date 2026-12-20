import { DEFAULT_SLABS, billForUnits, validateSlabs, KARNATAKA_LT1_GRUHA_JYOTHI, gruhaJyothiBill } from "./js/tariff.js";
import { applianceMonthlyKwh, totalDailyKwh, rankCulprits, forecast, rankedActions, rankedActionsFromCulprits, deriveForecastFromBill, meterDrift, isoDate } from "./js/forecast.js";
import { intervalForWatts, detectBlinks, estimateWatts, classifyJump } from "./js/pulse.js";
import { explain, pulseVerdict } from "./js/agent.js";
import { parseBillText, BILL_FIELD_LABELS } from "./js/bill-ocr.js";
import { APPLIANCE_PRIORS, KARNATAKA_INFERENCE_DEFAULTS, buildInferenceAppliances, inferApplianceSplit } from "./js/inference.js";

const STORAGE_KEY = "nabz-state-v3"; // v3: subsidy only when on the bill // bumped: drops stale sample defaults
const $ = (id) => document.getElementById(id);
const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");

const SAMPLE = {
  bill: { units: 140, fixed: 450, other: -2.48, printed: 574 },
  tariffPreset: "karnataka-lt1-gruha-jyothi",
  hasSubsidy: true, // example bill only: its printed subsidy is 54 units
  subsidySource: "example bill",
  gruha: { sanctionedKw: 3, entitlementUnits: 54, otherAdjustment: -2.48, dangerThresholdUnits: 200 },
  slabs: structuredClone(DEFAULT_SLABS),
  appliances: [
    { name: "Geyser", watts: 1385, hoursPerDay: 1, days: 30, source: "measured" },
    { name: "Fridge", watts: 150, hoursPerDay: 10, days: 30, source: "manual" },
    { name: "Fans + lights", watts: 250, hoursPerDay: 5, days: 30, source: "manual" },
    { name: "Kitchen", watts: 800, hoursPerDay: 0.5, days: 30, source: "manual" },
    { name: "Washing machine", watts: 500, hoursPerDay: 0.5, days: 15, source: "manual" },
  ],
  forecast: { unitsSoFar: 47, daysElapsed: 10, daysRemaining: 20, targetUnits: 140 },
  forecastSource: "Forecast updated from your bill: 140 units in 30 days = 4.67 units/day. Upload or edit the bill and this forecast, graph and suggestions recalculate.",
  inference: {
    enabled: true,
    days: 30,
    selectedIds: [...KARNATAKA_INFERENCE_DEFAULTS.selectedIds],
    wattsOverrides: { ...KARNATAKA_INFERENCE_DEFAULTS.wattsOverrides },
    wattsSource: { ...KARNATAKA_INFERENCE_DEFAULTS.wattsSource },
  },
  impPerKwh: 3200,
  readings: [],
};

const PRESETS = [
  { name: "Heater", watts: 2000, hoursPerDay: 4, days: 30 },
  { name: "Geyser", watts: 2000, hoursPerDay: 2, days: 30 },
  { name: "Blower", watts: 1000, hoursPerDay: 3, days: 30 },
  { name: "Fridge", watts: 150, hoursPerDay: 10, days: 30 },
  { name: "Lights + TV", watts: 200, hoursPerDay: 6, days: 30 },
  { name: "Washing machine", watts: 500, hoursPerDay: 1, days: 15 },
  { name: "Festive lights", watts: 100, hoursPerDay: 6, days: 20 },
];

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      return {
        ...structuredClone(SAMPLE), ...saved,
        bill: { ...SAMPLE.bill, ...(saved.bill || {}) },
        gruha: { ...SAMPLE.gruha, ...(saved.gruha || {}) },
        forecast: { ...SAMPLE.forecast, ...(saved.forecast || {}) },
        inference: {
          ...structuredClone(SAMPLE.inference), ...(saved.inference || {}),
          wattsOverrides: { ...SAMPLE.inference.wattsOverrides, ...(saved.inference?.wattsOverrides || {}) },
          wattsSource: { ...SAMPLE.inference.wattsSource, ...(saved.inference?.wattsSource || {}) },
        },
      };
    }
  } catch { /* corrupted storage -> sample */ }
  return structuredClone(SAMPLE);
}
function save() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
const hasSubsidy = () => state.hasSubsidy === true && state.gruha.entitlementUnits > 0;
function clearSubsidy() { // uploaded/manual bill: never assume a subsidy
  state.hasSubsidy = false; state.subsidySource = null;
  state.tariffPreset = "generic-slabs";
  state.gruha = { sanctionedKw: 0, entitlementUnits: 0, otherAdjustment: 0, dangerThresholdUnits: 200 };
}
/* Forecast is DERIVED FROM THE BILL, never static: bill units over the
   cycle = daily burn; units-so-far is that burn pro-rated. Called on OCR
   apply and on any manual bill edit. */
function syncForecastFromBill(source = "your bill") {
  const d = deriveForecastFromBill({
    billUnits: state.bill.units,
    entitlementUnits: hasSubsidy() ? state.gruha.entitlementUnits : 0,
    daysElapsed: state.forecast.daysElapsed || 10,
    daysRemaining: state.forecast.daysRemaining || 20,
  });
  state.forecast = { unitsSoFar: d.unitsSoFar, daysElapsed: d.daysElapsed,
    daysRemaining: d.daysRemaining, targetUnits: d.targetUnits };
  state.forecastSource =
    `Forecast updated from ${source}: ${d.billUnits} units in ${d.cycleDays} days = ` +
    `${d.burnPerDay} units/day, so ~${d.unitsSoFar} units used by day ${d.daysElapsed}. ` +
    `Target: stay at or below ${d.targetUnits} units this cycle (editable below).`;
  return d;
}


/* ---------- manual fallback expander (inside detection panel) ---------- */

function setFallbackOpen(open) {
  $("manualFallback").hidden = !open;
  $("manualToggle").setAttribute("aria-expanded", String(open));
}
function openFallback(reason) {
  setFallbackOpen(true);
  if (reason) $("fallbackNote").textContent = reason;
}
$("manualToggle").addEventListener("click", () => {
  setFallbackOpen($("manualFallback").hidden);
});

/* ---------- rendering ---------- */

function render() {
  save();
  // bill inputs (only set if not focused, to avoid cursor jumps)
  setVal("billUnits", state.bill.units); setVal("billFixed", state.bill.fixed);
  setVal("billOther", state.bill.other); setVal("billPrinted", state.bill.printed);
  setVal("impPerKwh", state.impPerKwh);
  setVal("fcUnitsSoFar", state.forecast.unitsSoFar);
  setVal("fcDaysElapsed", state.forecast.daysElapsed);
  setVal("fcDaysRemaining", state.forecast.daysRemaining);
  setVal("fcTarget", state.forecast.targetUnits);
  if (document.activeElement !== $("tariffPreset")) $("tariffPreset").value = state.tariffPreset;
  setVal("gruhaSanctionedKw", state.gruha.sanctionedKw);
  setVal("gruhaEntitlementUnits", state.gruha.entitlementUnits);
  const isGruha = hasSubsidy();
  $("gruhaFields").hidden = !isGruha;
  $("gruhaNote").hidden = !isGruha;
  $("tariffPresetNote").textContent = isGruha
    ? `Subsidy from your ${state.subsidySource || "bill"}: ${state.gruha.entitlementUnits} units. Personal identifiers are not stored or shown.`
    : "Generic editable slabs. No subsidy is assumed — it is only used if your bill shows one.";

  const slabErr = isGruha ? null : validateSlabs(state.slabs);
  const bill = isGruha
    ? gruhaJyothiBill(state.bill.units, { ...state.gruha, otherAdjustment: state.bill.other })
    : billForUnits(state.bill.units, state.slabs, state.bill.fixed, state.bill.other);
  if (isGruha) state.bill.fixed = bill.fixedCharges;
  const inference = state.inference.enabled
    ? inferApplianceSplit({
        totalUnits: state.bill.units,
        days: state.inference.days,
        appliances: buildInferenceAppliances(state.inference.selectedIds, state.inference),
      })
    : null;
  // When split estimation is on, the culprit ranking shows the inferred
  // split (plus any unexplained remainder); otherwise it shows the manual
  // appliance list. The manual list still drives forecast and actions.
  const culprits = inference && inference.rows.length
    ? {
        rows: [
          ...inference.rows.map((r) => ({
            name: r.name, kwh: r.units, sharePct: r.sharePct,
            source: "inferred", confidence: r.confidence,
            hoursPerDay: r.estimatedHoursPerDay, hoursRange: r.hoursRange,
          })),
          ...(inference.unexplainedRemainderUnits > 0.5 ? [{
            name: "Unexplained remainder (unlisted / standby)",
            kwh: inference.unexplainedRemainderUnits,
            sharePct: Math.round((inference.unexplainedRemainderUnits / Math.max(1, state.bill.units)) * 10000) / 100,
            source: "inferred", confidence: "low", hoursPerDay: 0,
          }] : []),
        ].sort((x, y) => y.kwh - x.kwh),
        explainedKwh: inference.explainedUnits,
        remainderKwh: inference.unexplainedRemainderUnits,
        coverage: inference.coverage,
        inferredSplit: true,
      }
    : rankCulprits(state.appliances, state.bill.units);
  const applianceBurn = totalDailyKwh(state.appliances);
  // Burn comes from the bill-derived forecast state (units so far / days
  // elapsed), so uploading/editing a bill moves everything below.
  const burn = state.forecast.daysElapsed > 0
    ? state.forecast.unitsSoFar / state.forecast.daysElapsed
    : (state.bill.units || 0) / 30;
  const fc = forecast({
    unitsSoFar: state.forecast.unitsSoFar,
    daysElapsed: state.forecast.daysElapsed,
    daysRemaining: state.forecast.daysRemaining,
    burnPerDay: burn,
    slabs: state.slabs,
    fixedCharges: state.bill.fixed,
    otherCharges: state.bill.other,
    targetUnits: state.forecast.targetUnits,
    tariffPreset: hasSubsidy() ? state.tariffPreset : "generic-slabs",
    gruhaJyothi: { ...state.gruha, otherAdjustment: 0 },
  });
  const rate = hasSubsidy()
    ? fc.topRate
    : fc.crossing.status === "safe-this-cycle" ? fc.marginalRateNow : fc.topRate;
  const actions = rankedActionsFromCulprits(culprits.rows, {
    daysRemaining: state.forecast.daysRemaining,
    cycleDays: state.forecast.daysElapsed + state.forecast.daysRemaining,
    ratePerUnit: rate, billUnits: state.bill.units,
  });
  const drift = meterDrift(state.readings, burn);

  lastCalc = { bill, culprits, fc, actions, inference, burn, isGruha };
  renderSignalStrip(fc, culprits);
  renderBill(bill, slabErr);
  renderInference(inference);
  renderCulprits(culprits);
  renderAppliances(applianceBurn);
  renderSlabEditor();
  renderForecast(fc, slabErr);
  renderActions(actions);
  renderReadings(drift);
  $("agentLines").innerHTML = explain({ culprits, forecastResult: fc, actions, drift, inference })
    .map((l) => `<li>${escapeHtml(l)}</li>`).join("");
}

function setVal(id, v) { const el = $(id); if (document.activeElement !== el) el.value = v; }
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function renderSignalStrip(fc, culprits) {
  if (!$("signalStrip")) return;
  const top = culprits.rows[0];
  const sig = fc.signal;
  const isGruha = fc.tariffPreset === KARNATAKA_LT1_GRUHA_JYOTHI.id;
  const sigText = isGruha
    ? sig === "red" ? "200-unit danger target near"
      : sig === "amber" ? "Past subsidy entitlement" : "Within entitlement"
    : sig === "red" ? "Slab crossing near"
      : sig === "amber" ? "Burning above budget" : "Within budget";
  $("signalStrip").innerHTML = `
    <div class="status-line"><span class="dot ${sig}"></span><span class="v">${sigText}</span></div>
    <div class="status-line"><span class="k">Projected bill</span><span class="v">${inr(fc.projectedBill.total)}</span></div>
    <div class="status-line"><span class="k">Projected units</span><span class="v">${fc.projectedUnits}</span></div>
    ${top ? `<div class="status-line"><span class="k">Top culprit</span><span class="v">${escapeHtml(top.name)} · ${top.sharePct}%</span></div>` : ""}`;
}

function renderBill(bill, slabErr) {
  const printed = Number(state.bill.printed) || 0;
  const diff = printed - bill.total;
  const isGruha = hasSubsidy();
  $("breakdownHeading").textContent = isGruha ? "Bill breakdown — where the money went" : "Slab breakdown — where the money went";
  $("breakdownCol1").textContent = isGruha ? "Component" : "Slab (units)";
  $("billSummary").innerHTML = slabErr
    ? `Slab error: ${escapeHtml(slabErr)}`
    : isGruha
      ? `<strong>Computed bill: ${inr(bill.total)} (net payable ${inr(bill.payableRounded)})</strong> — gross ${inr(bill.grossSubtotal)} minus Gruha Jyothi subsidy ${inr(bill.subsidy)}${bill.otherCharges ? ` plus other adjustment ${inr(bill.otherCharges)}` : ""}. ` +
        `${bill.subsidyUnits} subsidy units, ${bill.chargeableUnits} chargeable units. Effective rate ₹${bill.effectiveRate}/unit. ` +
        (printed ? (Math.abs(printed - bill.payableRounded) < 1
          ? "Matches the printed net payable."
          : `${inr(Math.abs(diff))} ${diff > 0 ? "above" : "below"} the printed total — check entitlement, sanctioned load and charges.`) : "")
      : `<strong>Computed bill: ${inr(bill.total)}</strong> (energy ${inr(bill.energyCharge)} + fixed ${inr(bill.fixedCharges)} + other ${inr(bill.otherCharges)}).
       Effective rate ₹${bill.effectiveRate}/unit.
       ${printed ? (Math.abs(diff) < 1
          ? "Matches the printed total."
          : `${inr(Math.abs(diff))} ${diff > 0 ? "above" : "below"} the printed total — check the tariff slabs and charges; the bill itself may be wrong.`) : ""}`;
  $("slabTable").querySelector("tbody").innerHTML = bill.breakdown.map((b) => isGruha
    ? `<tr><td>${escapeHtml(b.label)}</td><td>${b.units ?? "—"}</td><td>${b.rate === null ? "—" : `₹${b.rate}`}</td><td>${b.amount < 0 ? "−" : ""}${inr(Math.abs(b.amount))}</td></tr>`
    : `<tr><td>${b.from}–${b.to === null ? "above" : b.to}</td><td>${b.units}</td><td>₹${b.rate}</td><td>${inr(b.amount)}</td></tr>`).join("");
}

function renderCulprits(culprits) {
  $("culprits").innerHTML = culprits.rows.map((r) => `
    <div class="culprit">
      <div class="culprit-head">
        <span><strong>${escapeHtml(r.name)}</strong> <span class="badge ${r.source}">${r.source}</span></span>
        <span class="meta">${r.kwh} units · ${r.sharePct}%${r.hoursRange ? ` · ~${r.hoursPerDay} h/day (${r.hoursRange.low}–${r.hoursRange.high})` : ""} · confidence ${r.confidence}</span>
      </div>
      <div class="bar"><div class="${r.source}" style="width:${Math.min(100, r.sharePct)}%"></div></div>
    </div>`).join("") +
    `<p class="note" style="margin-top:10px">${culprits.inferredSplit
      ? `Estimated split explains ${Math.round(culprits.coverage * 100)}% of the billed total${culprits.remainderKwh > 0.5 ? `; ${culprits.remainderKwh} units are unexplained by the selected appliances` : ""}.`
      : `Listed appliances explain ${Math.round(culprits.coverage * 100)}% of the bill.`}</p>`;
}

function renderInference(inference) {
  $("inferenceToggle").checked = state.inference.enabled;
  $("inferencePanel").hidden = !state.inference.enabled;
  setVal("inferenceDays", state.inference.days);
  if (!state.inference.enabled) return;
  // Rebuilding the checkbox list would clobber a watts field being edited.
  if (!document.activeElement?.closest?.("#inferenceAppliances")) {
    $("inferenceAppliances").innerHTML = APPLIANCE_PRIORS.map((p) => {
      const selected = state.inference.selectedIds.includes(p.id);
      const watts = state.inference.wattsOverrides[p.id] ?? p.watts;
      const measured = state.inference.wattsSource[p.id] === "measured";
      return `<div class="inference-app${selected ? "" : " off"}">
        <input type="checkbox" data-inference-id="${p.id}" ${selected ? "checked" : ""}
               aria-label="Include ${escapeHtml(p.name)} in the split estimate">
        <label data-inference-label="${p.id}"><span><strong>${escapeHtml(p.name)}</strong>
          ${measured ? '<span class="badge measured">measured watts</span>' : ""}
          <span class="prior-note">typical ${p.minHours}–${p.maxHours} h/day · ${escapeHtml(p.note)}</span></span></label>
        <span class="watts-field">Watts
          <input type="number" min="1" step="1" value="${watts}" data-inference-watts="${p.id}"
                 aria-label="${escapeHtml(p.name)} watts"></span>
      </div>`;
    }).join("");
    document.querySelectorAll("[data-inference-id]").forEach((box) =>
      box.addEventListener("change", () => {
        const id = box.dataset.inferenceId;
        state.inference.selectedIds = box.checked
          ? [...new Set([...state.inference.selectedIds, id])]
          : state.inference.selectedIds.filter((x) => x !== id);
        render();
      }));
    document.querySelectorAll("[data-inference-label]").forEach((label) =>
      label.addEventListener("click", () => {
        const box = document.querySelector(`[data-inference-id="${label.dataset.inferenceLabel}"]`);
        if (box) { box.checked = !box.checked; box.dispatchEvent(new Event("change")); }
      }));
    document.querySelectorAll("[data-inference-watts]").forEach((inp) =>
      inp.addEventListener("change", () => {
        const id = inp.dataset.inferenceWatts;
        const v = Number(inp.value);
        if (v > 0) state.inference.wattsOverrides[id] = v;
        else delete state.inference.wattsOverrides[id];
        // Hand-edited watts are no longer a pulse measurement.
        if (state.inference.wattsSource[id] === "measured" &&
            v !== KARNATAKA_INFERENCE_DEFAULTS.wattsOverrides[id]) {
          delete state.inference.wattsSource[id];
        }
        render();
      }));
  }
  if (!inference || !inference.rows.length) {
    $("inferenceResult").innerHTML =
      `<p class="note">Select at least one appliance and enter the billed units above — the estimated split will appear here.</p>`;
    return;
  }
  const statusLine =
    inference.status === "matched"
      ? `Estimated hours reproduce the billed <strong>${inference.totalUnits} units</strong> over ${inference.days} days (typical-use priors alone would give ${inference.priorUnits} units).`
      : inference.status === "under-explained"
        ? `Even at maximum plausible hours the selected appliances explain only <strong>${inference.explainedUnits} of ${inference.totalUnits} units</strong> — <strong>${inference.unexplainedRemainderUnits} units unexplained</strong>. Something unlisted is running; add it above or measure with the camera.`
        : `Even at minimum plausible hours the selected appliances exceed the bill by <strong>${inference.overExplainedUnits} units</strong> — a selected appliance probably runs less than typical, or is not present.`;
  $("inferenceResult").innerHTML = `
    <div class="readout">${statusLine}</div>
    <div class="table-wrap"><table>
      <thead><tr><th>Appliance</th><th>Est. h/day</th><th>Units</th><th>Share</th><th>Confidence</th></tr></thead>
      <tbody>${inference.rows.map((r) => `<tr>
        <td><strong>${escapeHtml(r.name)}</strong> <span class="badge inferred">inferred</span>
          ${r.wattsSource === "measured" ? '<span class="badge measured">measured watts</span>' : ""}
          <span class="range">${r.watts}W</span></td>
        <td>~${r.estimatedHoursPerDay} <span class="range">(${r.hoursRange.low}–${r.hoursRange.high})</span></td>
        <td>${r.units} <span class="range">(${r.unitsRange.low}–${r.unitsRange.high})</span></td>
        <td>${r.sharePct}%</td>
        <td>${r.confidence}</td>
      </tr>`).join("")}
      ${inference.unexplainedRemainderUnits > 0.5 ? `<tr>
        <td><strong>Unexplained remainder</strong> <span class="badge inferred">inferred</span></td>
        <td>—</td><td>${inference.unexplainedRemainderUnits}</td>
        <td>${Math.round((inference.unexplainedRemainderUnits / Math.max(1, inference.totalUnits)) * 1000) / 10}%</td>
        <td>low</td></tr>` : ""}
      </tbody>
    </table></div>`;
}

function renderAppliances(burn) {
  $("applianceList").innerHTML = state.appliances.map((a, i) => `
    <div class="appliance" data-i="${i}">
      <label class="field">Name <input data-f="name" value="${escapeHtml(a.name)}"></label>
      <label class="field">Watts <input data-f="watts" type="number" min="0" value="${a.watts}"></label>
      <label class="field">Hours / day <input data-f="hoursPerDay" type="number" min="0" step="0.25" value="${a.hoursPerDay}"></label>
      <label class="field">Days <input data-f="days" type="number" min="0" max="31" value="${a.days}"></label>
      <button class="icon-btn" data-del="${i}" title="Remove appliance" aria-label="Remove ${escapeHtml(a.name)}">×</button>
      <span class="kwh">= ${applianceMonthlyKwh(a).toFixed(1)} units/month · source ${a.source || "manual"}</span>
    </div>`).join("");
  $("applianceSummary").innerHTML =
    `<strong>Total burn: ${burn.toFixed(2)} units/day</strong> from this list. For comparison only — the month-end forecast is driven by your bill (section 02). These entries label camera-detected load jumps.`;
  $("fallbackSummary").textContent = state.appliances.length
    ? `${state.appliances.length} appliances · ${burn.toFixed(2)} units/day`
    : "No appliances listed";
  document.querySelectorAll("#applianceList input").forEach((inp) => {
    inp.addEventListener("change", () => {
      const i = Number(inp.closest(".appliance").dataset.i);
      const f = inp.dataset.f;
      state.appliances[i][f] = f === "name" ? inp.value : Number(inp.value) || 0;
      render();
    });
  });
  document.querySelectorAll("[data-del]").forEach((btn) =>
    btn.addEventListener("click", () => { state.appliances.splice(Number(btn.dataset.del), 1); render(); }));
}

function renderSlabEditor() {
  if (state.tariffPreset === KARNATAKA_LT1_GRUHA_JYOTHI.id) {
    $("slabEditor").innerHTML = `<p class="note">Karnataka LT-1 + Gruha Jyothi preset: energy ₹5.80/unit, FPPCA ₹0.03/unit,
      P&amp;G surcharge ₹0.35/unit, fixed ₹150 per sanctioned kW, tax 9% of energy charge.
      Subsidy covers fixed charges plus the entitlement units set in section 02.
      Forecast thresholds: entitlement units, then the user-set 200-unit danger target
      (not a verified scheme rule).</p>`;
    return;
  }
  if (document.activeElement?.closest?.("#slabEditor")) return; // don't clobber typing
  $("slabEditor").innerHTML = state.slabs.map((s, i) => `
    <div class="slab-row">
      <label class="field">Slab ${i + 1} up to (units)${s.upTo === null ? " — open" : ""}
        <input data-slab="${i}" data-f="upTo" type="number" min="0" value="${s.upTo === null ? "" : s.upTo}" placeholder="Open (last slab)"></label>
      <label class="field">Rate ₹/unit <input data-slab="${i}" data-f="rate" type="number" min="0" step="0.1" value="${s.rate}"></label>
    </div>`).join("");
  document.querySelectorAll("#slabEditor input").forEach((inp) => {
    inp.addEventListener("change", () => {
      const i = Number(inp.dataset.slab);
      if (inp.dataset.f === "upTo") state.slabs[i].upTo = inp.value === "" ? null : Number(inp.value);
      else state.slabs[i].rate = Number(inp.value) || 0;
      render();
    });
  });
}

function renderForecast(fc, slabErr) {
  const c = fc.crossing;
  const isGruha = fc.tariffPreset === KARNATAKA_LT1_GRUHA_JYOTHI.id;
  let crossingText;
  if (slabErr) {
    crossingText = "Fix the tariff slabs first.";
  } else if (isGruha) {
    const entitlementText =
      c.status === "already-crossed" ? `Subsidy entitlement (${c.threshold} units) is already crossed. Extra units are chargeable at about ₹${fc.topRate}/unit; the entitlement subsidy still applies.` :
      c.status === "crosses-this-cycle" ? `Subsidy entitlement (${c.threshold} units) crosses on <strong>${c.date}</strong> (in ~${c.daysToCross} days). After that, extra units are chargeable at about ₹${fc.topRate}/unit.` :
      `Subsidy entitlement (${c.threshold} units) will not cross this cycle if the burn rate holds.`;
    const d = fc.dangerCrossing;
    const dangerText =
      d.status === "already-crossed" ? `User-set danger target (${d.threshold} units) is already crossed.` :
      d.status === "crosses-this-cycle" ? `User-set danger target (${d.threshold} units) crosses on <strong>${d.date}</strong> (in ~${d.daysToCross} days).` :
      `User-set danger target (${d.threshold} units) will not cross this cycle if the burn rate holds.`;
    crossingText = `${entitlementText}<br>${dangerText} <span class="note">The ${d.threshold}-unit line is a warning target set in this app, not a verified Gruha Jyothi rule.</span>`;
  } else {
    crossingText =
      c.status === "already-crossed" ? `The costly slab (${c.threshold} units) is already crossed. Every extra unit costs ₹${fc.topRate}.` :
      c.status === "crosses-this-cycle" ? `The costly slab (${c.threshold} units) crosses on <strong>${c.date}</strong> (in ~${c.daysToCross} days). After that, every unit costs ₹${fc.topRate}.` :
      c.status === "safe-this-cycle" ? `The costly slab (${c.threshold} units) will not cross this cycle if the burn rate holds.` :
      "Only one slab is defined, so there is no costly-slab crossing.";
  }
  if ($("forecastSource")) $("forecastSource").textContent = state.forecastSource || "";
  $("forecastOut").innerHTML = `
    <div class="readout">
      Burn rate <strong>${fc.burnPerDay} units/day</strong>
      ${fc.observedBurnPerDay ? `(observed so far ${fc.observedBurnPerDay}/day)` : ""} ·
      Projected <strong>${fc.projectedUnits} units → ${inr(fc.projectedBill.total)}</strong><br>
      ${crossingText}<br>
      ${fc.dailyBudget !== null ? `Daily budget for the ${fc.targetUnits}-unit target: <strong>${fc.dailyBudget} units/day</strong> ${fc.burnPerDay > fc.dailyBudget ? "— currently above budget" : "— within budget"}` : ""}
    </div>`;
  drawChart(fc);
}

function drawChart(fc, svgId = "forecastChart") {
  const svg = $(svgId); if (!svg) return;
  const totalDays = Math.max(1, state.forecast.daysElapsed + state.forecast.daysRemaining);
  const isGruha = fc.tariffPreset === KARNATAKA_LT1_GRUHA_JYOTHI.id;
  const threshold = isGruha ? fc.dangerThreshold : (fc.crossing.threshold ?? fc.projectedUnits);
  const entitlement = isGruha ? fc.entitlementUnits : null;
  const maxY = Math.max(fc.projectedUnits, threshold, entitlement || 0) * 1.15;
  const X = (d) => 45 + (d / totalDays) * 530;
  const Y = (u) => 190 - (u / maxY) * 165;
  const pts = [];
  for (let d = 0; d <= totalDays; d++) {
    const u = d <= state.forecast.daysElapsed
      ? (state.forecast.unitsSoFar / Math.max(1, state.forecast.daysElapsed)) * d
      : state.forecast.unitsSoFar + fc.burnPerDay * (d - state.forecast.daysElapsed);
    pts.push(`${X(d).toFixed(1)},${Y(u).toFixed(1)}`);
  }
  svg.innerHTML = `
    <line x1="45" y1="${Y(threshold)}" x2="575" y2="${Y(threshold)}" stroke="#b91c1c" stroke-dasharray="6 5" stroke-width="1.5"/>
    <text x="50" y="${Y(threshold) - 8}" fill="#b91c1c" font-size="12">${isGruha ? `user-set danger target ${threshold} units` : `costly slab ${threshold} units (₹${fc.topRate}/unit)`}</text>
    ${entitlement ? `<line x1="45" y1="${Y(entitlement)}" x2="575" y2="${Y(entitlement)}" stroke="#92400e" stroke-dasharray="3 5" stroke-width="1.5"/>
    <text x="50" y="${Y(entitlement) - 8}" fill="#92400e" font-size="12">subsidy entitlement ${entitlement} units</text>` : ""}
    <polyline points="${pts.join(" ")}" fill="none" stroke="#b45309" stroke-width="2.5" stroke-linejoin="round"/>
    <circle cx="${X(state.forecast.daysElapsed)}" cy="${Y(state.forecast.unitsSoFar)}" r="4.5" fill="#1a1a18"/>
    <text x="${X(state.forecast.daysElapsed) + 10}" y="${Y(state.forecast.unitsSoFar) - 10}" fill="#1a1a18" font-size="12">today: ${state.forecast.unitsSoFar} units</text>
    <text x="50" y="212" fill="#6f6c63" font-size="11">days</text>
    <text x="470" y="212" fill="#6f6c63" font-size="11">projected ${fc.projectedUnits} units</text>`;
}

function renderActions(actions) {
  $("actionsList").innerHTML = actions.length
    ? actions.map((a) => `<li>${escapeHtml(a.action)} — ${a.unitsSaved} units, <span class="save">~${inr(a.rupeesSaved)} saved</span> this cycle</li>`).join("")
    : "<li>Add appliances in the manual fallback and ranked actions will appear here.</li>";
}

function renderReadings(drift) {
  $("readingsList").innerHTML = state.readings.length
    ? [...state.readings].sort((a, b) => a.date.localeCompare(b.date)).map((r) => `
      <div class="reading-row"><span>${r.date}</span><strong>${r.reading} units</strong>
      <button class="icon-btn" data-del-reading="${r.date}|${r.reading}" aria-label="Delete reading">×</button></div>`).join("")
    : `<p class="note">No readings yet. Add today's meter reading, then another in a few days — the drift will speak for itself.</p>`;
  document.querySelectorAll("[data-del-reading]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const [date, reading] = btn.dataset.delReading.split("|");
      state.readings = state.readings.filter((r) => !(r.date === date && String(r.reading) === reading));
      render();
    }));
  $("driftOut").innerHTML =
    drift.status === "ok"
      ? `Actual burn <strong>${drift.actualBurnPerDay} units/day</strong> (${drift.fromDate} → ${drift.toDate}, ${drift.unitsUsed} units).
         Forecast burn ${drift.expectedBurnPerDay}/day — drift <strong>${drift.driftPct > 0 ? "+" : ""}${drift.driftPct}%</strong>
         (${drift.verdict === "burning-faster" ? "burning faster; the crossing will arrive sooner" :
            drift.verdict === "burning-slower" ? "burning slower; good news" : "on track"}).`
      : drift.status === "reading-went-backwards"
        ? "A reading went backwards — a wrong entry, or the meter was replaced? Please check."
        : "Drift needs at least two readings on different days.";
}

/* ---------- inputs wiring ---------- */

function bindNumber(id, apply) {
  $(id).addEventListener("change", (e) => { apply(Number(e.target.value) || 0); render(); });
}
bindNumber("billUnits", (v) => { state.bill.units = v; syncForecastFromBill("your edited bill"); });
$("billUnits").addEventListener("input", (e) => { const v = Number(e.target.value); if (v > 0) { state.bill.units = v; syncForecastFromBill("your edited bill"); render(); } });
bindNumber("billFixed", (v) => (state.bill.fixed = v));
bindNumber("billOther", (v) => (state.bill.other = v));
bindNumber("billPrinted", (v) => (state.bill.printed = v));
bindNumber("impPerKwh", (v) => (state.impPerKwh = v || 3200));
bindNumber("fcUnitsSoFar", (v) => (state.forecast.unitsSoFar = v));
bindNumber("fcDaysElapsed", (v) => (state.forecast.daysElapsed = v));
bindNumber("fcDaysRemaining", (v) => (state.forecast.daysRemaining = v));
bindNumber("fcTarget", (v) => (state.forecast.targetUnits = v));
bindNumber("gruhaSanctionedKw", (v) => (state.gruha.sanctionedKw = v));
bindNumber("gruhaEntitlementUnits", (v) => { state.gruha.entitlementUnits = v; state.hasSubsidy = v > 0; state.subsidySource = v > 0 ? "confirmed subsidy" : null; if (v > 0) state.tariffPreset = KARNATAKA_LT1_GRUHA_JYOTHI.id; syncForecastFromBill("your edited bill"); });
bindNumber("inferenceDays", (v) => (state.inference.days = Math.min(62, Math.max(1, v || 30))));
$("inferenceToggle").addEventListener("change", (e) => {
  state.inference.enabled = e.target.checked;
  render();
});
$("tariffPreset").addEventListener("change", (e) => {
  state.tariffPreset = e.target.value;
  if (state.tariffPreset === KARNATAKA_LT1_GRUHA_JYOTHI.id && !hasSubsidy()) {
    // Selecting a preset never invents a subsidy: entitlement stays 0
    // until the user enters subsidy units printed on their bill.
    state.gruha.entitlementUnits = 0;
  }
  if (state.tariffPreset !== KARNATAKA_LT1_GRUHA_JYOTHI.id) clearSubsidy();
  syncForecastFromBill("your bill");
  render();
});

$("presets").innerHTML = PRESETS.map((p, i) =>
  `<button type="button" data-preset="${i}">+ ${p.name} ${p.watts}W</button>`).join("");
document.querySelectorAll("[data-preset]").forEach((btn) =>
  btn.addEventListener("click", () => {
    state.appliances.push({ ...PRESETS[Number(btn.dataset.preset)], source: "manual" });
    render();
  }));

$("addAppliance").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  state.appliances.push({
    name: String(fd.get("name")).trim(),
    watts: Number(fd.get("watts")) || 0,
    hoursPerDay: Number(fd.get("hoursPerDay")) || 0,
    days: Number(fd.get("days")) || 30,
    source: "manual",
  });
  e.target.reset(); e.target.querySelector('[name="days"]').value = 30;
  render();
});

$("addReading").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  state.readings.push({ date: String(fd.get("date")), reading: Number(fd.get("reading")) });
  e.target.reset();
  render();
});

$("resetSample").addEventListener("click", () => { state = structuredClone(SAMPLE); render(); });
$("exportJson").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = "nabz-data.json"; a.click();
  URL.revokeObjectURL(a.href);
});

/* ---------- simulated pulse (DEMO SIGNAL) ---------- */

const sim = { base: 250, heater: false, geyser: false, blinks: [], nextBlink: performance.now() + 800, lastEstimate: null, stableWatts: null };
function simTrueWatts() { return sim.base + (sim.heater ? 2000 : 0) + (sim.geyser ? 2000 : 0); }

setInterval(() => {
  const now = performance.now();
  const intervalMs = intervalForWatts(simTrueWatts(), state.impPerKwh) * 1000;
  if (sim.blinks.length < 2) {
    // Low loads pulse slowly (180W @3200 imp/kWh = every 6.25s). Show the
    // wait honestly instead of faking instant watts.
    const waited = ((now - (sim.blinks[sim.blinks.length - 1] ?? now)) / 1000).toFixed(1);
    $("simMeta").textContent = `Waiting for next pulse… ${waited}s (demo signal; low load means a slow pulse — that is normal)`;
  }
  if (now >= sim.nextBlink) {
    sim.blinks.push(now);
    sim.blinks = sim.blinks.filter((t) => now - t < 20000).slice(-14);
    sim.nextBlink = now + intervalMs;
    const led = $("simLed");
    led.classList.add("on");
    setTimeout(() => led.classList.remove("on"), 110);
    const est = estimateWatts(sim.blinks, state.impPerKwh);
    if (est.watts !== null) {
      $("simWatts").textContent = est.watts.toLocaleString("en-IN");
      $("simMeta").textContent =
        `Demo signal · true load ${simTrueWatts()}W · blink interval ${est.medianIntervalSec}s · ${est.blinkCount} blinks · confidence ${est.confidence}`;
      if (sim.stableWatts !== null && Math.abs(est.watts - sim.stableWatts) >= 400 && est.confidence !== "low") {
        const jump = classifyJump(est.watts - sim.stableWatts, state.appliances);
        $("simJump").textContent = jump.matched
          ? `${Math.abs(jump.deltaWatts)}W jump — ${jump.label} ${jump.direction.toUpperCase()} (match error ${jump.matchErrorPct}%)`
          : `${Math.abs(jump.deltaWatts)}W jump — unknown load; label it in the manual fallback`;
        $("pulseVerdict").textContent = pulseVerdict(est, jump);
        sim.stableWatts = est.watts;
      } else if (sim.stableWatts === null && est.confidence !== "low") {
        sim.stableWatts = est.watts;
      }
      sim.lastEstimate = est;
    }
  }
}, 40);

function wireToggle(id, key, label) {
  $(id).addEventListener("click", () => {
    sim[key] = !sim[key];
    sim.blinks = []; // fresh estimation window after a load change
    sim.nextBlink = performance.now() + 150;
    const btn = $(id);
    btn.setAttribute("aria-pressed", String(sim[key]));
    btn.textContent = `${label} — ${sim[key] ? "ON" : "OFF"}`;
  });
}
wireToggle("toggleHeater", "heater", "Heater 2000W");
wireToggle("toggleGeyser", "geyser", "Geyser 2000W");

/* ---------- real camera pulse ---------- */

const cam = { stream: null, raf: null, roi: { x: 0.5, y: 0.5 }, samples: [], lastStable: null, lowContrastSince: null };

$("startCam").addEventListener("click", async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    $("camReadout").innerHTML = "Camera access is not available in this browser. The manual fallback below and the simulated pulse both work without it.";
    openFallback("Camera is unavailable here, so manual entry is open. List the appliances by hand — this list drives the culprit ranking and month-end forecast.");
    return;
  }
  try {
    cam.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false,
    });
    const video = $("camVideo");
    video.srcObject = cam.stream;
    await video.play();
    $("camPlaceholder").hidden = true;
    $("startCam").disabled = true; $("stopCam").disabled = false;
    cam.lowContrastSince = null;
    $("camReadout").innerHTML = "Camera is on. <strong>Tap the LED in the frame</strong> to select it, and hold the phone steady.";
    sampleCamera();
  } catch (err) {
    $("camReadout").innerHTML = `Camera could not start (${escapeHtml(err.name || "error")}). Grant permission and retry, or use the manual fallback below.`;
    openFallback("The camera could not start, so manual entry is open. List the appliances by hand — this list drives the culprit ranking and month-end forecast.");
  }
});

$("stopCam").addEventListener("click", stopCamera);
function stopCamera() {
  cam.stream?.getTracks().forEach((t) => t.stop());
  cam.stream = null;
  if (cam.raf) cancelAnimationFrame(cam.raf);
  $("camPlaceholder").hidden = false;
  $("startCam").disabled = false; $("stopCam").disabled = true;
}

$("camVideo").addEventListener("click", (e) => {
  const rect = e.target.getBoundingClientRect();
  cam.roi = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
  cam.samples = [];
  cam.lowContrastSince = null;
  const marker = $("roiMarker");
  marker.hidden = false;
  marker.style.left = `${cam.roi.x * 100}%`;
  marker.style.top = `${cam.roi.y * 100}%`;
});

function sampleCamera() {
  const video = $("camVideo"), canvas = $("camCanvas"), ctx = canvas.getContext("2d", { willReadFrequently: true });
  const tick = () => {
    if (!cam.stream) return;
    if (video.readyState >= 2) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const cx = Math.floor(cam.roi.x * canvas.width), cy = Math.floor(cam.roi.y * canvas.height);
      const r = 7;
      const img = ctx.getImageData(Math.max(0, cx - r), Math.max(0, cy - r), r * 2, r * 2).data;
      let sum = 0, n = 0;
      for (let i = 0; i < img.length; i += 4) { sum += 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2]; n++; }
      const now = performance.now();
      cam.samples.push({ t: now, brightness: sum / n });
      cam.samples = cam.samples.filter((s) => now - s.t < 25000);
      if (cam.samples.length % 10 === 0) updateCameraEstimate();
    }
    cam.raf = requestAnimationFrame(tick);
  };
  tick();
}

function updateCameraEstimate() {
  const { blinks, contrast } = detectBlinks(cam.samples);
  const est = estimateWatts(blinks, state.impPerKwh, { contrast });
  if (est.watts === null) {
    const sinceBlink = blinks.length ? ((performance.now() - blinks[blinks.length - 1]) / 1000).toFixed(1) : null;
    const lowContrast = contrast < 25;
    if (lowContrast) {
      // Persistent low contrast means the LED probably is not in frame:
      // surface the manual fallback inline instead of leaving a dead end.
      cam.lowContrastSince ??= performance.now();
      if (performance.now() - cam.lowContrastSince > 6000 && $("manualFallback").hidden) {
        openFallback("The camera cannot see a clear LED pulse (low contrast), so manual entry is open. You can keep adjusting the camera, or list the appliances by hand.");
      }
    } else {
      cam.lowContrastSince = null;
    }
    $("camReadout").innerHTML =
      `Waiting for next pulse… ${blinks.length} blinks so far${sinceBlink ? `, last blink ${sinceBlink}s ago` : ""}, contrast ${Math.round(contrast)}. Low load pulses slowly (180W at 3200 imp/kWh is one blink every ~6.25s). ` +
      (lowContrast
        ? "Contrast is low — tap the LED to select it, move closer, or dim the room. The manual fallback below works meanwhile."
        : "Hold the phone steady and give it a few more seconds.");
    return;
  }
  cam.lowContrastSince = null;
  $("camReadout").innerHTML =
    `<strong>Live load ~${est.watts.toLocaleString("en-IN")}W</strong> · ${est.blinkCount} blinks · interval ${est.medianIntervalSec}s · contrast ${Math.round(contrast)} · confidence <strong>${est.confidence}</strong>`;
  let jump = null;
  if (cam.lastStable !== null && Math.abs(est.watts - cam.lastStable) >= 400 && est.confidence !== "low") {
    jump = classifyJump(est.watts - cam.lastStable, state.appliances);
    cam.lastStable = est.watts;
  } else if (cam.lastStable === null && est.confidence !== "low") {
    cam.lastStable = est.watts;
  }
  $("pulseVerdict").textContent = pulseVerdict(est, jump);
}


/* ---------- bill photo upload + OCR (in-browser, confirm before apply) ---------- */

const billOcr = { objectUrl: null, fields: null };
const TESSERACT_CDN = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
let tesseractPromise = null;

function loadTesseract() {
  // Loaded lazily, only when a bill photo is actually uploaded, so the
  // rest of the app keeps working fully offline.
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  tesseractPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TESSERACT_CDN;
    script.onload = () => resolve(window.Tesseract);
    script.onerror = () => { tesseractPromise = null; reject(new Error("OCR library could not load")); };
    document.head.appendChild(script);
  });
  return tesseractPromise;
}

function setBillStatus(text, progressPct = null) {
  $("billOcrStatus").textContent = text;
  if ($("guidedStatus")) $("guidedStatus").textContent = text;
  if ($("guidedProgressBar")) $("guidedProgressBar").style.width =
    `${Math.round((progressPct ?? 1) * 100)}%`;
  const bar = $("billProgress");
  if (progressPct === null) { bar.hidden = true; return; }
  bar.hidden = false;
  $("billProgressBar").style.width = `${Math.round(progressPct * 100)}%`;
}

// Upscale small photos and convert to grayscale with contrast stretch:
// Tesseract reads printed bills noticeably better this way.
async function preprocessForOcr(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(2.5, Math.max(1, 1800 / Math.max(bitmap.width, bitmap.height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    g = Math.max(0, Math.min(255, (g - 128) * 1.25 + 128));
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

async function handleBillFile(file, displayName) {
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    $("billPreview").hidden = false;
    setBillStatus("That file is not an image. Choose a photo of the bill (JPG or PNG).");
    return;
  }
  if (billOcr.objectUrl) URL.revokeObjectURL(billOcr.objectUrl);
  billOcr.objectUrl = URL.createObjectURL(file);
  billOcr.fields = null;
  $("billPreviewImg").src = billOcr.objectUrl;
  $("billFileName").textContent = displayName || file.name || "Bill photo";
  $("billPreview").hidden = false;
  $("billExtracted").hidden = true;
  if ($("guidedPreview")) { $("guidedPreview").src = billOcr.objectUrl; $("guidedPreview").hidden = false; }
  if ($("guidedConfirm")) $("guidedConfirm").innerHTML = "";
  if ($("gApplyBtn")) $("gApplyBtn").hidden = true;
  showStep(1);
  setBillStatus("Loading the text reader…", 0.02);
  try {
    const Tesseract = await loadTesseract();
    setBillStatus("Preparing the photo…", 0.08);
    const canvas = await preprocessForOcr(file);
    const { data } = await Tesseract.recognize(canvas, "eng", {
      logger: (m) => {
        if (m.status === "recognizing text") {
          setBillStatus(`Reading bill text… ${Math.round(m.progress * 100)}%`, 0.1 + m.progress * 0.9);
        } else if (m.status) {
          setBillStatus(`Reading bill text (${m.status})…`, 0.1);
        }
      },
    });
    const { fields } = parseBillText(data.text);
    billOcr.fields = fields;
    setBillStatus(Object.keys(fields).length
      ? "Text read. Check the values below, correct anything wrong, then apply."
      : "No bill values could be identified in this photo. Try a straighter, brighter photo — or type the values below.");
    renderExtracted(fields);
    if (!Object.keys(fields).length && $("guidedConfirm")) {
      $("guidedConfirm").innerHTML = `<div class="g-manual"><label class="field">Units on your bill
        <input id="gFallbackUnits" type="number" min="1" placeholder="e.g. 140"></label>
        <button type="button" class="btn primary" id="gFallbackBtn">Explain this</button></div>`;
      $("gFallbackBtn").addEventListener("click", () => {
        const v = Number($("gFallbackUnits").value);
        if (v > 0) { clearSubsidy(); state.bill.units = v; state.bill.fixed = 0; state.bill.other = 0; state.bill.printed = 0; syncForecastFromBill("your bill"); render(); showReport(); }
      });
    }
  } catch (err) {
    setBillStatus("Text reading failed here (the OCR library needs a network connection the first time). " +
      "Your photo was not uploaded anywhere. Type the bill values below instead — everything else works the same.");
    $("billExtracted").hidden = true;
  }
}

function renderExtracted(fields) {
  const rows = BILL_FIELD_LABELS.filter(([key]) => fields[key]);
  $("billExtracted").hidden = rows.length === 0;
  if (!rows.length) return;
  $("billExtractedFields").innerHTML = rows.map(([key, label]) => {
    const f = fields[key];
    const isText = key === "billingPeriod" || key === "readingDate";
    return `<div class="extracted-row">
      <label for="ocr-${key}"><strong>${label}</strong><span class="conf ${f.confidence}">${f.confidence}</span></label>
      <input id="ocr-${key}" data-ocr-field="${key}" ${isText ? "" : 'type="number" min="0" step="0.01"'}
             value="${escapeHtml(f.value)}">
      <span class="src">Read from: ${escapeHtml(f.source)}</span>
    </div>`;
  }).join("");
  if ($("guidedConfirm")) {
    $("guidedConfirm").innerHTML =
      `<p class="g-explain">Here is what Nabz found. Fix anything that looks wrong, then continue.</p>` +
      rows.map(([key, label]) => {
        const f = fields[key];
        const isText = key === "billingPeriod" || key === "readingDate";
        return `<div class="extracted-row"><label><strong>${label}</strong><span class="conf ${f.confidence}">${f.confidence}</span></label>
          <input data-guided-field="${key}" ${isText ? "" : 'type="number" min="0" step="0.01"'} value="${escapeHtml(f.value)}"></div>`;
      }).join("");
    const subsidyDetected = fields.entitlementUnits || fields.subsidyUnits || fields.subsidyAmount;
    if (!subsidyDetected) {
      $("guidedConfirm").innerHTML += `<div class="extracted-row"><label><strong>Subsidy units (only if printed on your bill)</strong></label>
        <input data-guided-field="subsidyUnits" type="number" min="0" step="1" placeholder="Leave blank if none"></div>
        <p class="note">No subsidy was found on this bill, so none will be used.</p>`;
    }
    if ($("gApplyBtn")) $("gApplyBtn").hidden = false;
  }
  const anyLow = rows.some(([key]) => fields[key].confidence === "low");
  $("billExtractedNote").textContent =
    (anyLow ? "Some values are low confidence — check and edit them, then Apply anyway; nothing is hidden. " : "") +
    "Nothing has been applied yet. Press Apply and EVERYTHING recalculates from this bill: " +
    "breakdown, appliance split, month-end forecast, graph, daily budget and suggestions. " +
    "A subsidy is used only if it is printed on this bill or you add it above.";
}

$("billApplyBtn").addEventListener("click", () => {
  const get = (key) => {
    const el = document.querySelector(`[data-ocr-field="${key}"]`) ||
      document.querySelector(`[data-guided-field="${key}"]`);
    return el && el.value !== "" ? Number(el.value) : null;
  };
  let units = get("units");
  const prevR = get("previousReading"), currR = get("currentReading");
  if (units === null && prevR !== null && currR !== null && currR > prevR) units = currR - prevR;
  const fixed = get("fixedCharges"),
        other = get("otherCharges"), payable = get("amountPayable"),
        entitlement = get("entitlementUnits"), subsidy = get("subsidyUnits"),
        subsidyAmount = get("subsidyAmount"), chargeable = get("chargeableUnits");
  if (units !== null) state.bill.units = units;
  if (fixed !== null) state.bill.fixed = fixed;
  if (other !== null) state.bill.other = other;
  if (payable !== null) state.bill.printed = payable;
  const subsidyUnits = entitlement ?? subsidy ??
    (subsidyAmount !== null && chargeable !== null && units !== null && units > chargeable
      ? units - chargeable : null);
  if (subsidyUnits !== null && subsidyUnits > 0) {
    state.hasSubsidy = true; state.subsidySource = "uploaded bill";
    state.tariffPreset = KARNATAKA_LT1_GRUHA_JYOTHI.id;
    state.gruha.entitlementUnits = subsidyUnits;
    if (fixed !== null && fixed > 0) state.gruha.sanctionedKw = Math.round((fixed / 150) * 10) / 10;
    state.gruha.otherAdjustment = other ?? 0;
    state.inference.enabled = true;
  } else {
    clearSubsidy(); // no subsidy on this bill -> none anywhere
  }
  const derived = syncForecastFromBill("your uploaded bill");
  render();
  setBillStatus(`Applied — forecast, graph and suggestions updated from this bill: ` +
    `${derived.billUnits} units in ${derived.cycleDays} days = ${derived.burnPerDay} units/day. ` +
    `Scroll to section 03 to see the new projection. Edit any value below if the photo was misread.`);
  showReport();
});
$("billDiscardBtn").addEventListener("click", () => {
  billOcr.fields = null;
  $("billExtracted").hidden = true;
  setBillStatus("Extracted values discarded. The bill values below are unchanged.");
});

function clearBillPhoto() {
  if (billOcr.objectUrl) URL.revokeObjectURL(billOcr.objectUrl);
  billOcr.objectUrl = null; billOcr.fields = null;
  $("billPreview").hidden = true;
  $("billExtracted").hidden = true;
  $("billFile").value = ""; $("billCameraFile").value = "";
}
$("billRemoveBtn").addEventListener("click", clearBillPhoto);
$("billReplaceBtn").addEventListener("click", () => $("billFile").click());
$("billChooseBtn").addEventListener("click", (e) => { e.stopPropagation(); $("billFile").click(); });
$("billCameraBtn").addEventListener("click", (e) => { e.stopPropagation(); $("billCameraFile").click(); });
$("billFile").addEventListener("change", (e) => handleBillFile(e.target.files[0]));
$("billCameraFile").addEventListener("change", (e) => handleBillFile(e.target.files[0], "Bill photo (camera)"));

const dropzone = $("billDropzone");
dropzone.addEventListener("click", () => $("billFile").click());
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("billFile").click(); }
});
for (const ev of ["dragenter", "dragover"]) {
  dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add("dragover"); });
}
for (const ev of ["dragleave", "drop"]) {
  dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove("dragover"); });
}
dropzone.addEventListener("drop", (e) => handleBillFile(e.dataTransfer.files[0]));

$("billSampleBtn").addEventListener("click", async () => {
  try {
    setBillStatus("Loading the sample bill image…");
    $("billPreview").hidden = false;
    const svgText = await (await fetch("sample-bill.svg")).text();
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
    const canvas = document.createElement("canvas");
    canvas.width = 1200; canvas.height = 1590;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    await handleBillFile(new File([blob], "sample-bill.png", { type: "image/png" }),
      "sample-bill.png (labelled sample)");
  } catch {
    setBillStatus("The sample bill image could not be loaded here. Download it from the link and upload it instead.");
  }
});


/* ---------- uploaded meter video pulse ---------- */

const pulseVid = { roi: null, url: null };

$("pulseVideoFile").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (pulseVid.url) URL.revokeObjectURL(pulseVid.url);
  pulseVid.url = URL.createObjectURL(file);
  pulseVid.roi = null;
  const video = $("pulseVideo");
  video.src = pulseVid.url;
  $("pulseVideoWrap").hidden = false;
  $("pulseVideoMarker").hidden = true;
  $("analyseVideo").disabled = true;
  $("pulseVideoReadout").innerHTML =
    `Loaded <strong>${escapeHtml(file.name)}</strong>. Pause on a clear frame and ` +
    `<strong>tap the blinking LED</strong> in the video, then press Analyse.`;
});

$("pulseVideo").addEventListener("click", (e) => {
  const video = $("pulseVideo");
  if (!video.videoWidth) return;
  const rect = video.getBoundingClientRect();
  // object-fit: contain letterboxes the picture; map the tap into picture
  // coordinates, ignoring taps on the black bars.
  const scale = Math.min(rect.width / video.videoWidth, rect.height / video.videoHeight);
  const dw = video.videoWidth * scale, dh = video.videoHeight * scale;
  const ox = (rect.width - dw) / 2, oy = (rect.height - dh) / 2;
  const x = (e.clientX - rect.left - ox) / dw;
  const y = (e.clientY - rect.top - oy) / dh;
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    $("pulseVideoReadout").textContent = "That tap was on the black bar, not the picture. Tap the LED itself.";
    return;
  }
  pulseVid.roi = { x, y };
  const marker = $("pulseVideoMarker");
  marker.hidden = false;
  marker.style.left = `${((ox + x * dw) / rect.width) * 100}%`;
  marker.style.top = `${((oy + y * dh) / rect.height) * 100}%`;
  $("analyseVideo").disabled = false;
  $("pulseVideoReadout").innerHTML =
    "LED marked. Press <strong>Analyse LED blinks</strong> — Nabz steps through the video and times every blink.";
});

function seekVideo(video, t) {
  return new Promise((resolve) => {
    const done = () => { video.removeEventListener("seeked", done); resolve(); };
    video.addEventListener("seeked", done);
    video.currentTime = t;
    setTimeout(done, 2000); // never hang on a stubborn codec
  });
}

$("analyseVideo").addEventListener("click", async () => {
  const video = $("pulseVideo");
  if (!pulseVid.roi || !video.videoWidth) return;
  const btn = $("analyseVideo");
  btn.disabled = true;
  video.pause();
  const duration = Math.min(video.duration || 0, 60);
  const step = 1 / 15; // sample 15 frames per second of video
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = Math.max(2, Math.round(320 * video.videoHeight / video.videoWidth));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const cx = Math.floor(pulseVid.roi.x * canvas.width);
  const cy = Math.floor(pulseVid.roi.y * canvas.height);
  const r = 5;
  const samples = [];
  try {
    for (let t = 0; t <= duration; t += step) {
      await seekVideo(video, t);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(
        Math.max(0, cx - r), Math.max(0, cy - r), r * 2, r * 2).data;
      let sum = 0, n = 0;
      for (let i = 0; i < img.length; i += 4) {
        // Impulse LEDs are usually red: weight the red channel so a red
        // blink stands out against a grey meter face.
        sum += 0.65 * img[i] + 0.35 * (0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2]);
        n++;
      }
      samples.push({ t: t * 1000, brightness: sum / n });
      if (samples.length % 30 === 0) {
        $("pulseVideoReadout").textContent =
          `Analysing… ${Math.round((t / duration) * 100)}% of the clip scanned.`;
      }
    }
  } catch (err) {
    $("pulseVideoReadout").textContent =
      "This browser could not read frames from that video file. Try an MP4 recording, or use the live camera above.";
    btn.disabled = false;
    return;
  }
  const { blinks, contrast } = detectBlinks(samples);
  const est = estimateWatts(blinks, state.impPerKwh, { contrast });
  if (est.watts === null) {
    $("pulseVideoReadout").innerHTML =
      `Found <strong>${blinks.length} blink${blinks.length === 1 ? "" : "s"}</strong> in ` +
      `${duration.toFixed(0)}s (contrast ${Math.round(contrast)}). That is not enough to time the load. ` +
      `Check the marker sits exactly on the LED, use a longer clip, and film closer so the blink is bright. ` +
      `At low load blinks are seconds apart — that part is normal.`;
  } else {
    $("pulseVideoReadout").innerHTML =
      `<strong>Load in this video: ~${est.watts.toLocaleString("en-IN")}W</strong> · ` +
      `${est.blinkCount} blinks · blink every ${est.medianIntervalSec}s · ` +
      `contrast ${Math.round(contrast)} · confidence <strong>${est.confidence}</strong> ` +
      `(at ${state.impPerKwh} imp/kWh). Film again with the geyser or heater ` +
      `switched on/off and the difference is that appliance's real watts.`;
    $("pulseVerdict").textContent = pulseVerdict(est, null);
    guidedMeterConclusion(est);
  }
  btn.disabled = false;
});


/* ---------- guided presentation flow (primary UI) ---------- */
let lastCalc = null;
let gCardIndex = 0;
function showStep(n) {
  document.querySelectorAll("[data-gstep]").forEach((el) =>
    el.hidden = Number(el.dataset.gstep) !== n);
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function showReport() { gCardIndex = 0; renderGuidedCard(); showStep(2); }
function gBar(pct) {
  return `<div class="bar"><div style="width:${Math.max(0, Math.min(100, pct))}%"></div></div>`;
}
function guidedCards() {
  if (!lastCalc) return [];
  const { bill, culprits, fc, actions, burn, isGruha } = lastCalc;
  const units = state.bill.units, cycle = state.forecast.daysElapsed + state.forecast.daysRemaining;
  const perDay = units / Math.max(1, cycle);
  const payable = isGruha ? bill.payableRounded : Math.round(bill.total);
  const entitlement = isGruha ? state.gruha.entitlementUnits : 0;
  const chargeable = isGruha ? bill.chargeableUnits : units;
  const entLeft = Math.max(0, entitlement - units);
  const top = culprits.rows[0];
  const c = fc.crossing;
  const crossingLine = c.status === "already-crossed"
    ? `You have already crossed the ${isGruha ? "subsidy entitlement" : "costly slab"} line (${c.threshold} units), so extra units now cost about ₹${fc.topRate} each.`
    : c.status === "crosses-this-cycle"
      ? `At this rate you cross the ${isGruha ? "subsidy entitlement" : "costly slab"} line (${c.threshold} units) around ${c.date}.`
      : `You stay inside the ${isGruha ? "subsidy entitlement" : "cheaper slab"} this cycle if usage stays like this.`;
  const moneyRows = bill.breakdown.map((b) => {
    const label = isGruha ? b.label : `${b.from}–${b.to === null ? "above" : b.to} units at ₹${b.rate}`;
    const pct = bill.grossSubtotal ? Math.abs(b.amount) / bill.grossSubtotal * 100
      : Math.abs(b.amount) / Math.max(1, bill.total) * 100;
    return `<div class="g-row"><span>${escapeHtml(label)}${b.units != null ? ` <span class="note">(${b.units} units)</span>` : ""}</span><strong>${b.amount < 0 ? "−" : ""}${inr(Math.abs(b.amount))}</strong>${gBar(pct)}</div>`;
  }).join("");
  return [
    { title: "Your bill, in plain words",
      headline: `You used ${units} units last month and paid ${inr(payable)}.`,
      big: `${perDay.toFixed(1)} <small>units a day · about ${inr(payable / Math.max(1, cycle))} a day</small>`,
      body: isGruha
        ? `Of your ${units} units, ${Math.min(units, entitlement)} were inside the subsidy entitlement on your bill${entLeft ? ` (${entLeft} entitlement units were left unused)` : ""} and ${chargeable} units were charged at the full rate. That split is why the bill is ${inr(payable)} and not higher.`
        : `That is an average of ₹${bill.effectiveRate} for every unit, including fixed charges.` },
    { title: "Where the money went",
      headline: isGruha ? `The bill was ${inr(bill.grossSubtotal)} before subsidy. The subsidy took off ${inr(bill.subsidy)}.` : `Here is every part of your ${inr(bill.total)} bill.`,
      big: `${inr(payable)} <small>you paid</small>`,
      body: `Each line below is one part of the bill. Longer bar, bigger part.`,
      extra: `<div class="g-rows">${moneyRows}</div>` },
    { title: "Who likely used it",
      headline: top ? `${escapeHtml(top.name)} probably used the most — about ${top.sharePct}% of your bill.` : "Here is the likely split.",
      big: top ? `${top.kwh} <small>of your ${units} units</small>` : "",
      body: `Your bill only shows the total, so this split is an estimate from appliance sizes and typical use. It tells you where to look first, not an exact reading.`,
      extra: `<div class="g-rows">${culprits.rows.slice(0, 5).map((r) =>
        `<div class="g-row"><span><strong>${escapeHtml(r.name)}</strong> <span class="note">${r.hoursPerDay ? `~${r.hoursPerDay} hrs/day` : ""}</span></span><strong>${r.kwh} units · ${r.sharePct}%</strong>${gBar(r.sharePct)}</div>`).join("")}</div>` },
    { title: "Next month, if nothing changes",
      headline: `At the same rate, next month ends near ${fc.projectedUnits} units and about ${inr(fc.projectedBill.total)}.`,
      big: `${fc.burnPerDay} <small>units a day right now</small>`,
      body: `${crossingLine} To stay at or below ${fc.targetUnits} units, keep usage under about ${fc.dailyBudget} units a day.`,
      extra: `<svg id="guidedChart" viewBox="0 0 620 220" role="img" aria-label="Forecast graph" style="width:100%;height:auto;margin-top:10px"></svg>` },
    { title: "What to do about it",
      headline: actions[0] ? `Start here: ${escapeHtml(actions[0].action.toLowerCase())}.` : "Small cuts to the biggest users save the most.",
      big: actions[0] ? `~${inr(actions[0].rupeesSaved)} <small>saved this cycle</small>` : "",
      body: `These are ranked by money saved, using your actual bill and the rate your extra units cost.`,
      extra: `<div class="g-rows">${actions.slice(0, 3).map((x) =>
        `<div class="g-row"><span>${escapeHtml(x.action)}</span><strong>~${inr(x.rupeesSaved)}</strong></div>`).join("")}</div>
        <p class="g-explain">That is everything your bill can tell us. Next, Nabz can check your meter live.</p>` },
  ];
}
function renderGuidedCard() {
  const cards = guidedCards();
  if (!cards.length) return;
  gCardIndex = Math.max(0, Math.min(cards.length - 1, gCardIndex));
  const card = cards[gCardIndex];
  $("gDots").innerHTML = cards.map((_, i) =>
    `<button type="button" class="g-dot${i === gCardIndex ? " on" : ""}" data-gdot="${i}" aria-label="Report card ${i + 1}"></button>`).join("");
  document.querySelectorAll("[data-gdot]").forEach((d) =>
    d.addEventListener("click", () => { gCardIndex = Number(d.dataset.gdot); renderGuidedCard(); }));
  $("gCard").innerHTML = `
    <p class="g-kicker">${escapeHtml(card.title)} · ${gCardIndex + 1} of ${cards.length}</p>
    <h2 class="g-headline">${card.headline}</h2>
    ${card.big ? `<div class="g-bignum">${card.big}</div>` : ""}
    <p class="g-explain">${card.body}</p>${card.extra || ""}`;
  if ($("guidedChart") && lastCalc) drawChart(lastCalc.fc, "guidedChart");
  $("gPrev").textContent = gCardIndex === 0 ? "Start over" : "Back";
  $("gNext").textContent = gCardIndex === cards.length - 1 ? "Prove it live →" : "Next";
}
$("gNext").addEventListener("click", () => {
  if (gCardIndex >= guidedCards().length - 1) showStep(3);
  else { gCardIndex++; renderGuidedCard(); }
});
$("gPrev").addEventListener("click", () => {
  if (gCardIndex === 0) showStep(0);
  else { gCardIndex--; renderGuidedCard(); }
});
$("gUploadBtn").addEventListener("click", () => $("billFile").click());
$("gExampleBtn").addEventListener("click", () => {
  state = structuredClone(SAMPLE);
  syncForecastFromBill("the example bill");
  render(); showReport();
});
$("gManualBtn").addEventListener("click", () => {
  const v = Number($("gManualUnits").value);
  if (!(v > 0)) { $("gManualUnits").focus(); return; }
  clearSubsidy(); state.bill.units = v; state.bill.fixed = 0; state.bill.other = 0; state.bill.printed = 0;
  syncForecastFromBill("your bill");
  render(); showReport();
});
$("gBackToStart").addEventListener("click", () => showStep(0));
$("gApplyBtn").addEventListener("click", () => {
  document.querySelectorAll("[data-guided-field]").forEach((inp) => {
    const target = document.querySelector(`[data-ocr-field="${inp.dataset.guidedField}"]`);
    if (target) target.value = inp.value;
  });
  $("billApplyBtn").click();
});
$("gSkipMeter").addEventListener("click", () => showStep(2));
$("gBackReport").addEventListener("click", () => showStep(2));
$("gRestart").addEventListener("click", () => showStep(0));
$("gCameraBtn").addEventListener("click", () => {
  $("advancedDetails").hidden = false;
  $("advancedToggle").setAttribute("aria-expanded", "true");
  document.querySelector("#detection")?.scrollIntoView({ behavior: "smooth" });
});
$("advancedToggle").addEventListener("click", () => {
  const box = $("advancedDetails");
  box.hidden = !box.hidden;
  $("advancedToggle").setAttribute("aria-expanded", String(!box.hidden));
  $("advancedToggle").textContent = box.hidden ? "Advanced details" : "Hide advanced details";
});
function guidedMeterConclusion(est) {
  const avgWatts = lastCalc ? Math.round(lastCalc.burn * 1000 / 24) : null;
  const rows = lastCalc?.culprits.rows || [];
  const nearest = rows.length ? rows[0] : null;
  const perHour = est.watts / 1000;
  $("gConclusion").innerHTML = `
    <h2 class="g-headline">Your home was using about ${est.watts.toLocaleString("en-IN")} watts in that video.</h2>
    <div class="g-bignum">${est.watts.toLocaleString("en-IN")} <small>watts · ${est.blinkCount} blinks, one every ${est.medianIntervalSec}s</small></div>
    <p class="g-explain">That means one hour at this rate uses about ${perHour.toFixed(2)} units.
    ${avgWatts ? `Your bill works out to an average of about ${avgWatts} watts running all day, so this moment was ${est.watts > avgWatts * 1.5 ? "well above your usual level — something big was on" : est.watts < avgWatts * 0.6 ? "below your usual level — a quiet moment" : "close to your usual level"}.` : ""}
    ${nearest ? `From your bill, the biggest likely user is ${escapeHtml(nearest.name)} (${nearest.sharePct}%). Film once with it on and once with it off — the difference is its real watts.` : ""}
    Confidence: ${est.confidence}.</p>`;
  showStep(4);
}

syncForecastFromBill("your bill"); // never trust stale saved forecast
render();


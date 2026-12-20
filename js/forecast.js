// Forecast + culprit engine — deterministic. See tests/engine.test.mjs.
import { billForUnits, marginalRate, costlySlabThreshold, round2, KARNATAKA_LT1_GRUHA_JYOTHI, gruhaJyothiBill, gruhaJyothiMarginalRate } from "./tariff.js";

/** Monthly energy for one appliance entry. */
export function applianceMonthlyKwh(a) {
  return ((Number(a.watts) || 0) * (Number(a.hoursPerDay) || 0) * (Number(a.days) || 0)) / 1000;
}

/** Average daily energy, normalised over a 30-day cycle. */
export function applianceDailyKwh(a, cycleDays = 30) {
  return applianceMonthlyKwh(a) / cycleDays;
}

export function totalDailyKwh(appliances, cycleDays = 30) {
  return appliances.reduce((sum, a) => sum + applianceDailyKwh(a, cycleDays), 0);
}

/**
 * Rank appliances as bill culprits against the actual billed units.
 * source: 'measured' (Pulse) | 'manual' (user entry) — remainder is 'inferred'.
 * Confidence reflects how much of the bill the listed appliances explain.
 */
export function rankCulprits(appliances, billedUnits) {
  const rows = appliances
    .map((a) => ({
      name: a.name,
      kwh: round2(applianceMonthlyKwh(a)),
      source: a.source === "measured" ? "measured" : "manual",
      watts: Number(a.watts) || 0,
      hoursPerDay: Number(a.hoursPerDay) || 0,
    }))
    .sort((x, y) => y.kwh - x.kwh);
  const explained = rows.reduce((s, r) => s + r.kwh, 0);
  const remainder = Math.max(0, (Number(billedUnits) || 0) - explained);
  if (remainder > 0.5) {
    rows.push({ name: "Everything else (unlisted / standby)", kwh: round2(remainder), source: "inferred", watts: 0, hoursPerDay: 0 });
  }
  rows.sort((x, y) => y.kwh - x.kwh); // a dominant inferred remainder must rank first, not hide last
  const total = Math.max(1, Number(billedUnits) || explained || 1);
  const coverage = billedUnits > 0 ? Math.min(1, explained / billedUnits) : 0;
  for (const r of rows) {
    r.sharePct = round2((r.kwh / total) * 100);
    r.confidence =
      r.source === "measured" ? "high" :
      r.source === "manual" ? (coverage >= 0.8 ? "medium-high" : coverage >= 0.5 ? "medium" : "low") :
      "low";
  }
  return { rows, explainedKwh: round2(explained), remainderKwh: round2(remainder), coverage: round2(coverage) };
}

/**
 * Slab forecast for the current cycle.
 * input: { unitsSoFar, daysElapsed, daysRemaining, burnPerDay, slabs,
 *          fixedCharges, otherCharges, targetUnits, today (Date) }
 */
function crossingFor(threshold, unitsSoFar, burnPerDay, daysRemaining, today, label) {
  if (threshold === null || threshold === undefined) {
    return { threshold, label, status: "no-threshold", daysToCross: null, date: null };
  }
  if (unitsSoFar >= threshold) {
    return { threshold, label, status: "already-crossed", daysToCross: 0, date: isoDate(today) };
  }
  if (burnPerDay > 0) {
    const days = (threshold - unitsSoFar) / burnPerDay;
    const d = new Date(today); d.setDate(d.getDate() + Math.ceil(days));
    return {
      threshold, label,
      status: days <= daysRemaining ? "crosses-this-cycle" : "safe-this-cycle",
      daysToCross: round2(days),
      date: isoDate(d),
    };
  }
  return { threshold, label, status: "safe-this-cycle", daysToCross: null, date: null };
}

export function forecast(input) {
  const {
    unitsSoFar = 0, daysElapsed = 0, daysRemaining = 0, burnPerDay = 0,
    slabs, fixedCharges = 0, otherCharges = 0, targetUnits = null, today = new Date(),
    tariffPreset = "generic-slabs", gruhaJyothi = {},
  } = input;
  const projectedUnits = unitsSoFar + burnPerDay * daysRemaining;
  const isGruha = tariffPreset === KARNATAKA_LT1_GRUHA_JYOTHI.id;
  const gruhaCfg = { ...KARNATAKA_LT1_GRUHA_JYOTHI, ...gruhaJyothi };
  const projectedBill = isGruha
    ? gruhaJyothiBill(projectedUnits, gruhaCfg)
    : billForUnits(projectedUnits, slabs, fixedCharges, otherCharges);
  const threshold = isGruha ? gruhaCfg.entitlementUnits : costlySlabThreshold(slabs);
  const topRate = isGruha
    ? gruhaJyothiMarginalRate(threshold, gruhaCfg)
    : slabs[slabs.length - 1].rate;
  const crossing = crossingFor(
    threshold, unitsSoFar, burnPerDay, daysRemaining, today,
    isGruha ? "subsidy entitlement" : "costly slab");
  // 200 units is a user-set danger target for this preset. The bill itself
  // does not verify a scheme rule at 200, so it is labelled that way in UI.
  const dangerThreshold = isGruha
    ? (Number(gruhaCfg.dangerThresholdUnits) || 200)
    : null;
  const dangerCrossing = isGruha
    ? crossingFor(dangerThreshold, unitsSoFar, burnPerDay, daysRemaining, today, "user-set danger target")
    : null;

  const dailyBudget = targetUnits !== null && daysRemaining > 0
    ? Math.max(0, (targetUnits - unitsSoFar) / daysRemaining)
    : null;

  let signal = "green";
  if (isGruha) {
    if (dangerCrossing.status === "already-crossed" || dangerCrossing.status === "crosses-this-cycle") signal = "red";
    else if (crossing.status === "already-crossed" || crossing.status === "crosses-this-cycle") signal = "amber";
    else if (dailyBudget !== null && burnPerDay > dailyBudget) signal = "amber";
  } else if (crossing.status === "already-crossed" || crossing.status === "crosses-this-cycle") signal = "red";
  else if (dailyBudget !== null && burnPerDay > dailyBudget) signal = "amber";
  else if (threshold && projectedUnits > threshold * 0.9) signal = "amber";

  return {
    tariffPreset,
    unitsSoFar: round2(unitsSoFar),
    daysElapsed, daysRemaining,
    burnPerDay: round2(burnPerDay),
    observedBurnPerDay: daysElapsed > 0 ? round2(unitsSoFar / daysElapsed) : null,
    projectedUnits: round2(projectedUnits),
    projectedBill,
    topRate,
    marginalRateNow: isGruha
      ? gruhaJyothiMarginalRate(unitsSoFar, gruhaCfg)
      : marginalRate(unitsSoFar, slabs),
    crossing,
    entitlementCrossing: isGruha ? crossing : null,
    dangerCrossing,
    dangerThreshold,
    entitlementUnits: isGruha ? gruhaCfg.entitlementUnits : null,
    targetUnits,
    dailyBudget: dailyBudget === null ? null : round2(dailyBudget),
    signal,
  };
}

/**
 * Ranked rupee-impact actions: cut each appliance by a sensible step for the
 * remaining days, valued at the marginal (top, if crossing) rate.
 */
export function rankedActions(appliances, daysRemaining, ratePerUnit) {
  const actions = [];
  for (const a of appliances) {
    const hours = Number(a.hoursPerDay) || 0;
    if (hours <= 0 || !(a.watts > 0)) continue;
    const cutHours = hours >= 2 ? 1 : 0.5;
    if (cutHours >= hours && hours < 1) continue;
    const unitsSaved = (a.watts * cutHours * daysRemaining) / 1000;
    actions.push({
      appliance: a.name,
      action: `Run ${a.name} ${cutHours} h/day less`,
      cutHoursPerDay: cutHours,
      unitsSaved: round2(unitsSaved),
      rupeesSaved: Math.round(unitsSaved * ratePerUnit),
    });
  }
  return actions.sort((x, y) => y.rupeesSaved - x.rupeesSaved).slice(0, 3);
}


/**
 * Derive current-cycle forecast inputs FROM the bill itself.
 * The bill is the ground truth for burn: billUnits over one cycle.
 * unitsSoFar is that burn pro-rated to days elapsed, so changing the
 * bill (OCR apply or manual edit) moves forecast, graph and budget.
 * Target defaults to "do not exceed the last bill" (or the entitlement
 * if that is higher); the user can still edit it afterwards.
 */
export function deriveForecastFromBill({ billUnits = 0, entitlementUnits = 0,
  daysElapsed = 10, daysRemaining = 20 } = {}) {
  const cycleDays = Math.max(1, (Number(daysElapsed) || 0) + (Number(daysRemaining) || 0));
  const units = Math.max(0, Number(billUnits) || 0);
  const burnPerDay = units / cycleDays;
  return {
    unitsSoFar: round2(burnPerDay * daysElapsed),
    daysElapsed, daysRemaining, cycleDays,
    burnPerDay: round2(burnPerDay),
    targetUnits: Math.max(Number(entitlementUnits) || 0, units),
    billUnits: units,
  };
}

/**
 * Suggestions priced from the ACTUAL culprit split of this bill:
 * cutting a culprit's estimated use by 25% for the remaining days,
 * valued at the marginal rate. Scales with the billed total, so a
 * bigger bill produces bigger, different suggestions.
 */
export function rankedActionsFromCulprits(rows, { daysRemaining = 20, cycleDays = 30,
  ratePerUnit = 0, billUnits = 0 } = {}) {
  return (rows || [])
    .filter((r) => r.kwh > 0)
    .map((r) => {
      const unitsSaved = (r.kwh / Math.max(1, cycleDays)) * daysRemaining * 0.25;
      const unexplained = /unexplained|everything else/i.test(r.name);
      return {
        appliance: r.name,
        action: unexplained
          ? `Find the unexplained load (${r.kwh} of your ${billUnits} billed units) with a meter-pulse check, then cut it by ~25%`
          : `Cut ${r.name} use by ~25% (it is an estimated ${r.kwh} of your ${billUnits} billed units, ${r.sharePct}%)`,
        unitsSaved: round2(unitsSaved),
        rupeesSaved: Math.round(unitsSaved * ratePerUnit),
      };
    })
    .sort((x, y) => y.rupeesSaved - x.rupeesSaved)
    .slice(0, 3);
}

/**
 * Drift between forecast burn and actual meter readings.
 * readings: [{ date: 'YYYY-MM-DD', reading: number }] sorted or not.
 * Returns actual burn/day between first & last reading and drift vs expected.
 */
export function meterDrift(readings, expectedBurnPerDay) {
  const sorted = [...readings]
    .filter((r) => r && r.date && Number.isFinite(Number(r.reading)))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length < 2) return { status: "need-two-readings", readings: sorted.length };
  const first = sorted[0], last = sorted[sorted.length - 1];
  const days = (new Date(last.date) - new Date(first.date)) / 86400000;
  if (days <= 0) return { status: "same-day", readings: sorted.length };
  const unitsUsed = Number(last.reading) - Number(first.reading);
  if (unitsUsed < 0) return { status: "reading-went-backwards", readings: sorted.length };
  const actualBurn = unitsUsed / days;
  const driftPct = expectedBurnPerDay > 0 ? ((actualBurn - expectedBurnPerDay) / expectedBurnPerDay) * 100 : null;
  return {
    status: "ok",
    readings: sorted.length,
    fromDate: first.date, toDate: last.date, days: round2(days),
    unitsUsed: round2(unitsUsed),
    actualBurnPerDay: round2(actualBurn),
    expectedBurnPerDay: round2(expectedBurnPerDay),
    driftPct: driftPct === null ? null : round2(driftPct),
    verdict: driftPct === null ? "no-baseline" : driftPct > 15 ? "burning-faster" : driftPct < -15 ? "burning-slower" : "on-track",
  };
}

export function isoDate(d) {
  const x = new Date(d);
  const pad = (n) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

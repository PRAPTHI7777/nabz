// Appliance-hours inference — deterministic, no LLM decides any number.
//
// A plain bill only states total units; it does not know the appliance
// split. This engine estimates that split backwards: given the billed
// total, the cycle length, and the appliances the user says they have
// (watts + a typical-hours prior range for each), it finds the hours/day
// per appliance that (a) reproduce the billed total and (b) stay as close
// as possible to the typical-use priors.
//
// Method: constrained weighted least squares,
//   minimise  sum_i  w_i * ((h_i - prior_i) / scale_i)^2
//   subject to sum_i  a_i * h_i = totalUnits   (a_i = watts*daysUsed/1000)
//              min_i <= h_i <= max_i
// Solved exactly through the Lagrange multiplier: for a given lambda,
// h_i(lambda) = clamp(prior_i - lambda * a_i * scale_i^2 / (2 w_i)),
// which is monotone in lambda, so bisection finds the lambda whose
// total matches the bill. If the bill total is outside what the selected
// appliances can explain within their bounds, hours saturate at the
// bounds and the gap is reported as an unexplained remainder (or an
// over-explained amount) instead of being forced to fit.
//
// Many hour combinations can produce the same total, so every row is
// labelled source="inferred" and carries a plausible hours range and a
// confidence label rather than fake exactness. Measured watts (from the
// Pulse meter-LED jump) can be passed in per appliance and raise that
// row's confidence; the hours themselves remain inferred.

import { round2 } from "./tariff.js";

/**
 * Typical-use priors. priorHours is the most likely equivalent hours/day
 * (for a fridge: compressor-on equivalent, not 24h plugged in);
 * [minHours, maxHours] is the plausible band the solver may move within.
 * daysUsed defaults to the full cycle when null.
 */
export const APPLIANCE_PRIORS = [
  { id: "geyser", name: "Geyser", watts: 2000, priorHours: 1, minHours: 0.5, maxHours: 1.5, daysUsed: null, priorStrength: 1.5, note: "Short morning bursts" },
  { id: "fridge", name: "Fridge", watts: 150, priorHours: 10, minHours: 6, maxHours: 14, daysUsed: null, priorStrength: 2, note: "Continuous, compressor cycles" },
  { id: "fans-lights", name: "Fans + lights", watts: 250, priorHours: 6, minHours: 2, maxHours: 12, daysUsed: null, priorStrength: 1, note: "Evening + night load" },
  { id: "fans", name: "Fans", watts: 150, priorHours: 8, minHours: 0, maxHours: 16, daysUsed: null, priorStrength: 1, note: "Long seasonal hours" },
  { id: "lights-tv", name: "Lights + TV", watts: 200, priorHours: 5, minHours: 1, maxHours: 10, daysUsed: null, priorStrength: 1, note: "Mostly evening" },
  { id: "heater", name: "Heater / blower", watts: 2000, priorHours: 3, minHours: 0, maxHours: 8, daysUsed: null, priorStrength: 1, note: "Winter nights" },
  { id: "ac", name: "AC", watts: 1500, priorHours: 4, minHours: 0, maxHours: 10, daysUsed: null, priorStrength: 1, note: "Long night blocks" },
  { id: "washing", name: "Washing machine", watts: 500, priorHours: 0.75, minHours: 0, maxHours: 1.5, daysUsed: 15, priorStrength: 1, note: "A few loads a week" },
  { id: "kitchen", name: "Kitchen (mixer, induction, kettle)", watts: 800, priorHours: 0.75, minHours: 0, maxHours: 2, daysUsed: null, priorStrength: 0.8, note: "Short high-watt bursts" },
];

/**
 * Default selection for the anonymised Karnataka real bill: 140 units,
 * geyser watts measured from the meter pulse (+1,385W jump, not the
 * 2,000W label), plus fridge, fans+lights, washing and kitchen.
 */
export const KARNATAKA_INFERENCE_DEFAULTS = Object.freeze({
  totalUnits: 140,
  days: 30,
  selectedIds: ["geyser", "fridge", "fans-lights", "washing", "kitchen"],
  wattsOverrides: { geyser: 1385 },
  wattsSource: { geyser: "measured" },
});

/** Build solver-ready appliance entries from catalog ids + overrides. */
export function buildInferenceAppliances(selectedIds, { wattsOverrides = {}, wattsSource = {} } = {}) {
  const wanted = new Set(selectedIds || []);
  return APPLIANCE_PRIORS
    .filter((p) => wanted.has(p.id))
    .map((p) => ({
      ...p,
      watts: Number(wattsOverrides[p.id]) > 0 ? Number(wattsOverrides[p.id]) : p.watts,
      wattsSource: wattsSource[p.id] || "typical",
    }));
}

function sanitiseAppliance(a, cycleDays) {
  const watts = Math.max(0, Number(a?.watts) || 0);
  let min = Math.max(0, Number(a?.minHours) || 0);
  let max = Math.max(min, Number(a?.maxHours ?? 24) || 0);
  max = Math.min(24, max);
  min = Math.min(min, max);
  const prior = Math.min(max, Math.max(min, Number(a?.priorHours ?? (min + max) / 2) || 0));
  const daysUsed = Math.min(cycleDays, Math.max(0, Number(a?.daysUsed ?? cycleDays) || 0));
  return {
    id: a?.id || null,
    name: String(a?.name || "Appliance"),
    watts,
    wattsSource: a?.wattsSource === "measured" ? "measured" : "typical",
    priorHours: prior,
    minHours: min,
    maxHours: max,
    daysUsed,
    priorStrength: Math.max(0.1, Number(a?.priorStrength) || 1),
    // units per (hour/day): the linear coefficient in a·h = total
    coef: (watts * daysUsed) / 1000,
    scale: Math.max(0.25, (max - min) / 2),
  };
}

function hoursForLambda(apps, lambda) {
  return apps.map((a) => {
    if (a.coef <= 0) return a.priorHours;
    const h = a.priorHours - (lambda * a.coef * a.scale * a.scale) / (2 * a.priorStrength);
    return Math.min(a.maxHours, Math.max(a.minHours, h));
  });
}

function totalForHours(apps, hours) {
  return apps.reduce((sum, a, i) => sum + a.coef * hours[i], 0);
}

/**
 * Estimate the appliance split behind a billed total.
 *
 * input: {
 *   totalUnits,               // billed units for the cycle
 *   days,                     // cycle length in days (default 30)
 *   appliances: [{ name, watts, priorHours, minHours, maxHours,
 *                  daysUsed?, priorStrength?, wattsSource? }]
 * }
 * returns rows sorted by units desc, each with estimatedHoursPerDay,
 * hoursRange {low, high}, units, unitsRange, sharePct, confidence,
 * source: "inferred"; plus explainedUnits, unexplainedRemainderUnits,
 * overExplainedUnits, coverage and a status string.
 */
export function inferApplianceSplit(input = {}) {
  const totalUnits = Math.max(0, Number(input.totalUnits) || 0);
  const days = Math.max(1, Number(input.days) || 30);
  const apps = (Array.isArray(input.appliances) ? input.appliances : [])
    .map((a) => sanitiseAppliance(a, days))
    .filter((a) => a.watts > 0 && a.daysUsed > 0);

  if (!apps.length || totalUnits <= 0) {
    return {
      status: !apps.length ? "no-appliances" : "no-units",
      method: "constrained least squares against typical-hours priors",
      totalUnits: round2(totalUnits),
      days,
      rows: [],
      explainedUnits: 0,
      unexplainedRemainderUnits: round2(totalUnits),
      overExplainedUnits: 0,
      coverage: 0,
      matchedTotal: false,
    };
  }

  const minUnits = totalForHours(apps, apps.map((a) => a.minHours));
  const maxUnits = totalForHours(apps, apps.map((a) => a.maxHours));
  const priorUnits = totalForHours(apps, apps.map((a) => a.priorHours));

  let hours;
  let status;
  if (totalUnits >= maxUnits) {
    hours = apps.map((a) => a.maxHours);
    status = totalUnits - maxUnits > 0.5 ? "under-explained" : "matched";
  } else if (totalUnits <= minUnits) {
    hours = apps.map((a) => a.minHours);
    status = minUnits - totalUnits > 0.5 ? "over-explained" : "matched";
  } else {
    // Bisection on lambda: total(lambda) is monotone decreasing.
    let lo = -1, hi = 1;
    while (totalForHours(apps, hoursForLambda(apps, lo)) < totalUnits) lo *= 2;
    while (totalForHours(apps, hoursForLambda(apps, hi)) > totalUnits) hi *= 2;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      if (totalForHours(apps, hoursForLambda(apps, mid)) > totalUnits) lo = mid;
      else hi = mid;
    }
    hours = hoursForLambda(apps, (lo + hi) / 2);
    status = "matched";
  }

  const explained = totalForHours(apps, hours);
  const remainder = Math.max(0, totalUnits - explained);
  const overExplained = Math.max(0, explained - totalUnits);
  const coverage = Math.min(1, explained / totalUnits);

  const rows = apps.map((a, i) => {
    const h = hours[i];
    const units = a.coef * h;
    // Plausible range: half the prior band, widened when the fit could
    // not match the bill, narrowed when watts were actually measured.
    // Always inside [minHours, maxHours] and always containing h.
    let halfWidth = 0.3 * (a.maxHours - a.minHours);
    if (status !== "matched") halfWidth *= 1.4;
    if (a.wattsSource === "measured") halfWidth *= 0.75;
    const low = Math.max(a.minHours, Math.min(h, h - halfWidth));
    const high = Math.min(a.maxHours, Math.max(h, h + halfWidth));

    // Confidence: tight prior band, measured watts and a matched total
    // raise it; a wide band among many appliances lowers it. Hours are
    // inferred either way, so this never reaches "high".
    const bandRatio = (a.maxHours - a.minHours) / Math.max(1, a.priorHours);
    let score = 0.62 - 0.14 * Math.min(2, bandRatio) - 0.03 * Math.max(0, apps.length - 3);
    if (a.wattsSource === "measured") score += 0.12;
    if (status !== "matched") score -= 0.15;
    score = Math.max(0.1, Math.min(0.75, score));
    const confidence = score >= 0.55 ? "medium" : score >= 0.38 ? "medium-low" : "low";

    return {
      id: a.id,
      name: a.name,
      source: "inferred",
      watts: a.watts,
      wattsSource: a.wattsSource,
      priorHours: round2(a.priorHours),
      estimatedHoursPerDay: round2(h),
      hoursRange: { low: round2(low), high: round2(high) },
      daysUsed: a.daysUsed,
      units: round2(units),
      unitsRange: { low: round2(a.coef * low), high: round2(a.coef * high) },
      sharePct: round2((units / totalUnits) * 100),
      confidence,
      confidenceScore: round2(score),
      atBound: h <= a.minHours + 1e-9 ? "min" : h >= a.maxHours - 1e-9 ? "max" : null,
    };
  }).sort((x, y) => y.units - x.units);

  return {
    status,
    method: "constrained least squares against typical-hours priors",
    totalUnits: round2(totalUnits),
    days,
    priorUnits: round2(priorUnits),
    minExplainableUnits: round2(minUnits),
    maxExplainableUnits: round2(maxUnits),
    rows,
    explainedUnits: round2(explained),
    unexplainedRemainderUnits: round2(remainder),
    overExplainedUnits: round2(overExplained),
    coverage: round2(coverage),
    matchedTotal: status === "matched",
  };
}

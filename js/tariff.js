// Tariff engine — deterministic slab maths. No LLM decides any number here.
// A slab is { upTo: number|null, rate: ₹/unit }. upTo=null means "above previous".

export const DEFAULT_SLABS = [
  { upTo: 100, rate: 3.0 },
  { upTo: 200, rate: 4.5 },
  { upTo: 300, rate: 6.5 },
  { upTo: null, rate: 8.0 },
];

export function validateSlabs(slabs) {
  if (!Array.isArray(slabs) || slabs.length === 0) return "Add at least one slab.";
  let prev = 0;
  for (let i = 0; i < slabs.length; i++) {
    const s = slabs[i];
    if (!(s.rate >= 0)) return `Slab ${i + 1}: rate must be 0 or more.`;
    if (s.upTo !== null) {
      if (!(s.upTo > prev)) return `Slab ${i + 1}: upper limit must increase.`;
      prev = s.upTo;
    } else if (i !== slabs.length - 1) {
      return "Only the last slab can be open-ended (no upper limit).";
    }
  }
  return null;
}

/** Full bill for `units`, with per-slab breakdown. */
export function billForUnits(units, slabs = DEFAULT_SLABS, fixedCharges = 0, otherCharges = 0) {
  const u = Math.max(0, Number(units) || 0);
  const breakdown = [];
  let lower = 0;
  let energyCharge = 0;
  for (const slab of slabs) {
    const upper = slab.upTo === null ? Infinity : slab.upTo;
    const inSlab = Math.max(0, Math.min(u, upper) - lower);
    const amount = inSlab * slab.rate;
    if (inSlab > 0 || u === 0) {
      breakdown.push({
        from: lower,
        to: slab.upTo,
        units: round2(inSlab),
        rate: slab.rate,
        amount: round2(amount),
      });
    }
    energyCharge += amount;
    lower = upper;
    if (u <= upper) break;
  }
  const total = energyCharge + (Number(fixedCharges) || 0) + (Number(otherCharges) || 0);
  return {
    units: round2(u),
    breakdown,
    energyCharge: round2(energyCharge),
    fixedCharges: Number(fixedCharges) || 0,
    otherCharges: Number(otherCharges) || 0,
    total: round2(total),
    effectiveRate: u > 0 ? round2(total / u) : 0,
  };
}

/** ₹/unit charged for the *next* unit at the given consumption level. */
export function marginalRate(units, slabs = DEFAULT_SLABS) {
  for (const slab of slabs) {
    if (slab.upTo === null || units < slab.upTo) return slab.rate;
  }
  return slabs[slabs.length - 1].rate;
}

/**
 * The "costly slab" threshold: start of the most expensive slab.
 * Crossing it means every further unit is billed at the top rate.
 */
export function costlySlabThreshold(slabs = DEFAULT_SLABS) {
  if (slabs.length < 2) return null;
  const secondLast = slabs[slabs.length - 2];
  return secondLast.upTo; // may be null only if malformed
}

export function round2(n) {
  const r = Math.round((Number(n) || 0) * 100) / 100;
  return r === 0 ? 0 : r; // avoid -0 in totals at the entitlement edge
}


// Karnataka LT-1 + Gruha Jyothi preset, modelled from one anonymised
// real MESCOM bill (reading date 11-12-2026). This encodes only what that
// bill shows: flat energy/FPPCA/P&G rates, fixed charge per sanctioned kW,
// 9% tax on the energy charge, and a subsidy covering fixed charges plus
// the entitlement units. It does not assert wider scheme rules.
export const KARNATAKA_LT1_GRUHA_JYOTHI = Object.freeze({
  id: "karnataka-lt1-gruha-jyothi",
  label: "Karnataka LT-1 + Gruha Jyothi (real bill)",
  sanctionedKw: 3,
  entitlementUnits: 54,
  fixedPerKw: 150,
  energyRate: 5.8,
  fppcaRate: 0.03,
  pgSurchargeRate: 0.35,
  taxRate: 0.09, // on energy charge only, per the bill arithmetic
  dangerThresholdUnits: 200, // user-set warning target, not a verified scheme rule
});

export function gruhaJyothiBill(units, options = {}) {
  const cfg = { ...KARNATAKA_LT1_GRUHA_JYOTHI, ...options };
  const u = Math.max(0, Number(units) || 0);
  const sanctionedKw = Math.max(0, Number(cfg.sanctionedKw) || 0);
  const entitlementUnits = Math.max(0, Number(cfg.entitlementUnits) || 0);
  const subsidyUnits = Math.min(u, entitlementUnits);
  const chargeableUnits = Math.max(0, u - entitlementUnits);
  const fixedCharges = sanctionedKw * cfg.fixedPerKw;
  const energyCharge = u * cfg.energyRate;
  const fppca = u * cfg.fppcaRate;
  const pgSurcharge = u * cfg.pgSurchargeRate;
  const tax = energyCharge * cfg.taxRate;
  const grossSubtotal = fixedCharges + energyCharge + fppca + pgSurcharge + tax;

  const subsidyBreakdown = [
    { label: "Fixed charges subsidy", units: sanctionedKw, rate: cfg.fixedPerKw, amount: round2(fixedCharges) },
    { label: "Energy subsidy", units: round2(subsidyUnits), rate: cfg.energyRate, amount: round2(subsidyUnits * cfg.energyRate) },
    { label: "FPPCA subsidy", units: round2(subsidyUnits), rate: cfg.fppcaRate, amount: round2(subsidyUnits * cfg.fppcaRate) },
    { label: "P&G surcharge subsidy", units: round2(subsidyUnits), rate: cfg.pgSurchargeRate, amount: round2(subsidyUnits * cfg.pgSurchargeRate) },
    { label: "Tax subsidy", units: round2(subsidyUnits), rate: round2(cfg.energyRate * cfg.taxRate), amount: round2(subsidyUnits * cfg.energyRate * cfg.taxRate) },
  ];
  const subsidy = subsidyBreakdown.reduce((sum, r) => sum + r.amount, 0);
  const otherAdjustment = Number(cfg.otherAdjustment) || 0;
  const billAmount = grossSubtotal - subsidy;
  const total = billAmount + otherAdjustment;
  const breakdown = [
    { label: "Fixed charges", units: sanctionedKw, rate: cfg.fixedPerKw, amount: round2(fixedCharges) },
    { label: "Energy charges", units: round2(u), rate: cfg.energyRate, amount: round2(energyCharge) },
    { label: "FPPCA", units: round2(u), rate: cfg.fppcaRate, amount: round2(fppca) },
    { label: "P&G surcharge", units: round2(u), rate: cfg.pgSurchargeRate, amount: round2(pgSurcharge) },
    { label: "Tax (9% of energy)", units: round2(u), rate: round2(cfg.energyRate * cfg.taxRate), amount: round2(tax) },
    { label: "Gruha Jyothi subsidy", units: round2(subsidyUnits), rate: null, amount: round2(-subsidy) },
  ];
  if (otherAdjustment) breakdown.push({ label: "Other adjustment", units: null, rate: null, amount: round2(otherAdjustment) });
  return {
    preset: cfg.id,
    units: round2(u),
    sanctionedKw,
    entitlementUnits,
    subsidyUnits: round2(subsidyUnits),
    chargeableUnits: round2(chargeableUnits),
    breakdown,
    subsidyBreakdown,
    energyCharge: round2(energyCharge),
    fppca: round2(fppca),
    pgSurcharge: round2(pgSurcharge),
    tax: round2(tax),
    fixedCharges: round2(fixedCharges),
    otherCharges: round2(otherAdjustment),
    grossSubtotal: round2(grossSubtotal),
    subsidy: round2(subsidy),
    billAmount: round2(billAmount),
    total: round2(total),
    payableRounded: Math.round(total),
    effectiveRate: u > 0 ? round2(total / u) : 0,
    marginalRateBeyondEntitlement: round2(cfg.energyRate + cfg.fppcaRate + cfg.pgSurchargeRate + cfg.energyRate * cfg.taxRate),
  };
}

export function gruhaJyothiMarginalRate(units, options = {}) {
  const cfg = { ...KARNATAKA_LT1_GRUHA_JYOTHI, ...options };
  return (Number(units) || 0) < cfg.entitlementUnits
    ? 0
    : round2(cfg.energyRate + cfg.fppcaRate + cfg.pgSurchargeRate + cfg.energyRate * cfg.taxRate);
}

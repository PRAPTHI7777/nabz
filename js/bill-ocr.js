// Bill OCR text parser for Indian electricity bills.
//
// Input is raw OCR text (Tesseract.js in the browser, or AWS Textract in
// the production path). Output is a set of extracted fields, each with a
// value, a confidence ("high" | "medium" | "low") and the source line it
// came from, so the UI can show the user exactly what was read and let
// them confirm or correct it before anything is applied. Nothing here
// silently trusts OCR: ambiguous fields come back low-confidence or
// missing, and manual entry always remains available.
//
// Deterministic and dependency-free so it is unit-testable in Node.

const NUM_TOKEN = /-?[0-9OoIl][0-9OoIl,]*(?:\.[0-9OoIl]{1,2})?/g;

// Convert an OCR number token ("1,28O", "l50", "3,OO4.00") to a number.
// Only characters that look like digits are mapped; anything else makes
// the token invalid rather than guessed.
export function parseOcrNumber(token) {
  if (token == null) return null;
  const cleaned = String(token)
    .replace(/[₹$]/g, "")
    .replace(/rs\.?/gi, "")
    .replace(/,/g, "")
    .replace(/[Oo]/g, "0")
    .replace(/[Il|]/g, "1")
    .trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function numbersIn(line) {
  const out = [];
  for (const match of String(line).matchAll(NUM_TOKEN)) {
    const value = parseOcrNumber(match[0]);
    if (value !== null) out.push({ value, raw: match[0], index: match.index });
  }
  return out;
}

// Normalised line for label matching: lowercase, punctuation to spaces.
// Digits are left alone; label words survive common OCR noise better
// this way ("Fixed Charges :" -> "fixed charges").
function norm(line) {
  return String(line).toLowerCase().replace(/[^a-z0-9./]+/g, " ").replace(/\s+/g, " ").trim();
}

// Find the best number on a labelled line. Bills usually print the value
// after the label, often as the last number on the line ("Fixed Charges
// 150.00"). Rates like "Rs 8.00/unit" are skipped for charge fields.
function valueOnLine(line, { preferLast = true, max = Infinity } = {}) {
  const nums = numbersIn(line).filter((n) => n.value <= max);
  if (!nums.length) return null;
  // Drop a trailing per-unit rate if a bigger charge precedes it.
  const usable = nums.filter((n) => {
    const after = line.slice(n.index + n.raw.length, n.index + n.raw.length + 8).toLowerCase();
    return !/^\s*(\/|per)\s*unit/.test(after);
  });
  const pool = usable.length ? usable : nums;
  return preferLast ? pool[pool.length - 1].value : pool[0].value;
}

// Search lines for a label pattern; returns { value, source, confidence }.
function findField(lines, patterns, opts = {}) {
  for (const { re, confidence } of patterns) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!re.test(norm(line))) continue;
      if (opts.exclude && opts.exclude.test(norm(line))) continue;
      let value = valueOnLine(line, opts);
      let source = line.trim();
      // MESCOM-style bills print some charges over two lines, e.g.
      // "Fixed Charges(Unit,Rate,Amt)" then "3.00 150.00 450.00".
      // The amount is the last number on the following line.
      if ((value === null || value <= 0) && opts.lookahead && lines[i + 1]) {
        value = valueOnLine(lines[i + 1], opts);
        source = `${line.trim()} ${lines[i + 1].trim()}`;
      }
      if (value !== null && (opts.allowNegative ? value !== 0 : value > 0)) {
        return { value, confidence, source };
      }
    }
  }
  return null;
}

function findReadingDate(lines) {
  for (const line of lines) {
    if (!/reading date/.test(norm(line))) continue;
    const m = line.match(DATE_RE) || line.match(MONTH_DATE_RE);
    if (m) return { value: m[0], confidence: "high", source: line.trim() };
  }
  return null;
}

const DATE_RE = /\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})\b/;
const MONTH_DATE_RE = /\b(\d{1,2})[\s\-](jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s\-](\d{2,4})\b/i;

function findPeriod(lines) {
  for (const line of lines) {
    const n = norm(line);
    if (!/(billing period|bill period|period from|from .* to|reading date)/.test(n)) continue;
    const dates = [...line.matchAll(new RegExp(DATE_RE, "g"))].map((m) => m[0]);
    const monthDates = [...line.matchAll(new RegExp(MONTH_DATE_RE, "gi"))].map((m) => m[0]);
    const found = dates.length >= 2 ? dates : monthDates;
    if (found.length >= 2) {
      return { value: `${found[0]} to ${found[1]}`, confidence: "medium", source: line.trim() };
    }
    if (found.length === 1 && /period/.test(n)) {
      return { value: found[0], confidence: "low", source: line.trim() };
    }
  }
  return null;
}

export function parseBillText(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const fields = {};

  // --- meter readings first: units can be derived from their difference
  fields.previousReading = findField(lines, [
    { re: /(previous|prev|last|opening) (meter )?reading/, confidence: "high" },
    { re: /\bprev rdg\b/, confidence: "high" },
    { re: /reading (previous|prev|last)/, confidence: "medium" },
  ]);
  fields.currentReading = findField(lines, [
    { re: /(current|present|latest|closing) (meter )?reading/, confidence: "high" },
    { re: /\bpres rdg\b/, confidence: "high" },
    { re: /reading (current|present|latest)/, confidence: "medium" },
  ]);
  fields.readingDate = findReadingDate(lines);
  fields.entitlementUnits = findField(lines, [
    { re: /entitlement units/, confidence: "high" },
  ], { max: 100000 });
  fields.subsidyUnits = findField(lines, [
    { re: /subsidy units/, confidence: "high" },
  ], { max: 100000 });
  fields.subsidyAmount = findField(lines, [
    { re: /gruha jyothi subsidy/, confidence: "high" },
    { re: /(total )?subsidy (amount|rs)/, confidence: "high" },
    { re: /^subsidy\b/, confidence: "medium" },
  ], { exclude: /(subsidy units|subsidy breakdown|fixed charges subsidy|energy subsidy|fppca subsidy|surcharge subsidy|tax subsidy)/ });
  fields.chargeableUnits = findField(lines, [
    { re: /chargeable units/, confidence: "high" },
  ], { max: 100000 });

  // --- units consumed. Avoid slab-table rows ("0-100 units ...") and
  // per-unit rates by requiring a consumption label.
  fields.units = findField(lines, [
    { re: /units? (consumed|billed|charged)/, confidence: "high" },
    { re: /(total|net) units/, confidence: "high" },
    { re: /consumption.*(kwh|units)/, confidence: "high" },
    { re: /(kwh|units) (consumed|used)/, confidence: "medium" },
    { re: /^units?\b/, confidence: "medium" },
  ], { exclude: /(per unit|rate|slab|subsidy units|chargeable units|entitlement units|0\s*-\s*100|101\s*-|201\s*-|301\s*-)/, max: 100000 });

  if (!fields.units && fields.previousReading && fields.currentReading) {
    const diff = fields.currentReading.value - fields.previousReading.value;
    if (diff > 0 && diff < 100000) {
      fields.units = {
        value: Math.round(diff),
        confidence: "medium",
        source: `Derived: current ${fields.currentReading.value} - previous ${fields.previousReading.value}`,
      };
    }
  }

  // --- charges
  fields.fixedCharges = findField(lines, [
    { re: /fixed charges?/, confidence: "high" },
    { re: /demand charges?/, confidence: "medium" },
  ], { lookahead: true });
  fields.energyCharges = findField(lines, [
    { re: /energy charges?/, confidence: "high" },
    { re: /(consumption|unit) charges?/, confidence: "medium" },
  ], { lookahead: true });

  const explicitOther = findField(lines, [
    { re: /other charges?/, confidence: "high" },
  ]);
  const dutyLines = [];
  let inSubsidyBreakdown = false;
  for (const line of lines) {
    const n = norm(line);
    if (/(gruha jyothi subsidy|subsidy breakdown)/.test(n)) inSubsidyBreakdown = true;
    if (inSubsidyBreakdown) continue;
    if (/(electricity duty|govt duty|government duty|tax|cess|surcharge|regulatory|fppca)/.test(n)
        && !/other charges?/.test(n)) {
      // Charge rows may carry the amount on the next line (MESCOM layout).
      let v = valueOnLine(line);
      if ((v === null || v <= 0)) {
        const idx = lines.indexOf(line);
        if (lines[idx + 1]) v = valueOnLine(lines[idx + 1]);
      }
      if (v !== null && v > 0) dutyLines.push({ value: v, source: line.trim() });
    }
  }
  const othersAdjustment = findField(lines, [
    { re: /^others?\b/, confidence: "high" },
  ], { allowNegative: true });

  // --- amount payable (the printed total)
  fields.amountPayable = findField(lines, [
    { re: /(net |total )?amount payable/, confidence: "high" },
    { re: /net payable/, confidence: "high" },
    { re: /cur demand payable/, confidence: "medium" },
    { re: /payable amount/, confidence: "high" },
    { re: /(total|net) (bill )?amount/, confidence: "medium" },
    { re: /amount due/, confidence: "medium" },
    { re: /^total\b/, confidence: "low" },
  ], { exclude: /(due date|units|consumption)/ });

  // --- other charges: explicit line wins; otherwise duty/tax lines;
  // otherwise derive payable - energy - fixed so the bill breakdown's
  // "other" bucket still reconciles with the printed total.
  if ((fields.subsidyUnits || fields.entitlementUnits || fields.subsidyAmount) && othersAdjustment) {
    // Subsidy bills reconcile as gross - subsidy + Others adjustment.
    // Summing duty/tax lines here would double-count subsidised charges.
    fields.otherCharges = { ...othersAdjustment, confidence: "high" };
  } else if (explicitOther) {
    fields.otherCharges = explicitOther;
  } else if (dutyLines.length) {
    fields.otherCharges = {
      value: Math.round(dutyLines.reduce((s, d) => s + d.value, 0) * 100) / 100,
      confidence: "medium",
      source: dutyLines.map((d) => d.source).join(" | "),
    };
  } else if (fields.amountPayable && fields.energyCharges) {
    const derived = fields.amountPayable.value - fields.energyCharges.value
      - (fields.fixedCharges?.value ?? 0);
    if (derived >= 0) {
      fields.otherCharges = {
        value: Math.round(derived * 100) / 100,
        confidence: "medium",
        source: "Derived: amount payable - energy charges - fixed charges",
      };
    }
  }

  fields.billingPeriod = findPeriod(lines);

  // Drop nulls so the UI only renders what was actually found.
  for (const key of Object.keys(fields)) if (!fields[key]) delete fields[key];

  return { fields, lineCount: lines.length };
}

// Human labels for the confirmation UI, in display order.
export const BILL_FIELD_LABELS = [
  ["units", "Billed units"],
  ["amountPayable", "Amount payable (printed total)"],
  ["fixedCharges", "Fixed charges"],
  ["energyCharges", "Energy charges"],
  ["otherCharges", "Other charges / duty / tax"],
  ["previousReading", "Previous meter reading"],
  ["currentReading", "Current meter reading"],
  ["readingDate", "Reading date"],
  ["entitlementUnits", "Entitlement units (from your bill)"],
  ["subsidyUnits", "Subsidy units (from your bill)"],
  ["subsidyAmount", "Subsidy amount (from your bill)"],
  ["chargeableUnits", "Chargeable units"],
  ["billingPeriod", "Billing period"],
];

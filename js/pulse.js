// Pulse engine — meter impulse-LED maths.
// Energy per blink = 1/impPerKwh kWh.  Power(W) = 3,600,000 / (impPerKwh × Δt_seconds).

export function wattsFromInterval(intervalSec, impPerKwh) {
  if (!(intervalSec > 0) || !(impPerKwh > 0)) return null;
  return 3600000 / (impPerKwh * intervalSec);
}

export function intervalForWatts(watts, impPerKwh) {
  if (!(watts > 0) || !(impPerKwh > 0)) return null;
  return 3600000 / (impPerKwh * watts);
}

/**
 * Detect LED blinks in brightness samples [{t: ms, brightness: 0-255}].
 * Adaptive threshold = midpoint of observed min/max; rising edges only,
 * with a refractory period so one blink is never counted twice.
 */
export function detectBlinks(samples, { refractoryMs = 120 } = {}) {
  if (!samples || samples.length < 5) return { blinks: [], threshold: null, contrast: 0 };
  const values = samples.map((s) => s.brightness);
  const min = Math.min(...values), max = Math.max(...values);
  const contrast = max - min;
  const threshold = min + contrast * 0.55;
  const blinks = [];
  let above = samples[0].brightness > threshold;
  let lastBlinkT = -Infinity;
  for (const s of samples) {
    const isAbove = s.brightness > threshold;
    if (isAbove && !above && s.t - lastBlinkT >= refractoryMs) {
      blinks.push(s.t);
      lastBlinkT = s.t;
    }
    above = isAbove;
  }
  return { blinks, threshold, contrast };
}

/**
 * Estimate watts from blink timestamps (ms). Uses the median interval so a
 * single missed/extra blink does not wreck the estimate.
 * Confidence: high = many blinks, low interval spread, good contrast.
 */
export function estimateWatts(blinkTimesMs, impPerKwh, { contrast = null } = {}) {
  if (!blinkTimesMs || blinkTimesMs.length < 2) {
    return { watts: null, confidence: "none", intervals: [], reason: "need-at-least-2-blinks" };
  }
  const intervals = [];
  for (let i = 1; i < blinkTimesMs.length; i++) {
    const dt = (blinkTimesMs[i] - blinkTimesMs[i - 1]) / 1000;
    if (dt > 0.05 && dt < 120) intervals.push(dt);
  }
  if (intervals.length === 0) return { watts: null, confidence: "none", intervals, reason: "no-valid-intervals" };
  const med = median(intervals);
  const watts = wattsFromInterval(med, impPerKwh);
  const spread = intervals.length > 1
    ? median(intervals.map((x) => Math.abs(x - med))) / med
    : 0;
  let confidence = "low";
  if (intervals.length >= 4 && spread < 0.12) confidence = "high";
  else if (intervals.length >= 2 && spread < 0.3) confidence = "medium";
  if (contrast !== null && contrast < 25 && confidence === "high") confidence = "medium";
  return {
    watts: Math.round(watts),
    confidence,
    medianIntervalSec: Math.round(med * 1000) / 1000,
    intervals: intervals.map((x) => Math.round(x * 1000) / 1000),
    spread: Math.round(spread * 1000) / 1000,
    blinkCount: blinkTimesMs.length,
  };
}

/**
 * Label a load jump (watts delta) against known appliances.
 * Returns nearest appliance within ±35% of its rated watts, else 'unknown'.
 */
export function classifyJump(deltaWatts, appliances) {
  const delta = Math.abs(deltaWatts);
  let best = null;
  for (const a of appliances) {
    const rated = Number(a.watts) || 0;
    if (rated <= 0) continue;
    const err = Math.abs(delta - rated) / rated;
    if (err <= 0.35 && (!best || err < best.err)) best = { name: a.name, ratedWatts: rated, err };
  }
  return {
    deltaWatts: Math.round(deltaWatts),
    direction: deltaWatts >= 0 ? "on" : "off",
    label: best ? best.name : "Unknown load",
    matched: Boolean(best),
    matchErrorPct: best ? Math.round(best.err * 100) : null,
  };
}

// Deterministic RNG so eval/demo signals are reproducible.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Simulate blink timestamps for a constant load.
 * jitterPct: interval noise; missRate: probability a blink is dropped.
 */
export function simulatePulseTimestamps({ watts, impPerKwh, durationSec = 20, jitterPct = 0, missRate = 0, seed = 42 }) {
  const base = intervalForWatts(watts, impPerKwh);
  if (!base) return [];
  const rand = mulberry32(seed);
  const times = [0];
  let t = 0;
  while (t < durationSec * 1000) {
    const jitter = 1 + (rand() * 2 - 1) * (jitterPct / 100);
    t += base * 1000 * jitter;
    if (t > durationSec * 1000) break;
    if (rand() >= missRate) times.push(Math.round(t));
  }
  return times;
}

/** Simulate a brightness sample stream (for blink-detector eval). */
export function simulateBrightnessSamples({ watts, impPerKwh, durationSec = 20, sampleHz = 30, noise = 6, seed = 7, baseLevel = 40, peakLevel = 220 }) {
  const blinks = simulatePulseTimestamps({ watts, impPerKwh, durationSec, seed });
  const rand = mulberry32(seed + 1);
  const samples = [];
  const step = 1000 / sampleHz;
  for (let t = 0; t <= durationSec * 1000; t += step) {
    const nearBlink = blinks.some((b) => Math.abs(b - t) < 60);
    const level = nearBlink ? peakLevel : baseLevel;
    samples.push({ t: Math.round(t), brightness: Math.max(0, Math.min(255, level + (rand() * 2 - 1) * noise)) });
  }
  return { samples, trueBlinks: blinks };
}

export function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

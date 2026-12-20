// Agent explanation layer — plain-English narration of engine outputs.
// The deterministic engines decide every number; this only explains them.

export function explain({ culprits, forecastResult, actions, drift, inference }) {
  const lines = [];
  const top = culprits?.rows?.[0];
  if (top) {
    const src = top.source === "measured" ? "measured from the meter pulse" :
      top.source === "manual" ? "from your manual entry" :
      culprits.inferredSplit ? "inferred backwards from the billed total and typical-use priors" :
      "inferred (the unexplained remainder)";
    const hours = top.hoursRange
      ? `, about ${top.hoursPerDay} h/day (plausible range ${top.hoursRange.low}–${top.hoursRange.high})` : "";
    lines.push(`Biggest culprit: ${top.name} — ${top.kwh} units (${top.sharePct}% of the bill)${hours}, ${src}, confidence ${top.confidence}.`);
  }
  if (inference?.rows?.length) {
    if (inference.status === "matched") {
      lines.push(`The bill itself only states ${inference.totalUnits} units; the appliance split is an estimate whose hours reproduce that total while staying close to typical use. Treat the ranges as the answer, not the midpoint.`);
    } else if (inference.status === "under-explained") {
      lines.push(`The selected appliances cannot explain the bill: ${inference.unexplainedRemainderUnits} units remain unexplained even at maximum plausible hours. Something unlisted is running — add it to the split estimate or measure its pulse jump.`);
    } else if (inference.status === "over-explained") {
      lines.push(`The selected appliances over-explain the bill by ${inference.overExplainedUnits} units even at minimum plausible hours; one of them probably runs less than typical.`);
    }
  }
  if (culprits && culprits.coverage < 0.6 && !culprits.inferredSplit) {
    lines.push(`Note: the listed appliances explain only ${Math.round(culprits.coverage * 100)}% of the bill. Add more appliances in the manual fallback, or measure with the camera, to raise confidence.`);
  }
  const f = forecastResult;
  if (f) {
    lines.push(`Current burn rate is ${f.burnPerDay} units/day. At this rate the cycle ends at ~${f.projectedUnits} units, a bill of ~₹${f.projectedBill.total.toLocaleString("en-IN")}.`);
    const c = f.crossing;
    if (f.tariffPreset === "karnataka-lt1-gruha-jyothi") {
      const d = f.dangerCrossing;
      if (c.status === "already-crossed") {
        lines.push(`Subsidy entitlement (${c.threshold} units) is already crossed: units beyond it are chargeable at about ₹${f.topRate}/unit on this bill model, while the entitlement subsidy still applies.`);
      } else if (c.status === "crosses-this-cycle") {
        lines.push(`Subsidy entitlement (${c.threshold} units) crosses on ${c.date}; after that, extra units are chargeable at about ₹${f.topRate}/unit on this bill model.`);
      } else if (c.status === "safe-this-cycle") {
        lines.push(`Subsidy entitlement (${c.threshold} units) will not cross this cycle if the burn rate holds.`);
      }
      if (d?.status === "already-crossed") {
        lines.push(`The user-set ${d.threshold}-unit danger target is already crossed. This target is a warning line set in the app, not a verified scheme rule.`);
      } else if (d?.status === "crosses-this-cycle") {
        lines.push(`The user-set ${d.threshold}-unit danger target crosses on ${d.date}. This target is a warning line set in the app, not a verified scheme rule.`);
      }
    } else if (c.status === "already-crossed") {
      lines.push(`The costly slab (${c.threshold} units) is already crossed. Every extra unit now costs ₹${f.topRate}.`);
    } else if (c.status === "crosses-this-cycle") {
      lines.push(`At this burn rate the costly slab (${c.threshold} units) crosses on ${c.date} — after that, every unit costs ₹${f.topRate}.`);
    } else if (c.status === "safe-this-cycle") {
      lines.push(`The costly slab (${c.threshold} units) will not cross this cycle if the burn rate holds.`);
    }
    if (f.dailyBudget !== null) {
      lines.push(f.burnPerDay > f.dailyBudget
        ? `To hit the ${f.targetUnits}-unit target, the daily budget is ${f.dailyBudget} units — you are at ${f.burnPerDay}. A cut is needed.`
        : `To hit the ${f.targetUnits}-unit target, the daily budget is ${f.dailyBudget} units — you are within budget.`);
    }
  }
  if (actions?.length) {
    const a = actions[0];
    lines.push(`Biggest lever: ${a.action} — saves ${a.unitsSaved} units, ~₹${a.rupeesSaved} this cycle.`);
  }
  if (drift?.status === "ok") {
    if (drift.verdict === "burning-faster") lines.push(`Meter readings show the actual burn is ${drift.actualBurnPerDay} units/day — ${drift.driftPct}% faster than forecast. The crossing date may move earlier.`);
    else if (drift.verdict === "burning-slower") lines.push(`Meter readings put the actual burn at ${drift.actualBurnPerDay} units/day — ${Math.abs(drift.driftPct)}% slower than forecast. Good news.`);
    else lines.push(`Meter readings match the forecast (${drift.actualBurnPerDay} units/day). The estimate is on track.`);
  }
  return lines;
}

export function pulseVerdict(estimate, jump) {
  if (!estimate || estimate.watts === null) {
    return "No pulse detected. Hold the camera steady on the meter LED and tap the LED to select it — or use the manual appliance fallback below, which always works.";
  }
  let s = `Live load ~${estimate.watts.toLocaleString("en-IN")}W (confidence: ${estimate.confidence}, ${estimate.blinkCount} blinks).`;
  if (jump && Math.abs(jump.deltaWatts) >= 150) {
    s += jump.matched
      ? ` A ${Math.abs(jump.deltaWatts)}W jump — that looks like ${jump.label} switching ${jump.direction === "on" ? "ON" : "OFF"} (match error ${jump.matchErrorPct}%).`
      : ` A ${Math.abs(jump.deltaWatts)}W jump with no matching known appliance. Add it in the manual fallback to label it.`;
  }
  return s;
}

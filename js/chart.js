// Forecast chart — fixed meaningful axis so different bills LOOK different.
// (Bug: axis auto-normalised to projected units, so every bill drew the
// same diagonal ending near the top — the graph looked static.)
export function chartGeometry({ projectedUnits, unitsSoFar, daysElapsed, daysRemaining, targetUnits = 0, threshold = 0 }) {
  const totalDays = Math.max(1, daysElapsed + daysRemaining);
  // Fixed floor of 300 units; only grows in whole 100s above that.
  const maxY = Math.max(300, Math.ceil(Math.max(projectedUnits, threshold, targetUnits) / 100) * 100);
  const X = (d) => 48 + (d / totalDays) * 520;
  const Y = (u) => 185 - (u / maxY) * 155;
  const unitsAt = (d) => d <= daysElapsed
    ? (unitsSoFar / Math.max(1, daysElapsed)) * d
    : unitsSoFar + ((projectedUnits - unitsSoFar) / Math.max(1, daysRemaining)) * (d - daysElapsed);
  const pts = [];
  for (let d = 0; d <= totalDays; d++) pts.push([X(d), Y(unitsAt(d)), unitsAt(d)]);
  const weeks = [7, 14, 21, 28, totalDays].filter((d, i, a) => d <= totalDays && a.indexOf(d) === i)
    .map((d) => ({ day: d, units: Math.round(unitsAt(d)), x: X(d), y: Y(unitsAt(d)) }));
  return { totalDays, maxY, X, Y, pts, weeks,
    endpoint: { x: X(totalDays), y: Y(projectedUnits) },
    today: { x: X(daysElapsed), y: Y(unitsSoFar) } };
}

export function chartSvg(fc, forecastState) {
  const isGruha = fc.tariffPreset === "karnataka-lt1-gruha-jyothi";
  const threshold = isGruha ? fc.dangerThreshold : (fc.crossing?.threshold ?? 0);
  const entitlement = isGruha ? fc.entitlementUnits : 0;
  const g = chartGeometry({ projectedUnits: fc.projectedUnits, unitsSoFar: forecastState.unitsSoFar,
    daysElapsed: forecastState.daysElapsed, daysRemaining: forecastState.daysRemaining,
    targetUnits: fc.targetUnits || 0, threshold: threshold || 0 });
  const { X, Y, maxY } = g;
  const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
  const grid = [];
  for (let u = 0; u <= maxY; u += 100) grid.push(
    `<line x1="48" y1="${Y(u)}" x2="568" y2="${Y(u)}" stroke="#e3ddd0" stroke-width="1"/>` +
    `<text x="42" y="${Y(u) + 4}" text-anchor="end" fill="#6f6c63" font-size="11">${u}</text>`);
  const bars = g.weeks.map((w) =>
    `<rect class="chart-bar" x="${(w.x - 13).toFixed(1)}" y="${w.y.toFixed(1)}" width="26" height="${(185 - w.y).toFixed(1)}" fill="#f0d9b5"/>` +
    `<text x="${w.x.toFixed(1)}" y="${(w.y - 6).toFixed(1)}" text-anchor="middle" fill="#92400e" font-size="11" font-weight="600">${w.units}</text>` +
    `<text x="${w.x.toFixed(1)}" y="202" text-anchor="middle" fill="#6f6c63" font-size="10">day ${w.day}</text>`).join("");
  const line = g.pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const over = threshold ? g.pts.filter((p) => p[2] >= threshold) : [];
  const overLine = over.length > 1
    ? `<polyline points="${over.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")}" fill="none" stroke="#b91c1c" stroke-width="3.5" stroke-linejoin="round"/>` : "";
  const targetLine = fc.targetUnits ? `<line x1="48" y1="${Y(fc.targetUnits)}" x2="568" y2="${Y(fc.targetUnits)}" stroke="#166534" stroke-dasharray="2 5" stroke-width="1.5"/>
    <text x="52" y="${Y(fc.targetUnits) - 6}" fill="#166534" font-size="11">your target ${fc.targetUnits} units</text>` : "";
  const threshLine = threshold ? `<line x1="48" y1="${Y(threshold)}" x2="568" y2="${Y(threshold)}" stroke="#b91c1c" stroke-dasharray="6 5" stroke-width="1.5"/>
    <text x="52" y="${Y(threshold) - 6}" fill="#b91c1c" font-size="11">${isGruha ? `danger line ${threshold} units` : `costly slab ${threshold} units (₹${fc.topRate}/unit)`}</text>` : "";
  const entLine = entitlement ? `<line x1="48" y1="${Y(entitlement)}" x2="568" y2="${Y(entitlement)}" stroke="#92400e" stroke-dasharray="3 5" stroke-width="1.5"/>
    <text x="52" y="${Y(entitlement) + 14}" fill="#92400e" font-size="11">subsidy entitlement ${entitlement} units</text>` : "";
  return `${grid.join("")}${bars}${targetLine}${threshLine}${entLine}
    <polyline class="chart-line" pathLength="100" points="${line}" fill="none" stroke="#b45309" stroke-width="3" stroke-linejoin="round"/>
    ${overLine}
    <circle cx="${g.today.x}" cy="${g.today.y}" r="4.5" fill="#1a1a18"/>
    <text x="${g.today.x + 9}" y="${g.today.y - 9}" fill="#1a1a18" font-size="11">today: ${forecastState.unitsSoFar} units</text>
    <circle cx="${g.endpoint.x}" cy="${g.endpoint.y}" r="5" fill="${threshold && fc.projectedUnits >= threshold ? "#b91c1c" : "#b45309"}"/>
    <text x="${g.endpoint.x - 6}" y="${Math.max(14, g.endpoint.y - 12)}" text-anchor="end" fill="#1a1a18" font-size="12" font-weight="700">month end: ${fc.projectedUnits} units · ${inr(fc.projectedBill.total)}</text>
    <text x="52" y="24" fill="#44423c" font-size="12">climbing at +${fc.burnPerDay} units/day</text>
    <text x="568" y="216" text-anchor="end" fill="#6f6c63" font-size="10">bars = units used by that day · axis fixed, max ${maxY} units</text>`;
}

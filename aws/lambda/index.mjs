// Nabz: Bill Ka Postmortem — AWS Lambda handler (nodejs20.x).
//
// Routes (HttpApi):
//   POST /forecast        slab forecast: projected units/bill, crossing, signal
//   POST /readings        save a meter reading (DynamoDB)
//   GET  /readings        list readings for a household (?householdId=...)
//   POST /pulse-estimate  blink timestamps + imp/kWh -> live watts + confidence
//   POST /bill-ocr        bill photo (S3 key or base64) -> Textract text lines;
//                         the client parser (js/bill-ocr.js) extracts values
//                         and the user confirms before anything is applied
// EventBridge (daily):   scan latest readings; if costly-slab crossing is
//                         within 3 days, publish an SNS alert.
//
// NOTE ON DUPLICATION: SAM packages only this lambda/ directory, so this file
// cannot import ../../js/*.js (tariff.js / forecast.js / pulse.js). The minimal
// tariff/forecast/pulse maths is therefore duplicated here, kept deliberately
// small and identical in formula to the browser engines. Deterministic code
// decides every number; no LLM is involved in any calculation.
//
// @aws-sdk/* v3 is bundled with the nodejs20.x Lambda runtime — no npm install
// or node_modules needed in the deployment package.

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  ScanCommand,
} from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { TextractClient, DetectDocumentTextCommand } from '@aws-sdk/client-textract';

const TABLE_NAME = process.env.TABLE_NAME || '';
const ALERT_TOPIC_ARN = process.env.ALERT_TOPIC_ARN || '';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});
const textract = new TextractClient({});
const PHOTOS_BUCKET = process.env.PHOTOS_BUCKET || '';

// ------------------------------------------------------------------ helpers
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
};

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', ...CORS },
    body: JSON.stringify(body),
  };
}

function parseBody(event) {
  if (!event.body) return {};
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
    return JSON.parse(raw);
  } catch {
    return null; // signals invalid JSON
  }
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// ------------------------------------------------- tariff / forecast maths
// Sample tariff (labelled sample in the app; editable by the user there).
// Slabs are cumulative upper bounds; the last slab is open-ended.
const DEFAULT_TARIFF = {
  slabs: [
    { upTo: 100, rate: 3 },
    { upTo: 200, rate: 4.5 },
    { upTo: 300, rate: 6.5 },
    { upTo: Infinity, rate: 8 },
  ],
  fixed: 150,
  other: 110,
  costlySlabThreshold: 300, // units beyond this are billed at the top rate
};

function normaliseTariff(input) {
  if (!input || typeof input !== 'object') return DEFAULT_TARIFF;
  const slabs = Array.isArray(input.slabs) && input.slabs.length
    ? input.slabs.map((s, i, arr) => ({
        upTo: i === arr.length - 1 && (s.upTo == null) ? Infinity : Number(s.upTo),
        rate: Number(s.rate),
      }))
    : DEFAULT_TARIFF.slabs;
  const valid = slabs.every(
    (s) => isFiniteNumber(s.rate) && s.rate >= 0 && (s.upTo === Infinity || (isFiniteNumber(s.upTo) && s.upTo > 0)),
  );
  if (!valid) return null;
  return {
    slabs,
    fixed: isFiniteNumber(input.fixed) ? input.fixed : DEFAULT_TARIFF.fixed,
    other: isFiniteNumber(input.other) ? input.other : DEFAULT_TARIFF.other,
    costlySlabThreshold: isFiniteNumber(input.costlySlabThreshold)
      ? input.costlySlabThreshold
      : DEFAULT_TARIFF.costlySlabThreshold,
  };
}

// Energy charge + per-slab breakdown for `units` under `tariff`.
function billForUnits(units, tariff) {
  let remaining = units;
  let lower = 0;
  let energy = 0;
  const breakdown = [];
  for (const slab of tariff.slabs) {
    if (remaining <= 0) break;
    const width = slab.upTo === Infinity ? remaining : Math.min(remaining, slab.upTo - lower);
    if (width > 0) {
      const amount = width * slab.rate;
      breakdown.push({
        from: lower,
        to: slab.upTo === Infinity ? null : slab.upTo,
        units: round2(width),
        rate: slab.rate,
        amount: round2(amount),
      });
      energy += amount;
      remaining -= width;
    }
    lower = slab.upTo;
  }
  return {
    energyCharge: round2(energy),
    fixed: tariff.fixed,
    other: tariff.other,
    total: Math.round(energy + tariff.fixed + tariff.other),
    breakdown,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// Forecast: burn rate so far -> projection, costly-slab crossing, signal.
// Sample check: 286 units / 18 days, 12 days left, target 400
//   -> projected 468.8 units, bill ₹3,010, crossing in ~0.92 days,
//      daily budget 9.5 units/day, signal RED.
function forecast({ unitsSoFar, daysElapsed, daysRemaining, targetUnits, tariff, burnPerDay: burnOverride }) {
  // Recent burn (e.g. from meter drift) wins over the cycle average when given.
  // Sample: 286 units/18 days averages 15.89/day, but recent burn is 15.23/day,
  // which is what projects 468.8 units and a ~0.92-day crossing.
  const burnPerDay = isFiniteNumber(burnOverride) && burnOverride > 0 ? burnOverride : unitsSoFar / daysElapsed;
  const projectedUnits = unitsSoFar + burnPerDay * daysRemaining;
  const bill = billForUnits(projectedUnits, tariff);
  const threshold = tariff.costlySlabThreshold;

  let crossingInDays = null;
  if (unitsSoFar >= threshold) crossingInDays = 0;
  else if (burnPerDay > 0) crossingInDays = round2((threshold - unitsSoFar) / burnPerDay);

  const dailyBudget = daysRemaining > 0
    ? round2(Math.max(0, (targetUnits - unitsSoFar) / daysRemaining))
    : 0;

  let signal = 'GREEN';
  if (projectedUnits > threshold && crossingInDays !== null && crossingInDays <= 3) signal = 'RED';
  else if (projectedUnits > threshold || projectedUnits > targetUnits) signal = 'AMBER';

  return {
    unitsSoFar,
    daysElapsed,
    daysRemaining,
    targetUnits,
    burnPerDay: round2(burnPerDay),
    projectedUnits: Math.round(projectedUnits * 10) / 10,
    projectedBill: bill,
    costlySlabThreshold: threshold,
    crossingInDays,
    crossesCostlySlab: projectedUnits > threshold,
    dailyBudgetUnits: dailyBudget,
    signal,
  };
}

// ------------------------------------------------------------ pulse maths
// Power(W) = 3,600,000 / (impPerKwh × seconds between blinks).
// Example: 2250 W at 3200 imp/kWh = 0.5 s between blinks.
function pulseEstimate({ blinkTimestampsMs, impPerKwh }) {
  const ts = [...blinkTimestampsMs].sort((a, b) => a - b);
  const intervals = [];
  for (let i = 1; i < ts.length; i++) {
    const dt = (ts[i] - ts[i - 1]) / 1000;
    if (dt > 0) intervals.push(dt);
  }
  if (!intervals.length) return null;

  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  const variance = intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / intervals.length;
  const cv = mean > 0 ? Math.sqrt(variance) / mean : 1; // coefficient of variation

  const watts = 3600000 / (impPerKwh * median);

  // Confidence: more intervals + steadier rhythm = higher. Honest, bounded.
  let confidence = 0.3 + Math.min(0.4, intervals.length * 0.05);
  if (cv < 0.05) confidence += 0.25;
  else if (cv < 0.15) confidence += 0.15;
  else if (cv > 0.4) confidence -= 0.2;
  confidence = Math.max(0.05, Math.min(0.95, round2(confidence)));

  return {
    watts: Math.round(watts),
    impPerKwh,
    blinkCount: ts.length,
    intervalCount: intervals.length,
    medianIntervalSeconds: round2(median),
    confidence,
    source: 'measured',
    note: 'Live watts from meter impulse LED blink rate. Camera lighting, LED visibility and a wrong imp/kWh value all affect accuracy — treat as measured-with-confidence, not billing-grade.',
  };
}

// ------------------------------------------------------------------- routes
async function handleForecast(event) {
  const body = parseBody(event);
  if (body === null) return json(400, { error: 'Invalid JSON body' });

  const { unitsSoFar, daysElapsed, daysRemaining } = body;
  const targetUnits = isFiniteNumber(body.targetUnits) ? body.targetUnits : 400;
  for (const [name, v] of Object.entries({ unitsSoFar, daysElapsed, daysRemaining })) {
    if (!isFiniteNumber(v) || v < 0) {
      return json(400, { error: `${name} must be a non-negative number` });
    }
  }
  if (daysElapsed === 0) return json(400, { error: 'daysElapsed must be > 0' });
  if (!isFiniteNumber(targetUnits) || targetUnits <= 0) {
    return json(400, { error: 'targetUnits must be a positive number' });
  }
  const tariff = normaliseTariff(body.tariff);
  if (!tariff) return json(400, { error: 'tariff.slabs must be [{upTo, rate}] with non-negative rates' });

  const burnPerDay = isFiniteNumber(body.burnPerDay) && body.burnPerDay > 0 ? body.burnPerDay : undefined;
  return json(200, forecast({ unitsSoFar, daysElapsed, daysRemaining, targetUnits, tariff, burnPerDay }));
}

async function handleCreateReading(event) {
  const body = parseBody(event);
  if (body === null) return json(400, { error: 'Invalid JSON body' });
  const householdId = typeof body.householdId === 'string' && body.householdId.trim()
    ? body.householdId.trim().slice(0, 128)
    : null;
  if (!householdId) return json(400, { error: 'householdId (string) is required' });
  if (!isFiniteNumber(body.readingKwh) || body.readingKwh < 0) {
    return json(400, { error: 'readingKwh must be a non-negative number' });
  }
  const takenAt = typeof body.takenAt === 'string' && !Number.isNaN(Date.parse(body.takenAt))
    ? new Date(body.takenAt).toISOString()
    : new Date().toISOString();

  const item = {
    pk: `HOUSEHOLD#${householdId}`,
    sk: `READING#${takenAt}`,
    householdId,
    readingKwh: body.readingKwh,
    takenAt,
    // Optional forecast context, stored so the daily alarm can recompute.
    ...(isFiniteNumber(body.unitsSoFar) ? { unitsSoFar: body.unitsSoFar } : {}),
    ...(isFiniteNumber(body.daysElapsed) ? { daysElapsed: body.daysElapsed } : {}),
    ...(isFiniteNumber(body.daysRemaining) ? { daysRemaining: body.daysRemaining } : {}),
    ...(isFiniteNumber(body.targetUnits) ? { targetUnits: body.targetUnits } : {}),
    ...(isFiniteNumber(body.burnPerDay) ? { burnPerDay: body.burnPerDay } : {}),
    ...(typeof body.note === 'string' ? { note: body.note.slice(0, 500) } : {}),
    createdAt: new Date().toISOString(),
  };
  await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: item }));
  return json(201, { saved: true, reading: item });
}

async function handleListReadings(event) {
  const householdId = event.queryStringParameters?.householdId;
  if (!householdId) return json(400, { error: 'householdId query parameter is required' });
  const limitRaw = Number(event.queryStringParameters?.limit);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;

  const out = await ddb.send(new QueryCommand({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
    ExpressionAttributeValues: {
      ':pk': `HOUSEHOLD#${householdId}`,
      ':prefix': 'READING#',
    },
    ScanIndexForward: false, // newest first
    Limit: limit,
  }));
  const readings = out.Items || [];

  // Drift: units/day between consecutive readings (newest first here).
  let drift = null;
  if (readings.length >= 2) {
    const [latest, previous] = readings;
    const days = (Date.parse(latest.takenAt) - Date.parse(previous.takenAt)) / 86400000;
    if (days > 0) {
      drift = {
        unitsBetween: round2(latest.readingKwh - previous.readingKwh),
        daysBetween: round2(days),
        unitsPerDay: round2((latest.readingKwh - previous.readingKwh) / days),
      };
    }
  }
  return json(200, { householdId, count: readings.length, readings, drift });
}

async function handlePulseEstimate(event) {
  const body = parseBody(event);
  if (body === null) return json(400, { error: 'Invalid JSON body' });
  const { blinkTimestampsMs, impPerKwh } = body;
  if (!Array.isArray(blinkTimestampsMs) || blinkTimestampsMs.length < 2
      || !blinkTimestampsMs.every(isFiniteNumber)) {
    return json(400, { error: 'blinkTimestampsMs must be an array of at least 2 numbers (ms)' });
  }
  if (!isFiniteNumber(impPerKwh) || impPerKwh <= 0) {
    return json(400, { error: 'impPerKwh must be a positive number (printed on the meter, e.g. 3200)' });
  }
  const estimate = pulseEstimate({ blinkTimestampsMs, impPerKwh });
  if (!estimate) return json(400, { error: 'Blink timestamps must be increasing with a positive interval' });
  return json(200, estimate);
}


// ------------------------------------------------- bill photo OCR (Textract)
// Production path for bill-photo reading. The browser app does OCR locally
// with Tesseract.js (photo never leaves the device); when the backend is
// deployed, the same confirmation UI can call this route instead: photo in
// the private S3 bucket (or small base64 image) -> Textract lines -> the
// deterministic client parser extracts fields with confidence + source.
async function handleBillOcr(event) {
  const body = parseBody(event);
  if (body === null) return json(400, { error: 'Invalid JSON body' });
  const { s3Key, imageBase64 } = body;
  let document;
  if (typeof s3Key === 'string' && s3Key) {
    if (!PHOTOS_BUCKET) return json(500, { error: 'PHOTOS_BUCKET not configured' });
    document = { S3Object: { Bucket: PHOTOS_BUCKET, Name: s3Key } };
  } else if (typeof imageBase64 === 'string' && imageBase64) {
    if (imageBase64.length > 7_000_000) {
      return json(413, { error: 'Image too large for inline OCR; upload to S3 and pass s3Key' });
    }
    document = { Bytes: Buffer.from(imageBase64, 'base64') };
  } else {
    return json(400, { error: 'Provide s3Key (photo in the private bucket) or imageBase64' });
  }
  const out = await textract.send(new DetectDocumentTextCommand({ Document: document }));
  const lines = (out.Blocks || [])
    .filter((b) => b.BlockType === 'LINE' && b.Text)
    .map((b) => b.Text);
  return json(200, {
    text: lines.join('\n'),
    lineCount: lines.length,
    note: 'Raw OCR text only. Field extraction and user confirmation happen in the client (js/bill-ocr.js); nothing is applied silently.',
  });
}

// ------------------------------------------------- EventBridge daily alarm
// Scan latest reading per household (hackathon scale; a GSI/Streams design
// would replace the scan at real scale). If the costly-slab crossing is
// within 3 days, publish one SNS alert per household at risk.
async function handleDailyAlarm() {
  if (!TABLE_NAME) return { checked: 0, alerted: 0, note: 'TABLE_NAME not set' };
  const out = await ddb.send(new ScanCommand({ TableName: TABLE_NAME, Limit: 500 }));
  const items = (out.Items || []).filter((i) => String(i.sk || '').startsWith('READING#'));

  const latestByHousehold = new Map();
  for (const item of items) {
    const prev = latestByHousehold.get(item.householdId);
    if (!prev || item.takenAt > prev.takenAt) latestByHousehold.set(item.householdId, item);
  }

  let alerted = 0;
  const results = [];
  for (const [householdId, r] of latestByHousehold) {
    if (!isFiniteNumber(r.unitsSoFar) || !isFiniteNumber(r.daysElapsed) || r.daysElapsed <= 0
        || !isFiniteNumber(r.daysRemaining)) {
      results.push({ householdId, skipped: 'missing forecast context on latest reading' });
      continue;
    }
    const f = forecast({
      unitsSoFar: r.unitsSoFar,
      daysElapsed: r.daysElapsed,
      daysRemaining: r.daysRemaining,
      targetUnits: isFiniteNumber(r.targetUnits) ? r.targetUnits : 400,
      tariff: DEFAULT_TARIFF,
      burnPerDay: isFiniteNumber(r.burnPerDay) ? r.burnPerDay : undefined,
    });
    const atRisk = f.crossingInDays !== null && f.crossingInDays <= 3 && f.crossesCostlySlab;
    results.push({ householdId, signal: f.signal, crossingInDays: f.crossingInDays, atRisk });
    if (atRisk && ALERT_TOPIC_ARN) {
      await sns.send(new PublishCommand({
        TopicArn: ALERT_TOPIC_ARN,
        Subject: 'Nabz: costly slab crossing soon',
        Message: [
          `Household ${householdId}: at the current burn of ${f.burnPerDay} units/day,`,
          `you cross the costly slab (${f.costlySlabThreshold} units) in ~${f.crossingInDays} day(s).`,
          `Projected bill: Rs ${f.projectedBill.total} for ${f.projectedUnits} units.`,
          `Daily budget to stay on target: ${f.dailyBudgetUnits} units/day.`,
          'Winter bill forensics from the meter pulse.',
        ].join('\n'),
      }));
      alerted++;
    }
  }
  return { checked: latestByHousehold.size, alerted, results };
}

// ------------------------------------------------------------------ handler
export async function handler(event) {
  try {
    // EventBridge scheduled invocation (no HTTP route attached).
    if (event?.source === 'nabz.slab-alarm' || event?.['detail-type'] === 'daily-check') {
      const result = await handleDailyAlarm();
      console.log('daily slab alarm', JSON.stringify(result));
      return result;
    }

    const method = event?.requestContext?.http?.method || event?.httpMethod || '';
    const path = event?.requestContext?.http?.path || event?.rawPath || event?.path || '';

    if (method === 'OPTIONS') return json(204, {});
    if (method === 'POST' && path.endsWith('/forecast')) return await handleForecast(event);
    if (method === 'POST' && path.endsWith('/readings')) return await handleCreateReading(event);
    if (method === 'GET' && path.endsWith('/readings')) return await handleListReadings(event);
    if (method === 'POST' && path.endsWith('/pulse-estimate')) return await handlePulseEstimate(event);
    if (method === 'POST' && path.endsWith('/bill-ocr')) return await handleBillOcr(event);

    return json(404, {
      error: 'Not found',
      routes: ['POST /forecast', 'POST /readings', 'GET /readings?householdId=...', 'POST /pulse-estimate', 'POST /bill-ocr'],
    });
  } catch (err) {
    console.error(err);
    return json(500, { error: 'Internal error', detail: String(err?.message || err) });
  }
}

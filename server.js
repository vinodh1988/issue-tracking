import { createServer } from 'node:http';
import { createHash, timingSafeEqual, randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const interval = 15 * 60 * 1000;
const stages = ['Open', 'Triaged', 'In progress'];
const outcomes = ['Solved', 'Unsolved', 'Stalled'];
const dataDir = resolve(process.env.DATA_DIR || 'data');
const store = resolve(dataDir, 'issues.json');
const secret = process.env.WEBHOOK_SECRET;
if (!secret || secret.length < 24) throw new Error('Set WEBHOOK_SECRET to a random secret of at least 24 characters.');
const username = process.env.WEBHOOK_USER || 'dynatrace';
const publicUrl = process.env.PUBLIC_BASE_URL;
const webhookPath = '/webhooks/dynatrace';
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);

function save(records) {
  writeFileSync(store + '.tmp', JSON.stringify(records), { mode: 0o600 });
  renameSync(store + '.tmp', store);
}

mkdirSync(dataDir, { recursive: true });
let issues;
try {
  issues = JSON.parse(readFileSync(store, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  const now = Date.now();
  issues = [
    ['DEMO-104', 'Checkout API latency', 'Checkout', 0],
    ['DEMO-103', 'Background job queue backlog', 'Workers', 1],
    ['DEMO-102', 'Inventory sync delays', 'Inventory', 2],
    ['DEMO-101', 'Image processing timeouts', 'Media', 3],
  ].map(([externalId, title, service, level]) => ({
    source: 'demo', externalId, title, service, createdAt: now - level * interval,
    ...(level === 3 && { outcome: 'Solved' }),
  }));
  save(issues);
}

function advance(now) {
  if (!issues.some(issue => !issue.outcome && now >= issue.createdAt + 3 * interval)) return;
  const updated = issues.map(issue =>
    !issue.outcome && now >= issue.createdAt + 3 * interval
      ? { ...issue, outcome: outcomes[randomInt(outcomes.length)] }
      : issue
  );
  save(updated);
  issues = updated;
}

function view(issue, now) {
  const level = Math.min(3, Math.floor(Math.max(0, now - issue.createdAt) / interval));
  return {
    ...issue, level: level + 1, status: level === 3 ? issue.outcome : stages[level],
    nextAt: level < 3 ? issue.createdAt + (level + 1) * interval : null,
  };
}

const digest = value => createHash('sha256').update(value).digest();
const expected = digest('Basic ' + Buffer.from(username + ':' + secret).toString('base64'));

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readPayload(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= 16_384) chunks.push(chunk);
  }
  if (size > 16_384) throw Object.assign(new Error('Payload exceeds 16 KiB.'), { status: 413 });
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); }
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  const path = new URL(req.url, 'http://localhost').pathname;
  try {
    if (req.method === 'GET' && assets.has(path)) {
      const [file, type] = assets.get(path);
      const contents = readFileSync(new URL('./public/' + file, import.meta.url));
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      return res.end(contents);
    }
    if (req.method === 'GET' && path === '/api/issues') {
      const now = Date.now();
      advance(now);
      return send(res, 200, {
        now, webhookUrl: publicUrl ? new URL(webhookPath, publicUrl).href : null, webhookPath,
        issues: issues.map(issue => view(issue, now)),
      });
    }
    if (path !== webhookPath) return send(res, 404, { error: 'Route not found.' });
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'Use POST.' });
    }
    if (!timingSafeEqual(digest(req.headers.authorization || ''), expected)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Issue Tracking webhook"');
      return send(res, 401, { error: 'Valid webhook credentials required.' });
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return send(res, 415, { error: 'Use application/json.' });
    }
    const payload = await readPayload(req);
    const externalId = typeof payload?.externalId === 'string' ? payload.externalId.trim() : '';
    const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
    const service = typeof payload?.service === 'string' ? payload.service.trim() : '';
    if (!externalId || externalId.length > 120 || !title || title.length > 200 || service.length > 100) {
      return send(res, 400, { error: 'Provide externalId (1–120 chars), title (1–200), and optional service (up to 100).' });
    }
    const now = Date.now();
    advance(now);
    const existing = issues.find(issue => issue.source === 'dynatrace' && issue.externalId === externalId);
    const input = payload.analysis;
    const parcelServices = ['carrier-adapter', 'tracking-service', 'tracking-api'];
    const evidence = service === 'Parcel tracking' && Number.isInteger(input?.failedRequests)
      && input.failedRequests > 0 && input.failedRequests <= 500
      ? { failedRequests: input.failedRequests } : {};
    const analysis = input?.source === 'davis' && typeof input.entityType === 'string'
      && /^[A-Z][A-Z0-9_]{0,49}$/.test(input.entityType)
      ? { source: 'davis', entityType: input.entityType, ...evidence,
        ...(service === 'Parcel tracking' && parcelServices.includes(input.entityName) && { entityName: input.entityName }) }
      : service === 'Parcel tracking' && input?.source === 'parcel-telemetry' && evidence.failedRequests
        ? { source: 'parcel-telemetry', ...evidence }
        : ['parcel-simulation', 'workshop-simulation'].includes(input?.source) ? { source: input.source } : null;
    if (existing) {
      const priority = { 'parcel-simulation': 1, 'workshop-simulation': 1, 'parcel-telemetry': 2, davis: 3 };
      const previous = existing.analysis;
      const improves = analysis && (!previous || priority[analysis.source] > priority[previous.source]
        || (analysis.source === previous.source &&
          ((analysis.failedRequests || 0) > (previous.failedRequests || 0) || (analysis.entityName && !previous.entityName))));
      if (improves) {
        if (previous?.failedRequests && !analysis.failedRequests) analysis.failedRequests = previous.failedRequests;
        const enriched = { ...existing, analysis };
        const updated = issues.map(issue => issue === existing ? enriched : issue);
        save(updated);
        issues = updated;
        return send(res, 200, { created: false, issue: view(enriched, now) });
      }
      return send(res, 200, { created: false, issue: view(existing, now) });
    }
    const issue = { source: 'dynatrace', externalId, title, service, createdAt: now, ...(analysis && { analysis }) };
    const updated = [issue, ...issues];
    save(updated);
    issues = updated;
    return send(res, 201, { created: true, issue: view(issue, now) });
  } catch (error) {
    if (!error.status) console.error(error);
    if (!res.destroyed) send(res, error.status || 500, { error: error.status ? error.message : 'Request failed.' });
  }
});
server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => {
  console.log('Issue Tracking ready on port ' + server.address().port);
});

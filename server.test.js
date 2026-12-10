import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('public board, persisted outcome, and authenticated idempotent webhook', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'issue-tracking-'));
  const secret = 'test-only-secret-for-local-checks';
  const child = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', WEBHOOK_SECRET: secret },
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const [output] = await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(([code]) => { throw new Error('Server exited: ' + code); }),
  ]);
  const base = 'http://127.0.0.1:' + /port (\d+)/.exec(String(output))[1];
  assert.equal((await fetch(base)).status, 200);
  const initial = await (await fetch(base + '/api/issues')).json();
  assert.deepEqual(initial.issues.map(issue => issue.level), [1, 2, 3, 4]);
  assert.equal(initial.issues[3].status, 'Solved');
  const endpoint = base + '/webhooks/dynatrace';
  const body = JSON.stringify({ externalId: 'DT-1', title: 'Test issue' });
  assert.equal((await fetch(endpoint, { method: 'POST', body })).status, 401);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Basic ' + Buffer.from('dynatrace:' + secret).toString('base64'),
  };
  const post = body => fetch(endpoint, { method: 'POST', headers, body });
  assert.equal((await post('{')).status, 400);
  assert.equal((await post(' '.repeat(16385))).status, 413);
  const response = await post(body);
  assert.equal(response.status, 201);
  const first = await response.json();
  const duplicate = await post(body);
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).issue.createdAt, first.issue.createdAt);
  const enrich = analysis => post(JSON.stringify({ ...JSON.parse(body), analysis }));
  const inferred = await (await enrich({ source: 'parcel-simulation' })).json();
  assert.equal(inferred.issue.analysis.source, 'parcel-simulation');
  const confirmed = await (await enrich({ source: 'davis', entityType: 'SERVICE', entityName: 'private' })).json();
  assert.deepEqual(confirmed.issue.analysis, { source: 'davis', entityType: 'SERVICE' });
  assert.equal(confirmed.issue.createdAt, first.issue.createdAt);
  assert.equal((await (await enrich({ source: 'parcel-simulation' })).json()).issue.analysis.source, 'davis');
  const stored = JSON.parse(await readFile(join(dir, 'issues.json'), 'utf8'));
  assert.equal(stored.filter(issue => issue.externalId === 'DT-1').length, 1);
});

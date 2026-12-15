import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { mkdtemp, mkdir, writeFile, readFile, chmod, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const home = await realpath(await mkdtemp(join(tmpdir(), 'herdr-quota-test-')));
let reply = null, failure = false, calls = 0, lastOutput = '';
mock.module('herdr', () => ({ exec: async (command, args, options) => {
  calls++;
  assert.equal(command, '/usr/bin/python3');
  assert.deepEqual(args.slice(0, 2), ['-I', '-c']);
  assert.deepEqual(options, { on: 'synthetic-host', timeout: 30000 });
  if (failure) throw new Error('secret-user@example.invalid');
  if (reply !== null) return reply;
  const run = spawnSync(command, args, { env: { ...process.env, HOME: home, PATH: join(home, 'bin') }, encoding: 'utf8', timeout: 28000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  lastOutput = run.stdout;
  return { code: run.status, stdout: run.stdout, stderr: run.stderr };
} }));
const { readQuotas } = await import('./usage-quotas.js');
const binary = join(home, '.local/bin/omp');
const fixture = join(home, 'fixture.json');
const limit = (id, amount, extra = {}) => ({ id, label: 'Weekly', amount, scope: {}, window: { id: '7d', durationMs: 604800000, resetsAt: 1900000000000 }, ...extra });
const report = (limits, extra = {}) => ({ provider: 'anthropic', fetchedAt: 1800000000000, limits, metadata: { email: 'secret-user@example.invalid', accountId: 'secret-account', projectId: 'secret-project' }, ...extra });
async function source(data, program) {
  await writeFile(fixture, JSON.stringify(data));
  await writeFile(binary, program ?? `#!/bin/sh\n[ "$*" = "usage --json --redact --no-extensions" ] || exit 1\n[ "$PWD" = "$HOME" ] || exit 1\n/bin/cat "$HOME/fixture.json"\n`);
  await chmod(binary, 0o700);
}
async function read(data, program) { await source(data, program); return readQuotas('synthetic-host'); }
try {
  await mkdir(join(home, '.local/bin'), { recursive: true });
  await mkdir(join(home, 'bin'), { recursive: true });
  const cards = await read({ reports: [
    report([limit('weekly', { usedFraction: 0.2 }), limit('opus', { used: 90, limit: 100 }, { label: 'Opus' })]),
    report([limit('weekly', { usedFraction: 0.8 }, { window: { id: '7d', resetsAt: 1900000000100 } })], { fetchedAt: 1800000000100 }),
    report([limit('weekly', { unit: 'credits', remaining: 50 })]),
  ], accountsWithoutUsage: [{ provider: 'anthropic', email: 'secret-missing@example.invalid' }, { provider: 'openai-codex', accountId: 'secret-account' }] });
  assert.deepEqual(cards, [
    { provider: 'anthropic', accounts: 4, fetchedAt: 1800000000100, windows: [
      { label: 'Weekly', fraction: 0.5, resetsAt: 1900000000100 },
      { label: 'Opus', fraction: 0.9, resetsAt: 1900000000000 },
    ] },
    { provider: 'openai-codex', accounts: 1, fetchedAt: null, windows: [] },
  ]);
  assert(!/secret|metadata|accountId|email|projectId/.test(lastOutput));
  const shared = await read({ reports: [report([
    limit('route-a', { usedFraction: 0.4 }, { scope: { sharedGroup: 'secret-pool' } }),
    limit('route-b', { usedFraction: 1 }, { scope: { sharedGroup: 'secret-pool' } }),
    limit('independent-model', { usedFraction: 0.8 }),
  ]), report([limit('route-c', { usedFraction: 0.6 }, { scope: { sharedGroup: 'secret-pool' } })])] });
  assert.equal(shared[0].accounts, 2);
  assert.deepEqual(shared[0].windows.map(w => w.fraction), [0.5, 0.8]);
  const amounts = await read({ reports: [report([
    limit('ratio', { used: 25, limit: 100, remainingFraction: 0.1 }),
    limit('percent', { unit: 'percent', used: 125, remainingFraction: 0 }),
    limit('remaining', { remainingFraction: 0.75 }),
    limit('unknown', {}),
    limit('explicit', { usedFraction: 0, used: 100, limit: 100 }),
  ])] });
  assert.deepEqual(amounts[0].windows.map(w => w.fraction), [0.25, 1.25, 0.25, null, 0]);
  const bound = await read({ reports: [report([
    limit('weekly', { usedFraction: 0.2 }),
    limit('monthly', { usedFraction: 1 }, { label: 'Monthly', window: { id: 'monthly', durationMs: 2592000000, resetsAt: 1900000001000 } }),
  ])] });
  assert.equal(bound[0].windows[0].fraction, 1);
  assert.equal(bound[0].windows[0].resetsAt, 1900000001000);
  const privacy = await read({ reports: [report([limit('secret-account', { usedFraction: 0.1 }, { label: 'secret-user@example.invalid', scope: { tier: 'secret-project' }, modelUsages: [{ modelId: 'secret-model', usedPercentage: 42 }] })], { provider: 'secret-provider' })] });
  assert.deepEqual(privacy[0], { provider: 'Other provider', accounts: 1, fetchedAt: 1800000000000, windows: [{ label: 'Quota', fraction: 0.1, resetsAt: 1900000000000 }] });
  assert(!lastOutput.includes('secret'));
  assert.deepEqual(await read({ reports: [], accountsWithoutUsage: [] }), []);
  assert.deepEqual((await read({ reports: [report([])] }))[0].windows, []);
  const ultra = await read({ reports: [report([limit('pool', { usedFraction: 0.2 })], { provider: 'google-ai-ultra' }), report([limit('pool', { usedFraction: 0.8 })], { provider: 'google-ai-ultra' })] });
  assert.deepEqual(ultra[0].windows.map(w => w.fraction), [0.2, 0.8]);
  for (const data of [null, [], { reports: 'bad' }, { reports: [report(null)] }, { reports: [report(Array(257).fill(limit('x', {})))] }]) {
    await assert.rejects(read(data), { message: 'Provider quotas unavailable' });
  }
  for (const program of [
    '#!/usr/bin/python3\nimport sys\nprint("secret-user@example.invalid", file=sys.stderr)\nsys.exit(1)\n',
    '#!/usr/bin/python3\nprint("secret invalid json")\n',
    '#!/usr/bin/python3\nprint("s" * (4 * 1024 * 1024 + 1))\n',
  ]) await assert.rejects(read({}, program), { message: 'Provider quotas unavailable' });
  await source({ reports: [] });
  await writeFile(join(home, 'bin/omp'), await readFile(binary));
  await chmod(join(home, 'bin/omp'), 0o700);
  await rm(binary);
  assert.deepEqual(await readQuotas('synthetic-host'), []);
  await rm(join(home, 'bin/omp'));
  await assert.rejects(readQuotas('synthetic-host'), { message: 'Provider quotas unavailable' });
  failure = true;
  await assert.rejects(readQuotas('synthetic-host'), { message: 'Provider quotas unavailable' });
  failure = false;
  for (const response of [{ code: 1, stdout: '[]' }, { code: 0, stdout: 'null' }, { code: 0, stdout: '[{"provider":"anthropic","accounts":1,"windows":[],"fetchedAt":-1}]' }]) {
    reply = response;
    await assert.rejects(readQuotas('synthetic-host'), { message: 'Provider quotas unavailable' });
  }
  reply = { code: 0, stdout: JSON.stringify([{ provider: 'anthropic', accounts: 1, fetchedAt: null, email: 'secret', windows: [{ label: 'Quota', fraction: null, resetsAt: null, accountId: 'secret' }] }]) };
  assert.deepEqual(await readQuotas('synthetic-host'), [{ provider: 'anthropic', accounts: 1, fetchedAt: null, windows: [{ label: 'Quota', fraction: null, resetsAt: null }] }]);
  assert(calls > 15);
  console.log('PASS: Native quotas aggregate accounts, preserve model caps, bind exhaustion, dedupe shared limits, protect identities and reject errors using isolated Python fixtures');
} finally {
  await rm(home, { recursive: true, force: true });
}

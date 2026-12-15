import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mock } from 'bun:test';

const root = await mkdtemp(join(tmpdir(), 'omp-report-test-'));
const home = join(root, 'home with spaces');
const fallback = join(root, 'bin');
const project = join(root, 'untrusted-project');
const log = join(root, 'invocation');
const fixture = join(root, 'report');
const calls = [];
let transportError = null;
let transportResult = null;
let environment = {};
mock.module('herdr', () => ({ exec: async (command, args, options) => {
  calls.push({ command, args, options });
  if (transportError) throw transportError;
  if (transportResult) return transportResult;
  const child = spawnSync('/bin/sh', args, {
    cwd: project, encoding: 'utf8', timeout: options.timeout, maxBuffer: 128 * 1024,
    env: { HOME: home, PATH: `${fallback}:/usr/bin:/bin`, FIXTURE: fixture, LOG: log, ...environment },
  });
  if (child.error) throw child.error;
  return { code: child.status, stdout: child.stdout, stderr: child.stderr };
} }));
const { readUsage } = await import('./usage-report.js');
const nativeUsage = 'Usage · fetched 8s ago\n\nAnthropic — 1 account\n  ● a*** · 2 saved resets · 1 usable now\n  Claude 5 Hour ███░ 32% · resets in 2h15m\n  capacity: 0.68× quota left\nOpenai Codex — 2 accounts\n  ○ b*** · unavailable\n  Credits: 420\n';
const nativeStats = '\n=== AI Usage Statistics ===\n\nOverall:\n  Requests: 42\n  Input Tokens: 14K\n\nBy Model (API-equivalent estimates):\n  Atlas: 42 reqs, $1.24\n\nBy Folder (API-equivalent estimates):\n  /private/customer-folder: $1.24\n\nPredictions:\n  private tail\n';
const fake = [
  '#!/bin/sh',
  'printf \'%s\\n\' "$PWD" "$NO_COLOR" "$@" > "$LOG"',
  'printf \'PRIVATE_STDERR_EMAIL@example.test\\n\' >&2',
  'cat "$FIXTURE"',
  'exit "${EXIT_CODE:-0}"',
  '',
].join('\n');

try {
  await Promise.all([mkdir(join(home, '.local/bin'), { recursive: true }), mkdir(fallback), mkdir(project)]);
  const preferredBin = join(home, '.local/bin/omp');
  await writeFile(preferredBin, fake, { mode: 0o755 });
  await writeFile(join(fallback, 'omp'), '#!/bin/sh\nexit 97\n', { mode: 0o755 });
  await writeFile(join(project, 'omp'), '#!/bin/sh\nexit 98\n', { mode: 0o755 });
  await writeFile(fixture, nativeUsage);
  assert.equal(await readUsage(null, 'usage'), nativeUsage.trimEnd());
  assert.equal(await readFile(log, 'utf8'), `${home}\n1\nusage\n--redact\n--no-extensions\n`);
  assert.equal(calls.at(-1).command, 'sh');
  assert.deepEqual(calls.at(-1).options, { on: null, timeout: 15000 });

  const hostileMachine = 'host; printf INJECTED # $(touch never)';
  assert.equal(await readUsage(hostileMachine, 'usage'), nativeUsage.trimEnd());
  assert.equal(calls.at(-1).options.on, hostileMachine);
  assert(!calls.at(-1).args.join('\n').includes(hostileMachine));
  const usageScript = calls.at(-1).args[1];

  await writeFile(fixture, nativeStats);
  const stats = await readUsage('remote', 'stats');
  assert.equal(stats, 'Overall:\n  Requests: 42\n  Input Tokens: 14K\n\nBy Model (API-equivalent estimates):\n  Atlas: 42 reqs, $1.24');
  assert(!stats.includes('customer-folder'));
  assert(!stats.includes('private tail'));
  assert.equal(await readFile(log, 'utf8'), `${home}\n1\nstats\n--summary\n`);
  assert.equal(calls.at(-1).args[1], usageScript);
  const transmitted = spawnSync('/bin/sh', calls.at(-1).args, {
    cwd: project, encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin', FIXTURE: fixture, LOG: log },
  });
  assert.equal(transmitted.status, 0);
  assert(!transmitted.stdout.includes('customer-folder'));
  assert(!transmitted.stdout.includes('private tail'));
  assert.equal(transmitted.stderr, '');

  await writeFile(fixture, '\u001b[1mOverall:\u001b[0m\n  Requests: 1\n\nUnknown future section:\n  PRIVATE\nBy Folder (API-equivalent estimates):\n  PRIVATE\n');
  assert.equal(await readUsage(null, 'stats'), 'Overall:\n  Requests: 1');
  await writeFile(fixture, 'By Folder (API-equivalent estimates):\n  PRIVATE\n');
  await assert.rejects(readUsage(null, 'stats'), Error);

  await writeFile(fixture, `\u001b[32m${nativeUsage}\u001b[0m\u001b]8;;https://private.test\u0007link\u001b]8;;\u0007\u0000\u202e`);
  const clean = await readUsage(null, 'usage');
  assert.equal(clean, `${nativeUsage}link`);
  assert(!clean.includes('PRIVATE_STDERR'));
  assert(!clean.includes('private.test'));
  await writeFile(fixture, '● 漢字 █░ crédits €\n'.repeat(500));
  const unicode = await readUsage(null, 'usage');
  assert.equal(unicode, ('● 漢字 █░ crédits €\n'.repeat(500)).trimEnd());
  assert(!unicode.includes('\ufffd'));

  await writeFile(fixture, 'x'.repeat(70000));
  await assert.rejects(readUsage(null, 'usage'), Error);
  await writeFile(fixture, '漢'.repeat(23000));
  await assert.rejects(readUsage(null, 'usage'), Error);
  await writeFile(fixture, `${nativeStats}${'  private folder\n'.repeat(5000)}`);
  await assert.rejects(readUsage(null, 'stats'), Error);
  await writeFile(fixture, '');
  await assert.rejects(readUsage(null, 'usage'), Error);

  await writeFile(fixture, nativeUsage);
  environment = { EXIT_CODE: '7' };
  await assert.rejects(readUsage(null, 'usage'), Error);
  environment = {};
  await chmod(preferredBin, 0o644);
  await writeFile(join(fallback, 'omp'), fake, { mode: 0o755 });
  assert.equal(await readUsage('fallback', 'usage'), nativeUsage.trimEnd());
  assert.equal(await readFile(log, 'utf8'), `${home}\n1\nusage\n--redact\n--no-extensions\n`);

  const count = calls.length;
  for (const [machine, mode] of [[undefined, 'usage'], ['', 'usage'], [42, 'usage'], [null, 'reset'], [null, 'usage; echo unsafe']]) {
    await assert.rejects(readUsage(machine, mode), Error);
  }
  assert.equal(calls.length, count);
  transportError = new Error('Timeout with PRIVATE /secret/path token');
  await assert.rejects(readUsage(null, 'usage'), error => error.message === 'OMP report unavailable');
  transportError = null;
  for (const result of [{ code: 2, stdout: 'PRIVATE' }, { code: 0, stdout: 'x'.repeat(65537) }, { code: 0, stdout: null }]) {
    transportResult = result;
    await assert.rejects(readUsage(null, 'usage'), error => error.message === 'OMP report unavailable');
  }
  console.log('PASS: isolated native reports, dispatch, redaction flags, privacy, safe errors, Unicode and bounds');
} finally {
  await rm(root, { recursive: true, force: true });
}

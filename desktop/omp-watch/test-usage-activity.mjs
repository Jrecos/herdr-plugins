import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'omp-activity-'));
const bin = join(home, '.local', 'bin');
mkdirSync(bin, { recursive: true });
const elsewhere = join(home, 'project');
mkdirSync(elsewhere);
let env, response;
const calls = [];
mock.module('herdr', () => ({ exec: async (command, args, options) => {
  calls.push({ command, args, options });
  assert.equal(command, '/usr/bin/python3');
  assert.deepEqual(args.slice(0, 2), ['-I', '-c']);
  assert.equal(args.length, 3, 'Only a fixed script goes to the host');
  assert.deepEqual(options, { on: 'fixture-host', timeout: 30000 });
  if (response) return response();
  const result = spawnSync(command, args, { cwd: elsewhere, env, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.error, undefined);
  assert.equal(result.stderr, '', 'No subprocess output or private error detail escapes');
  return { code: result.status, stdout: result.stdout, stderr: 'PRIVATE_STDERR' };
} }));
const { readActivity } = await import('./usage-activity.js');
const read = () => readActivity('fixture-host');
const reset = extra => { env = { HOME: home, PATH: bin, TZ: 'America/Los_Angeles', ...extra }; response = null; };
const python = (script, args = []) => {
  const result = spawnSync('/usr/bin/python3', ['-I', '-c', script, ...args], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const now = Date.now();
const localDay = timestamp => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: env.TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(timestamp);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
};
const midnightUtc = new Date(now).setUTCHours(0, 30, 0, 0);
const rows = [[midnightUtc, 1.5], [midnightUtc + 1000, 0], [now - 370 * 86400000, 2], [now - 372 * 86400000, 99]];
function database(relative, entries = rows) {
  const path = join(home, relative, 'stats.db');
  mkdirSync(join(home, relative), { recursive: true });
  python(`import sqlite3,sys,json
with sqlite3.connect(sys.argv[1]) as db:
 db.execute('CREATE TABLE messages(timestamp INTEGER, cost_total REAL, message TEXT)')
 db.executemany('INSERT INTO messages VALUES(?,?,?)', [(t,c,'PRIVATE_MESSAGE') for t,c in json.loads(sys.argv[2])])
`, [path, JSON.stringify(entries)]);
  return path;
}
const install = (directory = bin) => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'omp'), `#!/usr/bin/python3
import os,sys,json,sqlite3
with open(os.path.join(os.environ['HOME'],'sync-call.json'),'w') as f:
 json.dump({'args':sys.argv[1:],'cwd':os.getcwd()},f)
print('PRIVATE_SYNC_STDOUT')
print('PRIVATE_SYNC_STDERR',file=sys.stderr)
if os.environ.get('STUB_INSERT'):
 with sqlite3.connect(os.environ['STUB_INSERT']) as db:
  db.execute('INSERT INTO messages VALUES(?,?,?)',(${now},3,'PRIVATE_SYNC_MESSAGE'))
sys.exit(int(os.environ.get('STUB_EXIT','0')))
`, { mode: 0o755 });
};
const unavailable = async () => assert.rejects(read(), { message: 'Native OMP activity unavailable on this host.' });
try {
  reset();
  await unavailable();
  assert(!existsSync(join(home, '.omp')), 'Missing cache is never created by the SQL reader');
  const path = database('.omp');
  const before = readFileSync(path);
  let data = await read();
  assert.equal(data.cached, true);
  assert.equal(data.today, localDay(now));
  assert.deepEqual(data.days, [
    { day: localDay(now - 370 * 86400000), cost: 2, requests: 1 },
    { day: localDay(midnightUtc), cost: 1.5, requests: 2 },
  ]);
  assert.deepEqual(readFileSync(path), before, 'Read-only SQL does not modify the database');
  assert(!JSON.stringify(data).includes('PRIVATE'));

  install();
  reset({ STUB_INSERT: path });
  data = await read();
  assert.equal(data.cached, false);
  assert.equal(data.days.reduce((sum, day) => sum + day.requests, 0), 4, 'Official sync runs before the SQL read');
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'sync-call.json'), 'utf8')),
    { args: ['stats', '--summary'], cwd: realpathSync(home) });
  reset({ STUB_EXIT: '7' });
  assert.equal((await read()).cached, true, 'Failed sync keeps a usable stored cache with an explicit marker');
  rmSync(join(bin, 'omp'));
  const pathBin = join(home, 'path-bin');
  install(pathBin);
  reset({ PATH: pathBin });
  assert.equal((await read()).cached, false, 'PATH is used if the home binary is unavailable');
  install();
  reset({ PATH: pathBin, STUB_EXIT: '2' });
  assert.equal((await read()).cached, true, 'A failing home binary does not switch to a different PATH installation');

  reset({ PI_CONFIG_DIR: '.custom' });
  database('.custom', [[now, 10]]);
  assert.equal((await read()).days[0].cost, 10);
  reset({ PI_CONFIG_DIR: '/absolute-looking' });
  database('absolute-looking', [[now, 11]]);
  assert.equal((await read()).days[0].cost, 11, 'PI_CONFIG_DIR follows Node path.join semantics');

  database('.omp/profiles/work', [[now, 20]]);
  reset({ OMP_PROFILE: ' work ', PI_PROFILE: 'other' });
  assert.equal((await read()).days[0].cost, 20);
  reset({ PI_PROFILE: 'work' });
  assert.equal((await read()).days[0].cost, 20);
  reset({ OMP_PROFILE: '', PI_PROFILE: 'work' });
  assert.equal((await read()).days.reduce((sum, day) => sum + day.cost, 0), 6.5, 'Explicit empty OMP_PROFILE wins');
  reset({ OMP_PROFILE: 'missing' });
  await unavailable();
  assert(!existsSync(join(home, '.omp/profiles/missing')), 'Missing profile never falls back to the default');
  for (const profile of ['../work', '..', 'CON', 'nul.txt', 'work.', 'Upper', 'x'.repeat(65)]) {
    reset({ OMP_PROFILE: profile });
    rmSync(join(home, 'sync-call.json'), { force: true });
    await unavailable();
    assert(!existsSync(join(home, 'sync-call.json')), 'Invalid profile is refused before invoking OMP');
  }

  const xdg = join(home, 'xdg');
  reset({ XDG_DATA_HOME: xdg });
  assert.equal((await read()).days.reduce((sum, day) => sum + day.cost, 0), 6.5, 'Unmigrated XDG does not redirect');
  database('xdg/omp', [[now, 30]]);
  assert.equal((await read()).days[0].cost, 30);
  reset({ XDG_DATA_HOME: xdg, OMP_PROFILE: 'work' });
  assert.equal((await read()).days[0].cost, 20, 'Base XDG migration cannot redirect a named profile');
  database('xdg/omp/profiles/work', [[now, 40]]);
  assert.equal((await read()).days[0].cost, 40);
  reset({ XDG_DATA_HOME: xdg, PI_CODING_AGENT_DIR: '/custom-agent' });
  assert.equal((await read()).days.reduce((sum, day) => sum + day.cost, 0), 6.5, 'Custom agent disables default XDG redirection');
  reset({ XDG_DATA_HOME: xdg, PI_CODING_AGENT_DIR: '/custom-agent', OMP_PROFILE: 'work' });
  assert.equal((await read()).days[0].cost, 40, 'Named profile ignores custom agent override');
  reset({ XDG_DATA_HOME: xdg, PI_CODING_AGENT_DIR: join(home, '.omp/profiles/work/agent'), PI_PROFILE: 'work', OMP_PROFILE: '' });
  assert.equal((await read()).days[0].cost, 30, 'Inherited profile agent override is ignored for explicit default');
  rmSync(join(home, 'xdg/omp/stats.db'));
  reset({ XDG_DATA_HOME: xdg });
  await unavailable();
  assert(!existsSync(join(home, 'xdg/omp/stats.db')), 'Migrated but missing XDG DB cannot fall back or create one');

  reset();
  for (const [relative, setting] of [
    ['.env', 'OMP_PROFILE=work'], ['.env.local', 'XDG_DATA_HOME=/another-root'],
    ['.env.development', 'PI_CONFIG_DIR=.custom'], ['.omp/.env', 'export XDG_DATA_HOME=/another-root'],
    ['.omp/agent/.env', 'PI_CODING_AGENT_DIR=/another-agent'],
  ]) {
    const envFile = join(home, relative);
    mkdirSync(join(envFile, '..'), { recursive: true });
    writeFileSync(envFile, setting + '\n');
    await unavailable();
    rmSync(envFile);
  }
  writeFileSync(join(home, '.env'), 'UNRELATED_SECRET=PRIVATE_VALUE\n');
  assert.equal((await read()).cached, false, 'Unrelated dotenv settings do not block native activity');
  rmSync(join(home, '.env'));
  reset({ PI_CONFIG_DIR: '.empty' });
  database('.empty', []);
  assert.deepEqual((await read()).days, [], 'A real empty database is distinguishable from unavailable');
  reset({ PI_CONFIG_DIR: '.bad' });
  mkdirSync(join(home, '.bad'));
  writeFileSync(join(home, '.bad/stats.db'), 'PRIVATE_CORRUPT_DATABASE');
  await unavailable();
  reset({ PI_CONFIG_DIR: '.wal' });
  const wal = database('.wal', [[now, 44]]);
  const writer = spawn('/usr/bin/python3', ['-I', '-c', `
import sqlite3,sys
db=sqlite3.connect(sys.argv[1])
db.execute('PRAGMA journal_mode=WAL')
db.execute('UPDATE messages SET cost_total=45')
db.commit()
db.execute('UPDATE messages SET cost_total=999')
print('ready',flush=True)
sys.stdin.read()
db.rollback()
db.close()
`, wal], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(writer, 'exit');
  try {
    await once(writer.stdout, 'data');
    assert.equal((await read()).days[0].cost, 45, 'Read-only reader sees committed WAL data without waiting for a writer');
  } finally {
    writer.stdin.end();
    assert.deepEqual(await exited, [0, null]);
  }
  reset({ PI_CONFIG_DIR: '.negative' });
  database('.negative', [[now, -1]]);
  await unavailable();

  const valid = { today: '2026-12-14', days: [{ day: '2026-12-13', cost: 0, requests: 0 }], cached: false };
  const fake = value => { response = () => ({ code: 0, stdout: JSON.stringify(value), stderr: 'PRIVATE' }); };
  fake({ ...valid, private: 'PRIVATE', days: [{ ...valid.days[0], message: 'PRIVATE' }] });
  assert.deepEqual(await read(), valid, 'Only the public aggregate shape is returned');
  for (const bad of [null, {}, { ...valid, today: '2026-02-30' }, { ...valid, cached: 'false' },
    { ...valid, days: Array(374).fill(valid.days[0]) }, { ...valid, days: [valid.days[0], valid.days[0]] },
    ...[{ cost: -1 }, { cost: '1' }, { requests: 1.5 }, { requests: Number.MAX_SAFE_INTEGER + 1 }, { day: 'private' }]
      .map(change => ({ ...valid, days: [{ ...valid.days[0], ...change }] }))]) {
    fake(bad); await unavailable();
  }
  response = () => null;
  await unavailable();
  response = () => ({ code: 7, stdout: JSON.stringify(valid), stderr: 'PRIVATE_ERROR' });
  await unavailable();
  for (const stdout of ['PRIVATE_NOT_JSON', ' '.repeat(65537)]) {
    response = () => ({ code: 0, stdout, stderr: 'PRIVATE' });
    await unavailable();
  }
  response = () => { throw new Error('PRIVATE_TRANSPORT_ERROR'); };
  await unavailable();
  reset();
  writeFileSync(join(bin, 'omp'), '#!/nonexistent-interpreter\n', { mode: 0o755 });
  assert.equal((await read()).cached, true, 'An unlaunchable installed OMP retains cached aggregates');
  console.log('PASS: native activity sync, read-only aggregates, local days, profile/XDG isolation and sanitized boundaries');
} finally {
  rmSync(home, { recursive: true, force: true });
}

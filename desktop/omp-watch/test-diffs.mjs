import assert from 'node:assert/strict';
import { mock, spyOn } from 'bun:test';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function element() {
  const node = { nodes: [], color: null, id: null };
  const proxy = new Proxy(node, { get(target, name) {
    if (name in target) return target[name];
    return value => {
      if (name === 'child') target.nodes.push(value);
      if (name === 'children') target.nodes.push(...value);
      if (name === 'text_color') target.color = value;
      return proxy;
    };
  } });
  return proxy;
}
mock.module('gpui-kit', () => ({ div: element }));
mock.module('gpui-base', () => ({ h_flex: element }));
const commands = [];
let execute;
mock.module('herdr', () => ({ exec: async (command, args, options) => {
  commands.push({ command, args, options });
  return execute(command, args, options);
} }));
const { initDiffs, diffs, tickDiffs } = await import('./diffs.js');
const texts = node => typeof node === 'string' ? [node] : (node?.nodes ?? []).flatMap(texts);
const labels = rows => rows.flatMap(texts).join('\n');
const find = (rows, id) => {
  for (const node of rows) {
    if (node?.id === id) return node;
    const nested = find(node?.nodes ?? [], id);
    if (nested) return nested;
  }
};
const clock = spyOn(Date, 'now').mockReturnValue(1700000000000);
const pending = [];
const cx = { notify() {}, spawn(fn) { pending.push(Promise.resolve().then(() => fn(cx))); } };
async function settle() { while (pending.length) await Promise.all(pending.splice(0)); }
const fixture = mkdtempSync(join(tmpdir(), 'omp-watch-diffs-'));
const run = (args, cwd = fixture) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
function makeUI(cwd = fixture, machine = null) {
  return { state: initDiffs(), t: { done: '#0f0', blocked: '#f00', muted: '#999', accent: '#0ff' },
    selected: { address: machine ? `${machine}/t1` : 't1', machine, cwd, feed: '/feed', omp: true,
      snapshot: { session: 'session-one', project: { repo: 'opaque-repo', tree: 'opaque-tree', prefix: '' }, calls: [
        { state: 'ok', tool: 'edit', paths: ['working.txt'], worker: 'Editor' },
        { state: 'ok', tool: 'write', paths: ['working.txt'], worker: 'Writer' },
        { state: 'error', tool: 'edit', paths: ['working.txt'], worker: 'Failed' },
        { state: 'ok', tool: 'edit', paths: ['working.txt'], worker: 'Isolated', project: {tree: 'elsewhere'} },
        { state: 'ok', tool: 'read', paths: ['working.txt'], worker: 'Reader' },
        { state: 'ok', tool: 'edit', file: 'working.txt', worker: 'BasenameOnly' },
      ] } },
    text: label => element().child(label),
    button: (id, label, action) => Object.assign(element().child(label), { id, action }),
  };
}
async function enable(ui) {
  find(diffs(ui), 'diffs-enable').action(cx);
  await settle();
  return diffs(ui);
}
async function refresh(ui) {
  find(diffs(ui), 'diffs-refresh').action(cx);
  await settle();
  return diffs(ui);
}
async function open(ui, path, staged = false) {
  const rows = diffs(ui);
  const row = rows.find(row => texts(row).some(text => text.includes(` · ${path}`)) && row.nodes?.some(node => node.id?.startsWith(staged ? 'diffs-staged-' : 'diffs-working-')));
  assert(row, `Missing comparison button for ${path}`);
  row.nodes.find(node => node.id?.startsWith(staged ? 'diffs-staged-' : 'diffs-working-')).action(cx);
  await settle();
  return diffs(ui);
}
try {
  run(['init', '-q']);
  run(['config', 'user.name', 'Fixture']); run(['config', 'user.email', 'fixture@example.invalid']);
  for (const name of ['working.txt', 'staged.txt', 'old.txt', '.env', ':(glob)*']) writeFileSync(join(fixture, name), 'original\n');
  writeFileSync(join(fixture, 'binary.dat'), Buffer.from([0, 1, 2]));
  mkdirSync(join(fixture, 'sub')); writeFileSync(join(fixture, 'sub', 'inside.txt'), 'original\n');
  run(['add', '.']); run(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']);
  writeFileSync(join(fixture, 'working.txt'), 'changed working\n');
  writeFileSync(join(fixture, 'staged.txt'), 'changed staged\n'); run(['add', 'staged.txt']);
  writeFileSync(join(fixture, 'binary.dat'), Buffer.from([0, 3, 4]));
  writeFileSync(join(fixture, '.env'), 'DO_NOT_SHOW_SECRET\n');
  writeFileSync(join(fixture, 'untracked.txt'), 'untracked content must not display\n');
  mkdirSync(join(fixture, 'untracked-dir')); writeFileSync(join(fixture, 'untracked-dir', 'file'), 'private\n');
  run(['mv', 'old.txt', 'new.txt']);
  run(['config', 'diff.external', 'this-program-must-never-run']);
  run(['config', 'diff.unsafe.textconv', 'this-program-must-never-run']);
  writeFileSync(join(fixture, '.gitattributes'), 'working.txt diff=unsafe\n');
  writeFileSync(join(fixture, ':(glob)*'), 'literal path change\n');
  execute = (command, args, options) => {
    assert.equal(command, 'env');
    assert.equal(options.timeout, 5000);
    const result = spawnSync(command, args, { cwd: options.cwd, encoding: 'utf8' });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const realExecute = execute;
  const ui = makeUI();
  diffs(ui); tickDiffs(ui, cx); await settle();
  assert.equal(commands.length, 0, 'Render and timer must not access Git before opt-in');
  let shown = labels(await enable(ui));
  assert(shown.includes('M  · staged.txt'));
  assert(shown.includes(' M · working.txt'));
  assert(shown.includes('Untracked. Metadata only.'));
  assert(shown.includes('untracked-dir/'));
  assert(shown.includes('Rename/copy metadata only.'));
  assert(shown.includes('new.txt ← old.txt'));
  assert(shown.includes('Sensitive path hidden.'));
  assert(!shown.includes('.env')); assert(!shown.includes('DO_NOT_SHOW_SECRET'));
  assert(shown.includes('Observed touches · Editor, Writer'));
  assert(!shown.includes('Failed')); assert(!shown.includes('Reader')); assert(!shown.includes('BasenameOnly'));
  assert(!shown.includes('Isolated'));
  ui.state.last = -Infinity;
  tickDiffs(ui, cx);
  let rows = await open(ui, 'working.txt'); shown = labels(rows);
  assert(shown.includes('+changed working')); assert(!shown.includes('+changed staged'));
  assert(rows.some(row => row.color === '#0f0' && texts(row).includes('+changed working')));
  assert(rows.some(row => row.color === '#f00' && texts(row).includes('-original')));
  shown = labels(await open(ui, 'staged.txt', true)); assert(shown.includes('+changed staged'));
  shown = labels(await open(ui, 'binary.dat')); assert(shown.includes('Binary change. Contents not displayed.'));
  shown = labels(await open(ui, ':(glob)*')); assert(shown.includes('+literal path change'));
  assert(!shown.includes('+changed working'), 'A literal magic-looking filename must not expand to other paths');
  writeFileSync(join(fixture, 'working.txt'), `${'large line\n'.repeat(250)}`);
  shown = labels(await open(ui, 'working.txt')); assert(shown.includes('Diff truncated.')); assert(shown.length < 14000);
  writeFileSync(join(fixture, 'working.txt'), 'x'.repeat(49000));
  shown = labels(await open(ui, 'working.txt')); assert(shown.includes('Git output exceeded the safe limit.'));
  writeFileSync(join(fixture, 'working.txt'), 'changed working\n');
  const count = commands.length; tickDiffs(ui, cx); await settle(); assert.equal(commands.length, count, 'Polling is throttled');
  ui.state.active = false; ui.state.last = -Infinity; tickDiffs(ui, cx); await settle(); assert.equal(commands.length, count, 'Hidden view does not poll');
  ui.state.active = true;
  ui.selected.snapshot.project.prefix = 'wrong';
  assert(!labels(diffs(ui)).includes('Observed touches · Editor'));
  assert(labels(diffs(ui)).includes('Worker touches unavailable.'));
  ui.selected.snapshot.project.prefix = '';

  const remote = makeUI(fixture, 'dev'); await enable(remote);
  assert(commands.slice(-2).every(call => call.options.on === 'dev' && call.options.cwd === fixture));
  const sub = makeUI(join(fixture, 'sub'));
  sub.selected.snapshot.project.prefix = 'sub';
  writeFileSync(join(fixture, 'sub', 'inside.txt'), 'sub change\n');
  sub.selected.snapshot.calls = [{ tool: 'write', state: 'ok', worker: 'Subwriter', paths: ['sub/inside.txt'] }];
  shown = labels(await enable(sub));
  assert(shown.includes('sub/inside.txt')); assert(!shown.includes('working.txt')); assert(shown.includes('Observed touches · Subwriter'));
  assert(labels(await open(sub, 'sub/inside.txt')).includes('+sub change'));

  let release;
  execute = () => new Promise(resolve => { release = resolve; });
  ui.state.last = -Infinity;
  tickDiffs(ui, cx); await Promise.resolve();
  const during = commands.length; tickDiffs(ui, cx); await Promise.resolve(); assert.equal(commands.length, during, 'No overlapping poll');
  ui.selected = { ...ui.selected, machine: 'other', snapshot: { ...ui.selected.snapshot, session: 'other-session' } };
  diffs(ui);
  release({ code: 0, stdout: `${fixture}\n`, stderr: '' }); await settle();
  shown = labels(diffs(ui)); assert(shown.includes('Enable checkout status')); assert(!shown.includes('working.txt'));
  execute = realExecute;

  run(['config', 'filter.unsafe.clean', 'this-program-must-never-run']);
  const filtered = makeUI();
  const beforeFilter = commands.length;
  shown = labels(await enable(filtered));
  assert(shown.includes('Checkout has content filters. Git reading is disabled.'));
  assert(!commands.slice(beforeFilter).some(call => call.args.includes('status') || call.args.includes('diff')),
    'Filter checkouts must be rejected before a command that can run clean filters');
  run(['config', '--remove-section', 'filter.unsafe']);

  run(['config', 'uploadpack.allowFilter', 'true']);
  const partial = join(fixture, 'partial');
  run(['clone', '-q', '--no-checkout', '--no-local', '--filter=blob:none', fixture, partial]);
  run(['read-tree', 'HEAD'], partial);
  const missing = () => run(['rev-list', '--objects', '--missing=print', 'HEAD'], partial).split('\n').filter(line => line.startsWith('?'));
  const before = missing();
  assert(before.length > 0);
  const offline = makeUI(partial);
  await enable(offline);
  assert(labels(await open(offline, 'working.txt')).includes('Git unavailable or checkout unsupported.'));
  assert.deepEqual(missing(), before, 'Inspecting an incomplete checkout must not fetch missing objects');

  const staleEnable = makeUI();
  const oldEnable = find(diffs(staleEnable), 'diffs-enable');
  staleEnable.selected = { ...staleEnable.selected, cwd: join(fixture, 'sub') };
  diffs(staleEnable);
  const beforeEnable = commands.length;
  oldEnable.action(cx); await settle();
  assert.equal(commands.length, beforeEnable, 'A previous checkout button cannot consent to another checkout');

  const unsupported = makeUI();
  execute = (_command, args) => args.includes('rev-parse') ? { code: 0, stdout: '\n' }
    : args.includes('config') ? { code: 1, stdout: '' } : { code: 0, stdout: ' M bad\npath\0 M good.js\0 M .envrc\0 M prod.env\0 M api-token.txt\0' };
  shown = labels(await enable(unsupported));
  assert(shown.includes('Unsupported filename hidden.') && shown.includes('good.js'));
  assert(!/envrc|prod\.env|api-token/.test(shown));
  execute = (_command, args) => args.includes('rev-parse') ? { code: 0, stdout: '\n' }
    : args.includes('config') ? { code: 1, stdout: '' } : { code: 0, stdout: 'UU conflict.txt\0 M :(glob)*\0' };
  shown = labels(await refresh(unsupported)); assert(shown.includes('Conflict. Inline diff unavailable.'));
  assert(shown.includes(':(glob)*'), 'Literal path names are displayed without evaluating pathspecs');
  execute = (_command, args) => args.includes('rev-parse') ? { code: 0, stdout: '\n' }
    : args.includes('config') ? { code: 1, stdout: '' } : { code: 0, stdout: ' M incomplete' };
  assert(labels(await refresh(unsupported)).includes('Incomplete Git status.'));
  execute = (_command, args) => args.includes('rev-parse') ? { code: 0, stdout: '\n' }
    : args.includes('config') ? { code: 1, stdout: '' } : { code: 0, stdout: 'x'.repeat(65537) };
  assert(labels(await refresh(unsupported)).includes('Git output exceeded the safe limit.'));
  execute = (_command, args) => args.includes('rev-parse') ? { code: 0, stdout: '/not-this-checkout\n' }
    : { code: 1, stdout: '' };
  assert(labels(await refresh(unsupported)).includes('Unsupported checkout folder.'));
  execute = () => ({ code: 128, stdout: '', stderr: 'private stderr must not render' });
  shown = labels(await refresh(unsupported)); assert(shown.includes('Git unavailable or checkout unsupported.')); assert(!shown.includes('private stderr'));
  assert(commands.every(call => call.command === 'env' && call.args.includes('git') && call.args.includes('--literal-pathspecs') && call.args.includes('--no-optional-locks')));
  console.log('PASS: opt-in, real staged/working diffs, attribution, bounded output, secret paths, remote routing, hidden/throttled polls and stale response isolation');
} finally { clock.mockRestore(); rmSync(fixture, { recursive: true, force: true }); }

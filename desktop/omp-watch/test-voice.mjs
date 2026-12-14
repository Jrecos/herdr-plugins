import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { mkdtempSync, writeFileSync, symlinkSync, chmodSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function element() {
  const node = { children: [] };
  const proxy = new Proxy(node, { get(target, key) {
    if (key === 'node') return node;
    return value => { if (key === 'child') node.children.push(value); if (key === 'children') node.children.push(...value); return proxy; };
  } });
  return proxy;
}
mock.module('gpui-kit', () => ({ div: element }));
mock.module('gpui-base', () => ({ h_flex: element, Textarea: { new: input => element().child({ input }) },
  TextareaState: { new() {
    let value = '', change;
    return { released: false, focuses: 0, value() { assert(!this.released); return value; },
      set_value(next) { assert(!this.released); value = next; }, on(_, handler) { change = handler; },
      type(next) { this.set_value(next); change({}, { notify() {} }); },
      focus() { this.focuses++; }, release() { this.released = true; } };
  } } }));
let live = [], readHook = async () => {}, execHook = async () => {}, writeHook = async () => {};
let rowsHook = () => ({ total: 3, rows: [{ cells: [{ text: 'A sample response.' }], wrapped: false }] });
const feeds = new Map(), reads = [], executions = [], writes = [], copied = [], opened = [];
mock.module('herdr', () => ({
  terminals: () => live, home: () => '/home/demo',
  async readTextFile(path, opts) { reads.push([path, opts]); await readHook(); return feeds.get(path) ?? null; },
  terminalRows: (...args) => rowsHook(...args),
  async exec(command, argv, options) {
    executions.push({ command, argv, options });
    const result = await execHook(argv[3]);
    return result ?? { code: 0, stdout: argv[3] === 'create' ? '"/tmp/omp-watch-voice-fixture"' : '', stderr: '' };
  },
  async writeTextFile(path, text, expected) { writes.push({ path, text, expected }); await writeHook(); },
}));
const { initVoice, voice } = await import('./voice.js');
const originalNow = Date.now;
Date.now = () => 100000;
const feed = '/home/demo/.cache/herdr-omp/t1-11111111-1111-4111-8111-111111111111.json';
const selected = { machine: 'lab', address: 'lab/t1', cwd: '/workspace/demo', omp: true, feed,
  snapshot: { session: 'fixture-session', updated: 100000 } };
const terminal = () => ({ address: selected.address, cwd: selected.cwd, state: 'live', program: { key: 'omp' }, labels: { 'omp.watch': selected.feed } });
const publish = (patch = {}) => feeds.set(feed, JSON.stringify({ version: 1, terminal: 't1', session: 'fixture-session', updated: 100000, workers: [], events: [], ...patch }));
const buttons = new Map();
let state, ui, pending;
const context = () => ({ notify() {}, write_to_clipboard: text => copied.push(text), spawn(fn) { pending = Promise.resolve().then(() => fn(context())); } });
function reset() {
  state = initVoice();
  ui = { state, selected, t: { muted: '#aaa', working: '#bbb', accent: '#ccc' },
    text: text => element().child(text), peek: address => opened.push(address),
    button(id, label, action) { buttons.set(id, action); return element().child(label); } };
  live = [terminal()]; publish(); readHook = async () => {}; execHook = async () => {}; writeHook = async () => {};
  render();
}
function render() { buttons.clear(); return voice(ui); }
function click(id) { assert(buttons.has(id), id); pending = undefined; buttons.get(id)(context()); return pending; }
function review(text = 'A sample reviewed draft.\nSecond line.') { state.input.type(text); click('voice-review'); render(); }
function labels(rows) { return rows.flatMap(function flatten(row) { return typeof row === 'string' ? [row] : (row?.node?.children ?? []).flatMap(flatten); }); }
try {
  reset();
  assert.equal(reads.length + executions.length + writes.length, 0, 'render does no I/O');
  assert(labels(render()).some(text => text.includes('Dictation shortcut')));
  click('voice-focus'); assert.equal(state.input.focuses, 1);
  click('voice-copy'); assert.equal(copied.length, 0);
  review();
  await click('voice-copy');
  assert.deepEqual(copied, ['A sample reviewed draft.\nSecond line.']);
  assert.deepEqual(opened, ['lab/t1']);
  assert.deepEqual(reads.at(-1), [feed, { on: 'lab' }]);
  state.input.type('Edited'); assert.equal(state.reviewed, null);
  for (const invalid of ['', 'x'.repeat(1201), 'hidden\u0000text', 'hidden\u202etext', 'escape\u001b[31m']) {
    review(invalid); assert.equal(state.reviewed, null);
    await click('voice-copy');
  }
  const copies = copied.length;
  for (const replacement of [
    { cwd: '/workspace/recycled' }, { state: 'dead' }, { report: { app: 'other' } },
    { labels: {} }, { program: { key: 'shell' } },
  ]) {
    review(); live = [{ ...terminal(), ...replacement }];
    await click('voice-copy'); assert.equal(copied.length, copies);
  }
  live = [terminal()];
  for (const data of [null, '{bad json', JSON.stringify({ version: 1 }), JSON.stringify({ version: 1, terminal: 't1', session: 'other', updated: 100000, workers: [], events: [] })]) {
    feeds.set(feed, data); review(); await click('voice-copy'); assert.equal(copied.length, copies);
  }
  publish();
  for (const change of [
    () => { state.active = false; },
    () => { ui.selected = { ...selected, cwd: '/workspace/other' }; },
    () => { state.input.type('Changed while checking'); },
    () => { live = [{ ...terminal(), report: { app: 'other' } }]; },
  ]) {
    reset(); review(); readHook = async () => { await Promise.resolve(); change(); };
    await click('voice-copy'); assert.equal(copied.length, copies);
  }
  reset(); review(); readHook = async () => { throw new Error('offline'); };
  await click('voice-copy'); assert.match(state.notice, /unavailable/);
  reset(); ui.selected = { ...selected, snapshot: { updated: 100000 } }; render(); review();
  await click('voice-copy'); assert.equal(copied.length, copies);
  assert(labels(render()).some(text => text.includes('offline, stale, or legacy')));

  reset(); review('Do not replace automatically.');
  assert.equal(state.input.value(), 'Do not replace automatically.');
  await click('voice-load');
  assert.equal(state.input.value(), 'A sample response.\n'); assert.equal(state.reviewed, null);
  assert.equal(executions.length, 0, 'loading output never speaks');
  const cells = text => [...text].map(text => ({ text: text === ' ' ? '' : text, wide: text === '界' }));
  rowsHook = () => ({ total: 4, rows: [
    { cells: cells('  git status    '), wrapped: false },
    { cells: cells('    first  '), wrapped: true },
    { cells: cells('next 界 word    '), wrapped: false },
    { cells: cells('  last  line    '), wrapped: false },
  ] });
  await click('voice-load');
  const visible = '  git status\n    first  next 界 word\n  last  line\n';
  assert.equal(state.input.value(), visible, 'empty cells preserve indentation and interior blanks without terminal padding or extra wide-character spaces');
  click('voice-review'); render();
  await click('voice-copy');
  assert.equal(copied.at(-1), visible, 'reviewed clipboard keeps the visible multiline spacing');
  await click('voice-speak');
  assert.equal(writes.at(-1).text, visible, 'speech stages the same visible multiline spacing');
  rowsHook = () => ({ total: 2, rows: [
    { cells: cells('x'.repeat(1198) + '    '), wrapped: true },
    { cells: cells('not included'), wrapped: false },
  ] });
  await click('voice-load');
  assert.equal(state.input.value(), 'x'.repeat(1198) + '  ', 'wrapped blank cells count toward the text bound');
  rowsHook = () => ({ total: 2, rows: [
    { cells: cells('x'.repeat(1198) + '    '), wrapped: false },
    { cells: cells('end'), wrapped: false },
  ] });
  await click('voice-load');
  assert.equal(state.input.value(), 'x'.repeat(1198) + '\ne', 'unwrapped padding does not consume the text bound');
  for (const grapheme of ['\u{1f680}', 'e\u0301', '\u{1f469}\u200d\u{1f4bb}']) {
    const prefix = 'x'.repeat(1198) + ' ';
    rowsHook = () => ({ total: 2, rows: [
      { cells: cells(prefix), wrapped: true },
      { cells: [{text: grapheme, wide: true}, {text: 'z'}], wrapped: false },
    ] });
    await click('voice-load');
    assert.equal(state.input.value(), prefix, 'Stop before a partial grapheme without skipping ahead');
    click('voice-review'); render();
    await click('voice-copy');
    assert.equal(copied.at(-1), prefix);
    await click('voice-speak');
    assert.equal(writes.at(-1).text, prefix);
  }
  rowsHook = (address, from, count) => {
    assert.equal(address, selected.address);
    if (!count) return { total: 500, rows: [] };
    assert.equal(from, 476); assert.equal(count, 24);
    const longRow = { cells: cells('x'.repeat(10000)), wrapped: false };
    return { total: 500, rows: Array(30).fill(longRow) };
  };
  await click('voice-load'); assert.equal(state.input.value().length, 1200);
  rowsHook = () => null; await click('voice-load'); assert.match(state.notice, /No attached terminal view/);
  rowsHook = () => ({ total: 1, rows: [{ cells: [{ text: '\u001b[31mhidden' }] }] });
  const before = state.input.value(); await click('voice-load'); assert.equal(state.input.value(), before);
  reset(); review('Keep this edited draft');
  readHook = async () => { state.input.type('Newer edit'); };
  await click('voice-load'); assert.equal(state.input.value(), 'Newer edit');
  reset(); readHook = async () => { state.active = false; await state.dispose(); };
  await click('voice-load'); assert(state.input.released, 'disposed inputs are not read after awaits');

  reset(); review('Text with $shell ; and --flags remains plain text.');
  await click('voice-speak');
  assert.equal(writes.at(-1).text, state.input.value());
  assert.equal(writes.at(-1).expected, null);
  assert.deepEqual(executions.slice(-3).map(call => call.argv[3]), ['create', 'play', 'clean']);
  for (const call of executions) {
    assert.equal(call.command, '/usr/bin/python3');
    assert.deepEqual(call.argv.slice(0, 2), ['-I', '-c']);
    assert.deepEqual(call.options, { on: null, cwd: '/', timeout: 16000 });
    assert(!call.argv.includes(writes.at(-1).text), 'reviewed text never goes in process argv');
  }
  const helper = executions.at(-1).argv[2];
  const execCount = executions.length;
  review('[[inpt PHON]]'); await click('voice-speak'); assert.equal(executions.length, execCount);
  reset(); review(); execHook = async op => { if (op === 'create') { state.active = false; state.dispose(); } };
  const writeCount = writes.length;
  await click('voice-speak'); assert.equal(writes.length, writeCount);
  assert.deepEqual(executions.slice(-2).map(call => call.argv[3]), ['create', 'clean']);
  reset(); review(); writeHook = async () => { state.active = false; state.dispose(); };
  const start = executions.length;
  await click('voice-speak'); assert(!executions.slice(start).some(call => call.argv[3] === 'play'));
  reset(); review(); execHook = async op => op === 'create' ? { code: 1, stdout: '', stderr: 'not available' } : undefined;
  await click('voice-speak'); assert.match(state.notice, /unavailable/);
  reset(); review(); execHook = async op => op === 'clean' ? { code: 1, stdout: '', stderr: 'failed' } : undefined;
  await click('voice-speak'); assert.match(state.notice, /could not be removed/);

  reset(); review();
  let releasePlay, started;
  const playStarted = new Promise(resolve => { started = resolve; });
  execHook = async op => { if (op === 'play') { started(); await new Promise(resolve => { releasePlay = resolve; }); } };
  const playing = click('voice-speak'); await playStarted;
  render(); await click('voice-stop'); assert.equal(state.playback.stopped, true);
  releasePlay(); await playing; assert.equal(state.playback, null);
  assert(executions.some(call => call.argv[3] === 'stop'));
  reset(); review();
  execHook = async op => { if (op === 'play') { state.active = false; await state.dispose(); } };
  await click('voice-speak'); assert(state.input.released);

  // Exercise the exact Python helper with private synthetic files and a fake say child.
  const root = mkdtempSync(join(tmpdir(), 'voice-tests-'));
  try {
    const wrapper = String.raw`import sys, tempfile, subprocess, json, time
source, root, op, *rest = sys.argv[1:]
sys.platform = 'darwin'
tempfile.tempdir = root
sys.argv = ['voice', op] + rest
class Sink:
    def write(self, data):
        print(json.dumps({'text': data.decode('utf-8')}))
    def close(self): pass
class FakeSay:
    def __init__(self, argv, **kwargs):
        assert argv == ['/usr/bin/say', '-r', '180']
        self.stdin = Sink()
        self.ended = False
    def poll(self): return 0 if self.ended else None
    def terminate(self): self.ended = True
    def kill(self): self.ended = True
    def wait(self, timeout=None): return 0
subprocess.Popen = FakeSay
tick = [0]
def monotonic():
    tick[0] += 13
    return tick[0]
time.monotonic = monotonic
time.sleep = lambda seconds: None
exec(source)
`;
    const run = (op, path) => spawnSync('python3', ['-I', '-c', wrapper, helper, root, op, ...(path ? [path] : [])], { encoding: 'utf8' });
    const made = run('create'); assert.equal(made.status, 0, made.stderr);
    const path = JSON.parse(made.stdout);
    const textFile = join(path, 'text');
    writeFileSync(textFile, 'Only synthetic fixture text.\n--not-an-option');
    const played = run('play', path); assert.equal(played.status, 0, played.stderr);
    assert.equal(JSON.parse(played.stdout).text, readFileSync(textFile, 'utf8'));
    for (const invalid of ['x'.repeat(1201), 'hidden\u0000control', '[[slnc 999999]]', 'hidden\u202etext']) {
      writeFileSync(textFile, invalid); assert.notEqual(run('play', path).status, 0);
    }
    writeFileSync(textFile, 'Sample');
    assert.equal(run('stop', path).status, 0);
    const stopped = run('play', path); assert.equal(stopped.status, 0); assert.equal(stopped.stdout, '');
    rmSync(textFile); writeFileSync(join(root, 'outside'), 'outside fixture');
    symlinkSync(join(root, 'outside'), textFile);
    assert.notEqual(run('play', path).status, 0, 'symlink text is rejected');
    assert.notEqual(run('clean', root).status, 0, 'cleanup cannot remove arbitrary directories');
    chmodSync(path, 0o755); assert.notEqual(run('play', path).status, 0);
    chmodSync(path, 0o700);
    assert.equal(run('clean', path).status, 0); assert(!existsSync(path));
    assert.equal(readFileSync(join(root, 'outside'), 'utf8'), 'outside fixture');
  } finally { rmSync(root, { recursive: true, force: true }); }
  console.log('PASS: editable dictation, reviewed clipboard targeting, stale/legacy/offline guards, bounded terminal output, local speech stdin, cancellation, private helper fixtures and cleanup');
} finally { Date.now = originalNow; }

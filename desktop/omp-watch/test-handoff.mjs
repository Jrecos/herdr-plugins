import assert from 'node:assert/strict';
import { mock } from 'bun:test';

function element() {
  const node = { children: [] };
  const proxy = new Proxy(node, { get(target, method) {
    if (method === 'node') return node;
    return value => {
      if (method === 'child') target.children.push(value);
      if (method === 'children') target.children.push(...value);
      return proxy;
    };
  } });
  return proxy;
}
const inputs = [];
mock.module('gpui-kit', () => ({ div: element }));
mock.module('gpui-base', () => ({ h_flex: element, v_flex: element,
  Input: { new: input => element().child({ input }) },
  InputState: { new() {
    let value = '';
    const handlers = new Map();
    const input = { value: () => value, set_value: next => { value = next; }, on: (event, fn) => handlers.set(event, fn),
      type(next) { value = next; handlers.get('change')?.({}, { notify() {} }); } };
    inputs.push(input);
    return input;
  } } }));
let live = [], beforeRead = () => {}, readError = false;
const feeds = new Map(), reads = [];
mock.module('herdr', () => ({ terminals: () => live, home: () => '/home/demo',
  async readTextFile(path, options) {
    reads.push([path, options.on]);
    await beforeRead(path);
    if (readError) throw new Error('Feed unavailable');
    return feeds.get(path) ?? null;
  } }));
const { handoff, initHandoff } = await import('./handoff.js');
const clock = Date.now;
Date.now = () => 100000;
const feed = id => `/home/demo/.cache/herdr-omp/${id}-11111111-1111-4111-8111-111111111111.json`;
const source = { address: 't1', machine: null, omp: true, feed: feed('t1'), cwd: '/workspace/demo',
  snapshot: { session: 'source-one', updated: 100000, workers: [
    { id: 'Builder', todos: [{ title: 'Finish parser', status: 'in_progress', phase: 'Build' },
      { title: 'Review errors', status: 'pending', phase: null }, { title: 'Already finished', status: 'completed', phase: null }], todosOmitted: 2 },
  ], calls: [{ file: 'parser.js', intent: 'RAW_INTENT_NOT_INCLUDED', output: 'RAW_OUTPUT_NOT_INCLUDED' }, { file: 'parser.js' }],
  events: [{ text: 'RAW_EVENT_NOT_INCLUDED' }] } };
const remote = { address: 'lab/t2', machine: 'lab', omp: true, feed: feed('t2'), cwd: '/workspace/receiver',
  snapshot: { session: 'target-one', updated: 100000, workers: [] } };
const local = { ...remote, address: 't3', feed: feed('t3'), machine: null, snapshot: { ...remote.snapshot, session: 'target-local' } };
const buttons = new Map(), opened = [], copied = [];
const state = initHandoff();
const ui = { state, selected: source, sessions: [source, remote, local], now: 100000,
  t: { muted: 'muted', accent: 'blue', working: 'amber', raised: 'raised' },
  text: label => element().child(label), peek: address => opened.push(address),
  button(id, label, fn) { buttons.set(id, fn); return element().child(label); } };
function render() {
  buttons.clear();
  let rows = handoff(ui);
  if (buttons.has('handoff-start')) {
    buttons.get('handoff-start')();
    buttons.clear();
    rows = handoff(ui);
  }
  return rows;
}
function context(write = text => copied.push(text)) {
  return { write_to_clipboard: write, notify() {}, spawn(fn) { pending = Promise.resolve().then(() => fn(context(write))); } };
}
let pending;
function click(id) {
  assert(buttons.has(id), `Missing action ${id}`);
  pending = undefined;
  buttons.get(id)(context());
  return pending;
}
function terminal(s) {
  return { address: s.address, state: 'live', cwd: s.cwd, labels: { 'omp.watch': s.feed }, program: { key: 'omp' } };
}
function publish(s, patch = {}) {
  feeds.set(s.feed, JSON.stringify({ version: 1, terminal: s.address.split('/').pop(), ...s.snapshot, events: [],
    workers: s.snapshot.workers.map(w => ({ started: 1, ended: null, cost: null, tokens: null, window: null, progress: null, ...w })),
    calls: (s.snapshot.calls ?? []).map(c => ({ id: 'call', worker: 'Builder', tool: 'read', intent: null, start: 1, end: 2, state: 'ok', ...c })),
    ...patch }));
}
function labels(rows) {
  return rows.flatMap(function flatten(row) {
    if (typeof row === 'string') return [row];
    return (row?.node?.children ?? []).flatMap(flatten);
  });
}
function draft() {
  state.inputs.summary.type('Parser implementation needs review.');
  state.inputs.decisions.type('Keep the parser interface stable.');
  state.inputs.next.type('Review parser errors before changing callers.');
  state.inputs.files.type('src/parser.js\ntests/parser.mjs');
}
function select(address = remote.address) { click(`handoff-target-${encodeURIComponent(address)}`); render(); }
function preview() { click('handoff-preview'); render(); assert(state.preview); return state.preview.text; }
try {
  render(); assert.equal(inputs.length, 4);
  select(); click('handoff-preview'); assert.match(state.notice, /summary and next action/);
  draft();
  const excluded = preview();
  assert(!excluded.includes('- parser.js'), 'file basenames are opt-in');
  assert.match(excluded, /Source file metadata is excluded/);
  click('handoff-files'); assert.equal(state.preview, null);
  render();
  const text = preview();
  assert.match(text, /Source: t1 \| host: local/);
  assert.match(text, /Destination: lab\/t2 \| host: lab/);
  assert.match(text, /CROSS-HOST/);
  assert.match(text, /\[in_progress\] Builder: Finish parser \(phase: Build\)/);
  assert.match(text, /\[pending\] Builder: Review errors/);
  assert.match(text, /Additional task details omitted: 2/);
  assert.match(text, /basenames only/);
  assert.equal(text.split('- parser.js').length - 1, 1);
  assert.match(text, /Manual file paths on source host:\nsrc\/parser.js\ntests\/parser.mjs/);
  for (const secret of ['RAW_EVENT', 'RAW_OUTPUT', 'RAW_INTENT', 'Already finished', '/fixture/']) assert(!text.includes(secret), secret);
  const shown = labels(render());
  assert(text.split('\n').filter(Boolean).every(part => shown.includes(part)), 'every copied line is visible and wrapped in the preview');
  assert.equal(copied.length, 0); assert.equal(opened.length, 0);
  live = [terminal(source), terminal(remote)];
  publish(source); publish(remote);
  for (const endpoint of [0, 1]) {
    for (const replacement of [
      { cwd: '/workspace/replacement' }, { labels: { 'omp.watch': feed('t9') } },
      { report: { app: 'codex' } }, { program: { key: 'shell', agent: false } },
    ]) {
      render(); preview();
      const original = live[endpoint];
      live[endpoint] = { ...original, ...replacement };
      const readCount = reads.length;
      await click('handoff-copy-open');
      assert.equal(reads.length, readCount, 'replaced endpoints are rejected before reading files');
      assert.equal(copied.length, 0, 'live endpoint replacement cannot copy');
      assert.equal(opened.length, 0, 'live endpoint replacement cannot open');
      live[endpoint] = original;
    }
  }
  for (const s of [source, remote]) {
    render(); preview();
    publish(s, { session: 'switched-with-same-feed' });
    await click('handoff-copy-open');
    assert.equal(copied.length, 0, 'session switch within the same feed cannot copy');
    publish(s);
  }
  for (const change of [
    () => { live[0] = { ...terminal(source), labels: { 'omp.watch': feed('t9') } }; },
    () => { live[1] = { ...terminal(remote), cwd: '/workspace/swapped-during-read' }; },
    () => { live[1] = { ...terminal(remote), report: { app: 'codex' } }; },
    () => { state.inputs.summary.type('Changed during verification'); },
    () => { ui.selected = local; },
    () => { source.snapshot.session = 'swapped-during-read'; },
  ]) {
    render(); draft(); preview();
    beforeRead = async () => { await Promise.resolve(); change(); };
    await click('handoff-copy-open');
    assert.equal(copied.length, 0, 'changes during feed verification cannot copy');
    assert.equal(opened.length, 0);
    beforeRead = () => {};
    live = [terminal(source), terminal(remote)];
    ui.selected = source; source.snapshot.session = 'source-one';
  }
  for (const [slow, replaced] of [[source, remote], [remote, source]]) {
    render(); draft(); select(); preview();
    beforeRead = async path => {
      if (path !== slow.feed) return;
      await new Promise(resolve => setImmediate(resolve));
      publish(replaced, { session: 'replacement-during-read' });
    };
    await click('handoff-copy-open');
    assert.equal(copied.length, 0, `${replaced.address} changed while ${slow.address} was loading`);
    assert.equal(opened.length, 0);
    beforeRead = () => {};
    publish(replaced);
  }
  render(); draft(); select(); preview();
  publish(source, { workers: [] });
  await click('handoff-copy-open');
  assert.equal(copied.length, 0, 'changed underlying transfer content needs a new preview');
  publish(source);
  for (const raw of [null, '{bad json', JSON.stringify({ version: 1 })]) {
    render(); preview(); feeds.set(remote.feed, raw);
    await click('handoff-copy-open');
    assert.equal(copied.length, 0, 'missing or invalid feed cannot copy');
  }
  publish(remote);
  render(); preview(); readError = true;
  await click('handoff-copy-open'); readError = false;
  assert.equal(copied.length, 0, 'failed feed read cannot copy');
  render(); preview();
  const oldVerification = click('handoff-copy-open');
  const replacement = preview();
  await oldVerification;
  assert.equal(state.preview?.text, replacement, 'an older verification must not erase a newer preview');
  assert.equal(copied.length, 0);
  await Promise.all([click('handoff-copy-open'), click('handoff-copy-open')]);
  assert.deepEqual(copied, [text]); assert.deepEqual(opened, ['lab/t2']);
  pending = undefined;
  buttons.get('handoff-copy-open')(context(() => { throw new Error('Clipboard unavailable'); }));
  await pending;
  assert(reads.some(([path, on]) => path === source.feed && on === null));
  assert(reads.some(([path, on]) => path === remote.feed && on === 'lab'));
  assert.equal(opened.length, 1, 'clipboard failure never opens a receiver');
  assert.match(state.notice, /failed/);
  state.inputs.summary.type('Edited summary'); assert.equal(state.preview, null);
  render(); preview(); select(local.address); assert.equal(state.preview, null);
  assert.match(preview(), /Same host/);
  select(); preview();
  remote.snapshot.session = 'replacement';
  await click('handoff-copy-open'); assert.equal(copied.length, 1, 'a recycled target identity never receives the transfer');
  render(); assert.equal(state.target, null);
  select(); preview();
  live = [{ address: source.address, state: 'live' }];
  await click('handoff-copy-open'); assert.equal(copied.length, 1, 'a closed target cannot copy or open');
  render(); preview();
  source.snapshot.session = 'replacement-source';
  await click('handoff-copy-open'); assert.equal(copied.length, 1);
  render();
  assert(Object.values(state.inputs).every(input => input.value() === ''), 'source identity changes erase every draft field');
  assert.equal(state.target, null); assert.equal(state.preview, null);
  draft(); select();
  state.inputs.next.type('x'.repeat(501)); click('handoff-preview'); assert.equal(state.preview, null);
  assert.match(state.notice, /character limit/);
  state.inputs.next.type('Review changes'); preview();
  source.snapshot.workers[0].todos.push({ title: 'New real work', status: 'pending' });
  await click('handoff-copy-open'); assert.equal(copied.length, 1, 'changed tasks require a new preview');
  render();
  state.inputs.summary.type('a\u001b[31m\u202eevil\u0000');
  const safe = preview(); assert(!/[\u001b\u202e\u0000]/.test(safe));
  source.snapshot.workers = [{ id: 'Legacy', progress: 'Do not infer decisions from this' }];
  render();
  assert.match(preview(), /Task detail unavailable/);
  assert(!state.preview.text.includes('Do not infer decisions'));
  source.snapshot.workers = Array.from({ length: 30 }, (_, i) => ({ id: `Worker-${i}`, todos: [{ title: 't'.repeat(1000), status: 'pending', phase: 'Build' }] }));
  source.snapshot.calls = Array.from({ length: 30 }, (_, i) => ({ file: `module-${i}.js` }));
  render();
  if (!state.includeFiles) { click('handoff-files'); render(); }
  const bounded = preview(); assert(bounded.length <= 7000); assert.match(bounded, /Additional task details omitted/);
  assert.match(bounded, /additional basenames omitted/);
  click('handoff-clear'); assert.equal(state.preview, null);
  assert(Object.values(state.inputs).every(input => input.value() === ''));
  draft(); ui.selected = local; render();
  assert(Object.values(state.inputs).every(input => input.value() === ''));
  ui.selected = source; source.snapshot.updated = 1;
  assert(labels(render()).some(label => label.includes('fresh OMP source')));
  source.snapshot.updated = 100000; remote.snapshot.updated = 1;
  render(); assert(!buttons.has('handoff-target-lab%2Ft2'));
  ui.sessions = [source]; assert(labels(render()).some(label => label.includes('No other fresh OMP')));
  ui.selected = null; render();
  assert.equal(state.source, null);
  ui.selected = source; render(); draft();
  const original = ui.sessions;
  ui.sessions = [source, ...Array.from({ length: 15 }, (_, i) => ({ ...remote, address: `lab/d${i}`, snapshot: { ...remote.snapshot, updated: 100000, session: `destination-${i}` } }))];
  render();
  assert.equal([...buttons.keys()].filter(id => id.startsWith('handoff-target-')).length, 4, 'destination chooser remains compact');
  click('handoff-next'); render();
  assert(buttons.has('handoff-target-lab%2Fd4'));
  click('handoff-target-lab%2Fd4'); render();
  assert(labels(render()).some(label => label.startsWith('Selected · lab/d4')));
  ui.selected = local;
  buttons.clear(); const switched = handoff(ui);
  assert(!labels(switched).some(label => label.includes('Parser implementation')), 'old source draft is hidden immediately');
  ui.selected = source;
  buttons.clear(); handoff(ui);
  assert(buttons.has('handoff-start'), 'returning to a previous source cannot restore its old draft');
  click('handoff-start'); render();
  assert(Object.values(state.inputs).every(input => input.value() === ''));
  ui.sessions = original;
  assert.equal(inputs.length, 4, 'render never creates native input state');
  source.snapshot.workers = []; source.snapshot.calls = [];
  ui.sessions = [source, local]; render(); draft(); select(local.address);
  const sameHost = preview();
  publish(source); publish(local);
  live = [terminal(source), { ...terminal(local), program: { key: 'program' }, report: { app: 'omp' } }];
  const copyCount = copied.length, openCount = opened.length;
  await click('handoff-copy-open');
  assert.equal(copied.length, copyCount + 1, 'unchanged same-host OMP report identity can copy');
  assert.equal(copied.at(-1), sameHost);
  assert.equal(opened.length, openCount + 1);
  assert.equal(opened.at(-1), local.address);
  console.log('PASS: handoff preview, explicit copy/open, live endpoint replacement, fresh feed verification, asynchronous swaps, cross-host routing, privacy, bounds, stale/legacy sessions and draft isolation');
} finally { Date.now = clock; }

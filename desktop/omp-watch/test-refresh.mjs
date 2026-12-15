import assert from 'node:assert/strict';
import { mock, setSystemTime } from 'bun:test';

const terms = ['t1', 'relay/t1'].map(address => ({
  address, state: 'live', status: 'idle',
  labels: { 'omp.watch': '/home/demo/.cache/herdr-omp/t1-12345678-1111-2222-3333-444444444444.json' },
}));
const reads = [], labels = [], timers = [], tasks = [];
const snapshots = new Map();
const probes = [];
let relayLayout = 'ready', finish, feedFailure = null, heldRead, elementId, initialProps = {};
const buttons = new Map(), copies = [], peeks = [];
const element = new Proxy({}, { get: (_, method) => value => {
  if (method === 'id') elementId = value;
  if (method === 'on_click') buttons.set(elementId, value);
  if (method === 'child' && typeof value === 'string') labels.push(value);
  return element;
} });
mock.module('gpui-kit', () => ({ View: class {}, div: () => element, image: assert.fail }));
mock.module('gpui-base', () => ({ h_flex: () => element, v_flex: () => element, Input: {}, InputState: {},
  Textarea: { new: () => element }, TextareaState: { new: () => {
    let value = '';
    return { on() {}, value: () => value, set_value: text => { value = text; }, release() {}, focus() {} };
  } }, TextView: {} }));
mock.module('herdr', () => ({
  agents: () => [], terminals: () => terms, home: () => '/home/demo', checking: () => true,
  hc: assert.fail, knownAgents: assert.fail, appHome: assert.fail, writeTextFile: assert.fail,
  closeOverlay() {}, nextCommand() {}, props: () => initialProps, run: (...args) => peeks.push(args), window() {},
  machines: () => [{name: null, layout: 'ready'}, {name: 'relay', layout: relayLayout}, {name: 'offline', layout: 'unavailable'}],
  async exec(cmd, args, opts) {
    probes.push(opts.on);
    if (opts.on && probes.length === 6) return new Promise(resolve => { finish = resolve; });
    if (opts.on) throw new Error('not reachable');
    return { code: 0, stdout: 'omp/19.6.1\n\nwatch:1.1.0\n' };
  },
  async readTextFile(_, { on }) {
    reads.push(on);
    if (on === 'relay' && feedFailure === 'failed') throw new Error('Unavailable');
    if (on === 'relay' && feedFailure === 'missing') return null;
    if (on === 'relay' && feedFailure === 'held') return new Promise(resolve => { heldRead = resolve; });
    return JSON.stringify({ version: 1, terminal: 't1', session: on || 'local',
      updated: Date.now() - (feedFailure === 'stale' ? 100000 : 0), workers: [], events: [], ...snapshots.get(on) });
  },
}));
mock.module('./usage-report.js', () => ({ readUsage: async () => 'Usage · synthetic report' }));
mock.module('./usage-activity.js', () => ({ readActivity: async () => ({ today: '2026-12-14', days: [] }) }));
mock.module('./usage-quotas.js', () => ({ readQuotas: async () => [] }));
const { default: Watch } = await import('./main.js');
const watch = new Watch();
const cx = { spawn: fn => tasks.push(fn(cx)), timer: { after: (_, fn) => timers.push(fn) },
  notify: () => watch.render(), write_to_clipboard: text => copies.push(text) };
for (const tab of ['Usage', undefined, 'Progress', 'Radar', 'usage', null]) {
  initialProps = {tab};
  const opened = new Watch();
  opened.init({}, cx);
  assert.equal(opened.tab, tab === 'Usage' ? 'Usage' : 'Progress', 'only a direct Usage open overrides Progress');
  initialProps = {tab: 'Usage'};
  opened.render();
  assert.equal(opened.tab, tab === 'Usage' ? 'Usage' : 'Progress', 'later props do not switch an existing panel on render');
}
initialProps = {};
watch.init({}, cx);
assert.equal(watch.tab, 'Progress', 'the existing Watch entry still opens Progress');
watch.views.Spawn = {source: 'previous-session'};
watch.tab = 'Inspector';
watch.render();
assert.equal(watch.views.Spawn.source, null);
async function poll(seconds) {
  setSystemTime(new Date(1700000000000 + seconds * 1000));
  reads.length = labels.length = 0;
  watch.load(cx);
  await Promise.all(tasks.splice(0));
  assert.equal(timers.length, 1);
  timers.shift()(cx);
}
try {
  await poll(0);
  assert.deepEqual(reads, [null, 'relay']);
  assert(labels.includes('Terminal · t1'));
  await poll(2);
  assert.deepEqual(reads, []);
  terms[1].status = 'blocked';
  await poll(4);
  assert.deepEqual(reads, ['relay']);
  assert(labels.includes('Terminal · t1'));
  await poll(6);
  assert.deepEqual(reads, [null, 'relay']);
  terms.shift();
  await poll(8);
  assert(labels.includes('Terminal · relay/t1'));
  assert(!labels.includes('Select a session'));
  assert(!labels.includes('Terminal · t1'));
  watch.tab = 'Inbox';
  const since = Date.now() - 53000;
  const worker = { id: 'Main', parent: null, status: 'blocked', tool: 'write', since, started: since, ended: null,
    tools: 0, progress: null, intent: null, model: null, cost: null, tokens: null, window: null };
  snapshots.set('relay', { workers: [worker], review: { id: 'r', title: 'Review drafts', since: since + 35000 } });
  await poll(10);
  assert(labels.includes('Waiting 55s') && labels.includes('Waiting 20s'));
  assert(labels.indexOf('write') < labels.indexOf('Review drafts'));
  assert.deepEqual(probes, []);
  watch.show('Fleet', cx);
  await poll(12);
  assert.deepEqual(probes, [null, 'relay']);
  assert.equal(watch.installs.get(null).watch, '1.1.0');
  assert.equal(watch.installs.get(null).omp, '19.6.1');
  assert(watch.installs.get('relay').error);
  await poll(14);
  assert.equal(probes.length, 2);
  await poll(74);
  assert.equal(probes.length, 4);
  terms.push({address: 't3', state: 'live', title: 'zsh', program: {agent: false, key: 'zsh'},
    labels: {'omp.watch': terms[0].labels['omp.watch'].replace('t1-', 't3-')}});
  labels.length = 0;
  watch.render();
  assert(!labels.some(label => label.includes('zsh')));
  terms.pop();
  setSystemTime(new Date(1700000140000));
  watch.inspectMachines(cx);
  relayLayout = 'unavailable';
  watch.inspectMachines(cx);
  relayLayout = 'ready';
  finish({code: 0, stdout: 'omp/18.0.0\nwatch:1.0.0\n'});
  await Promise.all(tasks.splice(0));
  assert(!watch.installs.has('relay'), 'A disconnected host cannot supply current versions');
  await poll(142);
  assert.equal(probes.length, 7);

  terms[0].cwd = '/project';
  terms[0].program = { key: 'omp', agent: true };
  watch.show('Voice', cx);
  watch.render();
  const draft = watch.panel.state;
  draft.input.set_value('Keep my unsent draft');
  buttons.get('voice-review')(null, cx);
  feedFailure = 'held';
  buttons.get('voice-copy')(null, cx);
  const pendingCopy = tasks.pop();
  assert(heldRead, 'Copy waits for a fresh authority check');
  terms.push({ address: 't2', state: 'live', status: 'idle', cwd: '/other',
    program: { key: 'omp', agent: true },
    labels: { 'omp.watch': terms[0].labels['omp.watch'].replace('t1-', 't2-') } });
  snapshots.set(null, { terminal: 't2', session: 'other' });
  feedFailure = 'missing';
  await poll(144);
  assert.equal(watch.selection(Date.now()).selected.address, 'relay/t1', 'A fresh competing feed cannot steal the pinned session');
  assert.equal(watch.panel.state.input.value(), 'Keep my unsent draft', 'Missing snapshots preserve an unsent draft');
  assert.equal(watch.selection(Date.now()).selected.snapshot, null, 'Missing snapshots stay unavailable');
  assert.equal(watch.panel.state.reviewed, null, 'Outages invalidate reviewed text');
  assert.equal(watch.panel.state.request, null, 'Outages cancel pending authority');
  feedFailure = null;
  await poll(146);
  heldRead(JSON.stringify({ version: 1, terminal: 't1', session: 'relay', updated: Date.now(), workers: [], events: [] }));
  await pendingCopy;
  assert.deepEqual(copies, [], 'A pre-outage authority check cannot copy after recovery');
  assert.deepEqual(peeks, []);
  assert.equal(watch.panel.state.input.value(), 'Keep my unsent draft');
  assert.equal(watch.panel.state.reviewed, null, 'Recovery requires a new review');
  buttons.get('voice-copy')(null, cx);
  assert.deepEqual(copies, [], 'Recovery alone cannot authorize a copy');
  assert.equal(tasks.length, 0);
  buttons.get('voice-review')(null, cx);
  buttons.get('voice-copy')(null, cx);
  await Promise.all(tasks.splice(0));
  assert.deepEqual(copies, ['Keep my unsent draft'], 'A new review restores copying after recovery');
  assert.deepEqual(peeks, [['terminal.peek', { terminal: 'relay/t1' }]]);

  for (const failure of ['failed', 'stale']) {
    buttons.get('voice-review')(null, cx);
    feedFailure = failure;
    await poll(failure === 'failed' ? 148 : 152);
    assert.equal(watch.panel.state.input.value(), 'Keep my unsent draft');
    assert.equal(watch.selection(Date.now()).selected.snapshot, null);
    assert.equal(watch.panel.state.reviewed, null);
    feedFailure = null;
    await poll(failure === 'failed' ? 150 : 154);
    assert.equal(watch.panel.state.input.value(), 'Keep my unsent draft');
    assert.equal(watch.panel.state.reviewed, null);
  }
  terms.pop();
  snapshots.set('relay', { session: 'replacement' });
  await poll(156);
  assert.equal(watch.panel.state.input.value(), '', 'A replacement session cannot inherit the draft');
  for (const change of [
    () => { terms[0].cwd = '/other-project'; },
    () => { terms[0].labels['omp.watch'] = terms[0].labels['omp.watch'].replace('t1-1234', 't1-5678'); },
    () => { terms[0].address = 'other/t1'; },
    () => { terms[0].address = 'other/t2'; },
    () => { watch.show('Inspector', cx); watch.show('Voice', cx); },
    () => { buttons.get('sessions')(null, cx); buttons.get('pick-other/t2')(null, cx); },
    () => { terms[0].state = 'closed'; },
  ]) {
    watch.panel.state.input.set_value('Do not carry this draft');
    buttons.get('voice-review')(null, cx);
    change();
    watch.render();
    watch.syncPanel();
    watch.render();
    assert.equal(watch.panel.state.input.value(), '', 'Changed targets and leaving Voice clear the draft');
    assert.equal(watch.panel.state.reviewed, null);
  }
} finally {
  setSystemTime();
}
console.log('PASS: independent feeds, idle polling, Inspector fallback and Voice draft outage isolation');

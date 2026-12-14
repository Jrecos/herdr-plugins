import assert from 'node:assert/strict';
import { mock, setSystemTime } from 'bun:test';

const terms = ['t1', 'relay/t1'].map(address => ({
  address, state: 'live', status: 'idle',
  labels: { 'omp.watch': '/home/demo/.cache/herdr-omp/t1-12345678-1111-2222-3333-444444444444.json' },
}));
const reads = [], labels = [], timers = [], tasks = [];
const snapshots = new Map();
const probes = [];
let relayLayout = 'ready', finish;
const element = new Proxy({}, { get: (_, method) => value => {
  if (method === 'child' && typeof value === 'string') labels.push(value);
  return element;
} });
mock.module('gpui-kit', () => ({ View: class {}, div: () => element, image: assert.fail }));
mock.module('gpui-base', () => ({ h_flex: () => element, v_flex: () => element, Input: {}, InputState: {},
  Textarea: {}, TextareaState: {}, TextView: {} }));
mock.module('herdr', () => ({
  agents: () => [], terminals: () => terms, home: () => '/home/demo', checking: () => true,
  hc: assert.fail, knownAgents: assert.fail, appHome: assert.fail, writeTextFile: assert.fail,
  closeOverlay() {}, nextCommand() {}, props() {}, run() {}, window() {},
  machines: () => [{name: null, layout: 'ready'}, {name: 'relay', layout: relayLayout}, {name: 'offline', layout: 'unavailable'}],
  async exec(cmd, args, opts) {
    probes.push(opts.on);
    if (opts.on && probes.length === 6) return new Promise(resolve => { finish = resolve; });
    if (opts.on) throw new Error('not reachable');
    return { code: 0, stdout: 'omp/19.6.1\n\nwatch:1.1.0\n' };
  },
  async readTextFile(_, { on }) {
    reads.push(on);
    return JSON.stringify({ version: 1, terminal: 't1', session: on || 'local', updated: Date.now(), workers: [], events: [], ...snapshots.get(on) });
  },
}));
const { default: Watch } = await import('./main.js');
const watch = new Watch();
const cx = { spawn: fn => tasks.push(fn(cx)), timer: { after: (_, fn) => timers.push(fn) }, notify: () => watch.render() };
watch.init({}, cx);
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
} finally {
  setSystemTime();
}
console.log('PASS: independent feeds, idle polling, immediate wake and Inspector fallback');

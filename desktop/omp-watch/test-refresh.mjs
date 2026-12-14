import assert from 'node:assert/strict';
import { mock, setSystemTime } from 'bun:test';

const terms = ['t1', 'relay/t1'].map(address => ({
  address, state: 'live', status: 'idle',
  labels: { 'omp.watch': '/home/demo/.cache/herdr-omp/t1-12345678-1111-2222-3333-444444444444.json' },
}));
const reads = [], labels = [], timers = [], tasks = [];
const snapshots = new Map();
const element = new Proxy({}, { get: (_, method) => value => {
  if (method === 'child' && typeof value === 'string') labels.push(value);
  return element;
} });
mock.module('gpui-kit', () => ({ View: class {}, div: () => element }));
mock.module('gpui-base', () => ({ h_flex: () => element, v_flex: () => element }));
mock.module('herdr', () => ({
  agents: () => [], terminals: () => terms, home: () => '/home/demo', checking: () => true,
  closeOverlay() {}, nextCommand() {}, props() {}, run() {}, window() {},
  async readTextFile(_, { on }) {
    reads.push(on);
    return JSON.stringify({ version: 1, terminal: 't1', session: on || 'local', updated: Date.now(), workers: [], events: [], ...snapshots.get(on) });
  },
}));
const { default: Watch } = await import('./main.js');
const watch = new Watch();
const cx = { spawn: fn => tasks.push(fn(cx)), timer: { after: (_, fn) => timers.push(fn) }, notify: () => watch.render() };
watch.init({}, cx);
watch.tab = 'Inspector';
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
} finally {
  setSystemTime();
}
console.log('PASS: independent feeds, idle polling, immediate wake and Inspector fallback');

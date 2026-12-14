import assert from 'node:assert/strict';
import { mock, spyOn } from 'bun:test';
import { createSampler } from './extension/herdr-watch.js';

function element() {
  const node = { children: [] };
  const proxy = new Proxy(node, { get(target, method) {
    if (method in target) return target[method];
    return value => {
      if (method === 'child') target.children.push(value);
      return proxy;
    };
  } });
  return proxy;
}
mock.module('gpui-base', () => ({ h_flex: element, v_flex: element }));
const { resources } = await import('./resources.js');
const now = 1700000000000;
const texts = node => typeof node === 'string' ? [node] : (node?.children ?? []).flatMap(texts);
const labels = rows => rows.flatMap(texts);
const calls = [];
const state = {};
const ui = {
  t: {}, now, state, sessions: [],
  text: label => element().child(label),
  button: (id, label, action, active) => Object.assign(element().child(label), { id, action, active }),
  age: ms => `${Math.floor(ms / 1000)}s`,
  openTab: (...args) => calls.push(args),
};
const session = (address, cpu, rss, at = now) => ({
  address, omp: true, machine: address.includes('/') ? 'remote' : null,
  snapshot: { resources: { pid: 42, cpu, rss, at }, workers: [{ parent: null }, { parent: 'Main' }] },
});
assert(labels(resources(ui)).includes('No OMP sessions. Other agents are not measured.'));
ui.sessions = [session('t1', 20, 1024 * 1024), session('remote/t2', 200, 1024),
  session('t3', 900, 1024 ** 3, now - 91000), { address: 't4', omp: true },
  { ...session('t5', 999, 1024 ** 3), omp: false }, session('t6', null, 0)];
let rows = resources(ui);
let shown = labels(rows);
assert.deepEqual(rows.slice(3).map(row => texts(row).find(label => label.includes(' · t') || label.includes(' · remote/t'))),
  ['remote · remote/t2', 'Local · t1', 'Local · t3', 'Local · t4', 'Local · t6']);
assert(shown.includes('CPU 200.0% · RSS 1.0 KiB'));
assert(shown.includes('PID 42 · 1 internal worker'));
assert(shown.includes('Last CPU 900.0% · RSS 1.00 GiB'));
assert(shown.includes('Stale 91s ago'));
assert(shown.includes('CPU unknown · RSS 0.0 KiB'));
assert(shown.includes('Process sample unavailable. Update the watch extension.'));
assert(!shown.some(label => label.includes('t5')));
assert.equal(ui.sessions[0].address, 't1', 'Sorting must not reorder the session picker');
rows[3].children[0].children[1].action();
assert.deepEqual(calls, [['Inspector', 'remote/t2']]);
rows[2].children[1].action();
rows = resources(ui);
assert.equal(state.sort, 'rss');
assert(texts(rows[3]).includes('Local · t1'), 'Fresh RSS sorts above larger stale measurements');
assert(texts(rows[5]).includes('Local · t6'), 'Known zero RSS sorts above missing measurements');
ui.sessions = [session('t1', 0, 0, now + 1000), {
  address: 't2', omp: true, snapshot: null, reason: 'Stale OMP feed',
}];
shown = labels(resources(ui));
assert(shown.includes('Sampled 0s ago · host clock ahead'));
assert(shown.includes('Stale OMP feed'));
assert(shown.includes('PID unknown · Internal workers unknown'));

let wall = 1000000000n, at = now, usage = { user: 100, system: 200 };
const spies = [
  spyOn(process.hrtime, 'bigint').mockImplementation(() => wall),
  spyOn(process, 'cpuUsage').mockImplementation(() => ({ ...usage })),
  spyOn(process.memoryUsage, 'rss').mockReturnValue(1234567),
  spyOn(Date, 'now').mockImplementation(() => at),
];
try {
  const sample = createSampler();
  assert.deepEqual(sample(), { pid: process.pid, cpu: null, rss: 1234567, at: now });
  wall += 1000000000n;
  at -= 50000;
  usage = { user: 1500100, system: 500200 };
  assert.deepEqual(sample(), { pid: process.pid, cpu: 200, rss: 1234567, at: now - 50000 });
  wall += 1000000000n;
  assert.equal(sample().cpu, 0, 'Idle CPU is a measured zero');
  assert.equal(sample().cpu, null, 'A zero-length interval is not a CPU measurement');
  assert.equal(createSampler()().cpu, null, 'Each publisher starts without a CPU baseline');
} finally {
  for (const spy of spies) spy.mockRestore();
}
console.log('PASS: resource sorting, missing/stale samples, navigation and monotonic process sampling');

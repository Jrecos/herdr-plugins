import assert from 'node:assert/strict';
import { mock } from 'bun:test';

function element() {
  const node = { children: [] };
  return new Proxy(node, { get(target, property) {
    if (property in target) return target[property];
    return (...args) => {
      if (property === 'child') target.children.push(args[0]);
      if (property === 'children') target.children.push(...args[0]);
      return node.proxy;
    };
  }, set(target, property, value) { target[property] = value; return true; } });
}
function box() { const node = element(); node.proxy = node; return node; }
mock.module('gpui-base', () => ({ h_flex: box, v_flex: box }));
const { fleet } = await import('./fleet.js');
const now = 1700000000000;
const snapshot = extra => ({ version: 1, updated: now, workers: [], events: [], runtime: { omp: '18.0.0', watch: '1.0.0' }, ...extra });
const session = (address, extra = {}) => ({ address, omp: true, title: '', status: 'working', machine: address.includes('/') ? address.split('/')[0] : null, snapshot: snapshot(), ...extra });
function render(extra = {}) {
  const actions = new Map(), opened = [], labels = [];
  const ui = { now, state: {}, sessions: [], machines: [], installs: new Map(),
    t: { accent: 'blue', muted: 'gray', dim: 'dim', done: 'green', working: 'yellow', blocked: 'red' },
    age: ms => `${Math.floor(ms / 1000)}s`,
    text: (label, color) => { const node = box(); node.label = label; node.color = color; return node; },
    button: (id, label, action) => { assert(!actions.has(id), `Duplicate action ${id}`); actions.set(id, action); const node = box(); node.label = label; return node; },
    peek: address => opened.push(address), ...extra };
  const rows = fleet(ui);
  function collect(node) { if (node.label) labels.push(node.label); for (const child of node.children ?? []) collect(child); }
  rows.forEach(collect);
  return { ui, labels, actions, opened, rows, text: labels.join('\n') };
}

const inventory = render({
  machines: [{ name: null, layout: 'ready' }, { name: 'remote', layout: 'ready' }, { name: 'offline', layout: 'unavailable' }, { name: 'waiting', layout: 'loading' }, { name: 'empty', layout: 'ready' }],
  installs: new Map([[null, { omp: '18.1.0', watch: '1.1.0', at: now }], ['remote', { omp: null, watch: null, at: now }], ['offline', { error: 'private error details', at: now }]]),
  sessions: [session('t1'), session('remote/t1'), session('t2', { omp: false, snapshot: null, title: 'Not OMP' }), session('remote/t3', { omp: false })],
});
assert.match(inventory.text, /Feed coverage 3\/3 OMP sessions/);
assert(!inventory.text.includes('Not OMP'));
assert.match(inventory.text, /Installed OMP 18.1.0/);
assert.match(inventory.text, /Loaded Watch 1.0.0 · differs from installed/);
assert.match(inventory.text, /Restart OMP to load installed Watch/);
assert.match(inventory.text, /not reload-plugins/);
assert.match(inventory.text, /No OMP sessions/);
assert.match(inventory.text, /Session inventory unavailable. No coverage inferred/);
assert.match(inventory.text, /Waiting for session inventory/);
assert(!inventory.text.includes('private error details'));
for (const [id, action] of inventory.actions) if (id.startsWith('fleet-open-')) action();
assert.deepEqual(inventory.opened, ['t1', 'remote/t1', 'remote/t3']);
const unknownInstall = render({ sessions: [session('remote/t1')], installs: new Map([['remote', { omp: null, watch: null, at: now }]]) });
assert(!unknownInstall.text.includes('Restart OMP to load'));
assert(!unknownInstall.text.includes('differs from installed'));

const states = render({ sessions: [
  session('t1', { snapshot: null, feed: null }),
  session('t2', { snapshot: null, feed: '/fixture', reason: 'Cannot read OMP snapshot' }),
  session('t3', { snapshot: null, feed: '/fixture', reason: 'Reading snapshot' }),
  session('t4', { snapshot: null, feed: '/fixture', updated: now - 90001 }),
  session('t5', { snapshot: snapshot({ updated: now + 90001 }) }),
  session('t6', { snapshot: snapshot({ runtime: undefined }) }),
  session('t7', { snapshot: null, feed: '/fixture', reason: 'Snapshot missing' }),
] });
assert.match(states.text, /Feed coverage 1\/7 OMP sessions/);
for (const label of ['Missing feed', 'Read error', 'Reading feed', 'Stale feed', 'Clock skew', 'Legacy feed', 'Missing snapshot', 'Loaded OMP unknown']) assert(states.labels.includes(label), label);
assert(!states.text.includes('Restart OMP to load'));
assert(!states.text.includes('outdated'));

const knownMatch = render({ installs: new Map([[null, { omp: '18.0.0', watch: '1.0.0', at: now }]]), sessions: [session('t1', { status: 'blocked' })] });
assert.match(knownMatch.text, /Loaded Watch 1.0.0 · matches installed/);
assert.match(knownMatch.text, /Status blocked/);
assert(!knownMatch.text.includes('Restart OMP to load'));
const failedInstall = render({ installs: new Map([[null, { omp: '0.0.0', watch: '0.0.0', error: 'failed', at: now }]]), sessions: [session('t1')] });
assert(!failedInstall.text.includes('differs from installed'));
assert.match(failedInstall.text, /Installed versions unavailable/);

const paged = render({ sessions: Array.from({ length: 45 }, (_, i) => session(`t${String(i).padStart(2, '0')}`)) });
assert.match(paged.text, /Feed coverage 45\/45/);
assert.equal([...paged.actions.keys()].filter(id => id.startsWith('fleet-open-')).length, 20);
paged.actions.get('fleet-next-null')();
const next = render({ sessions: paged.ui.sessions, state: paged.ui.state });
assert(next.labels.includes('t20 · Untitled session'));
assert(!next.labels.includes('t00 · Untitled session'));
assert.equal([...next.actions.keys()].filter(id => id.startsWith('fleet-open-')).length, 20);
assert.match(render().text, /No machines or OMP sessions available/);
console.log('PASS: Fleet grouping, coverage, feed health, version uncertainty, terminal actions and paging');

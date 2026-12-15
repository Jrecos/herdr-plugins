import assert from 'node:assert/strict';
import { mock } from 'bun:test';

function box() {
  const node = { children: [] };
  const proxy = new Proxy(node, { get(target, property) {
    if (property in target) return target[property];
    return (...args) => {
      if (property === 'child') target.children.push(args[0]);
      return proxy;
    };
  } });
  return proxy;
}
mock.module('gpui-kit', () => ({ div: box }));
mock.module('gpui-base', () => ({ h_flex: box, v_flex: box }));
const { usage } = await import('./usage.js');
const now = 1700000000000;
const worker = (id, extra = {}) => ({ id, parent: null, status: 'working', model: 'test-model', cost: 0, tokens: 0, window: 100, ...extra });
const session = (address, workers = [], extra = {}) => ({ address, machine: null, omp: true,
  title: 'Example', status: 'working', snapshot: { updated: now, workers }, ...extra });
function render(extra = {}) {
  const actions = new Map(), inspected = [];
  const ui = { now, sessions: [], state: {}, selected: null,
    t: { raised: 'raised', accent: 'accent', muted: 'muted', dim: 'dim', border: 'border', working: 'working', blocked: 'blocked' },
    age: ms => `${Math.floor(ms / 1000)}s`,
    text: (label, color) => Object.assign(box(), { label, color }),
    button: (id, label, action) => {
      assert(!actions.has(id), `Duplicate action ${id}`);
      actions.set(id, action);
      return Object.assign(box(), { label });
    }, select: address => inspected.push(address), ...extra };
  const rows = usage(ui);
  const labels = [];
  function collect(node) {
    if (typeof node.label === 'string') labels.push(node.label);
    for (const child of node.children ?? []) collect(child);
  }
  rows.forEach(collect);
  return { ui, rows, labels, text: labels.join('\n'), actions, inspected };
}
const order = view => [...view.actions.keys()].filter(id => id.startsWith('usage-inspect-'));

const machines = [
  session('t1', [worker('root', { cost: 1, tokens: 900, window: 10000 }),
    worker('child', { parent: 'root', cost: 2, tokens: 8000, window: 10000 })]),
  session('remote/t1', [worker('remote-root', { tokens: 90 })], { machine: 'dev' }),
  session('t2', [worker('foreign', { cost: 100 })], { omp: false, title: 'Not OMP' }),
];
const fleet = render({ sessions: machines });
assert.equal(fleet.labels[0], 'Est. $3.00 USD · 2 OMP sessions · 3 reported workers');
assert.equal(fleet.labels[1], 'Highest context · 90% · 90 / 100 tokens · remote/t1 / remote-root');
assert.match(fleet.text, /Local machine\n1 session · 2 workers\nEst. \$3.00 USD\n80% peak/);
assert.match(fleet.text, /dev\n1 session · 1 worker\nEst. \$0.00 USD\n90% peak/);
assert(!fleet.text.includes('Not OMP'));
assert(!fleet.text.includes('foreign'));
assert.match(fleet.text, /not billing/);
assert.deepEqual(order(fleet), ['usage-inspect-t1', 'usage-inspect-remote/t1']);
assert(!fleet.text.includes('Own estimated'), 'Workers start collapsed unless selected');
fleet.actions.get('usage-sort-context')();
const byContext = render({ sessions: machines, state: fleet.ui.state });
assert.deepEqual(order(byContext), ['usage-inspect-remote/t1', 'usage-inspect-t1']);
byContext.actions.get('usage-sort-cost')();
assert.deepEqual(order(render({ sessions: machines, state: fleet.ui.state })), order(fleet));

fleet.actions.get('usage-inspect-remote/t1')();
assert.deepEqual(fleet.inspected, ['remote/t1']);
fleet.actions.get('usage-workers-t1')();
const expanded = render({ sessions: machines, state: fleet.ui.state });
assert.match(expanded.text, /child · test-model/);
assert.match(expanded.text, /8,000 \/ 10,000 tokens · 80% context warning/);
assert.match(expanded.text, /Own estimated \$1.00 USD/);
assert.match(expanded.text, /Own estimated \$2.00 USD/);
expanded.actions.get('usage-workers-t1')();
assert(!render({ sessions: machines, state: fleet.ui.state }).text.includes('Own estimated'));
const selected = render({ sessions: machines, selected: machines[1] });
assert.match(selected.text, /90 \/ 100 tokens · 90% near exhaustion/);
assert.match(selected.text, /Own estimated \$0.00 USD/);
selected.actions.get('usage-workers-remote/t1')();
assert(!render({ sessions: machines, selected: machines[1], state: selected.ui.state }).text.includes('Own estimated'));

const incomplete = render({ sessions: [
  session('t1', [], { snapshot: null, reason: 'No OMP feed' }),
  session('dev/t2', [], { machine: 'dev', snapshot: null, reason: 'Stale OMP feed' }),
  session('dev/t3', [], { machine: 'dev', snapshot: { updated: now, truncated: true,
    workers: [worker('root', { cost: 1, tokens: null, window: null })] } }),
  session('t4', [worker('root', { cost: null, tokens: 0 })]),
] });
assert.equal(incomplete.labels[0], 'Est. $1.00 USD · partial · 4 OMP sessions · 2 reported workers');
assert.match(incomplete.labels[2], /1 cost missing/);
assert.match(incomplete.labels[2], /1 context missing/);
assert.match(incomplete.labels[2], /1 missing feed/);
assert.match(incomplete.labels[2], /1 stale feed/);
assert.match(incomplete.labels[2], /1 truncated snapshot/);
assert.match(incomplete.text, /Highest context · 0% · 0 \/ 100 tokens · t4 \/ root/);
assert.match(incomplete.text, /No OMP feed/);
assert.match(incomplete.text, /Stale OMP feed/);
assert(!incomplete.actions.has('usage-workers-t1'));

const unknown = session('t9', [worker('unknown', { cost: null, tokens: null, window: 0 })]);
const zero = session('t2', [worker('zero')]);
const tied = session('t1', [worker('zero')]);
for (const sort of ['cost', 'context']) {
  assert.deepEqual(order(render({ sessions: [unknown, zero, tied], state: { sort } })),
    ['usage-inspect-t1', 'usage-inspect-t2', 'usage-inspect-t9']);
}
const allUnknown = render({ sessions: [unknown], selected: unknown });
assert.match(allUnknown.labels[0], /^Estimate unknown/);
assert.match(allUnknown.text, /Highest context · unknown/);
assert.match(allUnknown.text, /\? \/ \? tokens · context unknown/);
assert.match(allUnknown.text, /Own estimated USD unknown/);
const allZero = render({ sessions: [zero], selected: zero });
assert.equal(allZero.labels[0], 'Est. $0.00 USD · 1 OMP session · 1 reported worker');
assert.match(allZero.text, /0 \/ 100 tokens · 0% context/);
assert(!allZero.labels[0].includes('partial'));
const precise = session('t1', [worker('root', { cost: 0.123456789, tokens: 12345, window: 20000 })]);
assert.match(render({ sessions: [precise], selected: precise }).text, /Own estimated \$0.1235 USD/);
assert.match(render({ sessions: [precise], selected: precise }).text, /12,345 \/ 20,000 tokens/);
const missingContext = render({ sessions: [session('t1', [worker('root', {cost: 3, tokens: null})])] });
assert(!missingContext.labels[0].includes('partial'));
assert.match(missingContext.text, /1 context missing/);
const emptyWorkers = session('t1');
assert.match(render({ sessions: [emptyWorkers], selected: emptyWorkers }).text, /No worker usage reported/);
for (const sessions of [[], [session('t1', [], { omp: false })]]) {
  const empty = render({ sessions });
  assert.match(empty.text, /No OMP sessions available/);
  assert.equal(empty.actions.size, 0);
}
console.log('PASS: Usage totals, host grouping, own costs, context, incomplete feeds, zero, sorting and drilldown');

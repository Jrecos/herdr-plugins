import assert from 'node:assert/strict';
import { mock } from 'bun:test';

function box() {
  const node = { items: [], styles: new Map() };
  const proxy = new Proxy(node, { get(target, property) {
    if (property in target) return target[property];
    return (...args) => {
      if (property === 'child') target.items.push(args[0]);
      else if (property === 'children') target.items.push(...args[0]);
      else target.styles.set(property, args);
      return proxy;
    };
  } });
  return proxy;
}
mock.module('gpui-kit', () => ({ div: box }));
mock.module('gpui-base', () => ({ h_flex: box, v_flex: box }));
const reads = [];
const point = (day, requests, cost = 0) => ({ day, requests, cost });
const activity = { today: '2026-12-14', days: [point('2025-12-14', 123, 999), point('2025-12-15', 40, 5),
  point('2026-11-14', 2, 3), point('2026-11-15', 3, 2), point('2026-12-14', 1, 7)] };
mock.module('./usage-activity.js', () => ({ readActivity: async () => activity }));
mock.module('./usage-quotas.js', () => ({ readQuotas: async () => [
  {provider:'Example', accounts:2, windows:[{label:'5h',fraction:0.8},{label:'7d',fraction:0.4}]}] }));
const { calendar } = await import('./usage-overview.js');
const history = calendar(activity);
assert.equal(history.year, '$17.00 · 46 requests');
assert.equal(history.month, '$9.00 · 4 requests');
assert.equal(history.busiest, '2026-12-14 · $7.00 · 1 request');
assert.equal(history.longest, 2);
assert.equal(history.rows[0].length, 58);
assert.equal(history.rows[1].length, 57);
assert.match(calendar({today:activity.today,days:[point(activity.today,2)]}).busiest,/2 requests/);
assert.equal(calendar({today:activity.today,days:[]}).busiest, 'No activity yet');
mock.module('./usage-report.js', () => ({ readUsage: (machine, mode) => new Promise((resolve, reject) => {
  reads.push({ machine, mode, resolve, reject });
}) }));
const { usage, initUsage, setUsageActive, tickUsage } = await import('./usage.js');
const tasks = [];
let notified = 0;
const cx = { spawn: fn => tasks.push(fn(cx)), notify: () => notified++ };
const t = { foreground: 'foreground', accent: 'accent', muted: 'muted', dim: 'dim',
  blocked: 'blocked', raised: 'raised', border: 'border', working: 'working' };
function view(extra = {}) {
  const actions = new Map(), inspected = [];
  const ui = { t, state: initUsage(), selected: null, sessions: [], machines: [], now: Date.now(), ...extra,
    text: (value, color) => box().text_color(color).child(value), age: () => '0s',
    button: (id, label, action, active) => {
      assert(!actions.has(id), `Duplicate action ${id}`);
      actions.set(id, { action: () => action(cx), active });
      return box().child(label);
    }, select: address => inspected.push(address) };
  const rows = usage(ui), labels = [], lines = [];
  function collect(node) {
    if (typeof node === 'string') { labels.push(node); return; }
    if (node.styles.has('whitespace_normal')) lines.push(node);
    node.items.forEach(collect);
  }
  rows.forEach(collect);
  return { ui, actions, lines, text: labels.join('\n'), inspected };
}
const click = (v, id) => { assert(v.actions.has(id), id); v.actions.get(id).action(); };
const settle = async () => { await Promise.all(tasks.splice(0)); };
const start = (v) => { setUsageActive(v.ui.state, true); tickUsage(v.ui, cx); };
const rerender = v => view({ ...v.ui, now: Date.now() });

const initial = view({ selected: { machine: 'selected-host' }, machines: [{ name: null }, { name: 'unused-host' }] });
assert.match(initial.text, /Loading provider limits/);
assert(initial.actions.get('usage-host-1').active);
assert(initial.actions.get('usage-mode-overview').active);
assert.equal(reads.length, 0, 'Rendering does not execute commands');
start(initial);
await settle();
const summary = rerender(initial);
assert.match(summary.text, /Example · 5h · 20% left/);
assert.match(summary.text, /53 weeks/);
assert.match(summary.text, /4 active days/);
assert(summary.text.includes(history.month));
click(summary, 'usage-mode-usage');
assert.equal(reads.length, 1);
assert.equal(reads[0].machine, 'selected-host');
assert.equal(reads[0].mode, 'usage');
for (let i = 0; i < 3; i++) tickUsage(initial.ui, cx);
click(rerender(initial), 'usage-refresh');
assert.equal(reads.length, 1, 'Polling and Refresh do not duplicate an in-flight read');
const capacity = `  capacity: 5h → ${'account capacity/reset details '.repeat(35)}`;
const report = `Usage · fetched 14s ago\n\nAnthropic — 1 account\n  ● a*** · plan: Team\n      ● Claude 5 Hour   ██░░  50.0% used · resets in 4h\n${capacity}`;
reads[0].resolve(report);
await settle();
const ready = rerender(initial);
assert.match(ready.text, /██░░  50.0% used/);
assert(ready.text.includes(capacity), 'Capacity text is not truncated');
assert(ready.lines.some(node => node.items[0] === ' '), 'Blank report lines remain present');
assert.equal(ready.lines.find(node => node.items[0] === 'Anthropic — 1 account').styles.get('text_color')[0], t.accent);
assert(ready.lines.every(node => !node.styles.has('truncate')));
assert(ready.lines.every(node => node.styles.get('font_family')[0] === 'JetBrains Mono'));
tickUsage(initial.ui, cx);
assert.equal(reads.length, 1, 'Completed reports use the existing polling interval');
click(ready, 'usage-mode-stats');
assert.equal(reads.at(-1).mode, 'stats');
assert(rerender(initial).actions.get('usage-mode-stats').active);
reads.at(-1).resolve('Overall:\n  42 requests\nBy Model:\n  synthetic-model');
await settle();
assert.match(rerender(initial).text, /Overall:\n  42 requests\nBy Model:/);
click(rerender(initial), 'usage-refresh');
const staleStats = reads.at(-1);
click(rerender(initial), 'usage-host-2');
assert.equal(reads.at(-1).machine, 'unused-host', 'Other hosts load only after selection');
const hostRequest = reads.at(-1);
staleStats.resolve('OLD HOST REPORT');
await tasks.splice(0, 1)[0];
assert(!rerender(initial).text.includes('OLD HOST REPORT'));
hostRequest.reject(new Error('secret account credential must not appear'));
await settle();
assert.match(rerender(initial).text, /Cannot read the native OMP report/);
assert(!rerender(initial).text.includes('secret'));
click(rerender(initial), 'usage-refresh');
reads.at(-1).resolve(' \n');
await settle();
assert.match(rerender(initial).text, /No native OMP report available/);

click(rerender(initial), 'usage-refresh');
const inactive = reads.at(-1), beforeLeave = notified;
setUsageActive(initial.ui.state, false);
inactive.resolve('HIDDEN REPORT');
await settle();
assert.equal(notified, beforeLeave, 'An inactive completion does not notify');
assert(!initial.ui.state.report.includes('HIDDEN REPORT'));
const count = reads.length;
tickUsage({ ...initial.ui, now: Date.now() + 120000 }, cx);
assert.equal(reads.length, count, 'Inactive views do not poll');
start(initial);
const resumed = reads.at(-1);
click(rerender(initial), 'usage-mode-sessions');
resumed.resolve('SUPERSEDED REPORT');
await settle();
assert.match(rerender(initial).text, /No sessions available/);
assert(!rerender(initial).actions.has('usage-refresh'));
tickUsage({ ...initial.ui, now: Date.now() + 120000 }, cx);
assert.equal(reads.at(-1), resumed, 'Sessions mode never polls accounts');

const other = view({ machines: [{name: 'empty-session-host'}] });
start(other);
await settle();
click(rerender(other), 'usage-mode-usage');
assert.equal(reads.at(-1).machine, null, 'No sessions defaults to local');
assert.equal(reads.at(-1).mode, 'usage', 'Watch views keep independent modes');
assert.match(other.text, /empty-session-host/);
reads.at(-1).resolve('Local native report');
await settle();
assert.match(rerender(other).text, /Local native report/);
assert.equal(initial.ui.state.mode, 'sessions');
const session = { address: 't1', machine: null, omp: true, title: 'Synthetic session', status: 'working',
  snapshot: { updated: Date.now(), workers: [{ id: 'root', parent: null, model: 'fixture-model', status: 'working',
    cost: 1, tokens: 50, window: 100 }] } };
const sessions = view({ state: initial.ui.state, sessions: [session], selected: session });
assert.match(sessions.text, /fixture-model/);
assert.match(sessions.text, /50 \/ 100 tokens/);
click(sessions, 'usage-inspect-t1');
assert.deepEqual(sessions.inspected, ['t1']);
click(sessions, 'usage-mode-usage');
assert.equal(reads.at(-1).machine, 'unused-host', 'Sessions mode preserves the explicitly selected report host');
reads.at(-1).resolve('Restored native report');
await settle();
assert.match(rerender(sessions).text, /Restored native report/);
console.log('PASS: native reports, wrapping, host/mode selection, isolated state, stale reads, safe errors and shipped Sessions view');

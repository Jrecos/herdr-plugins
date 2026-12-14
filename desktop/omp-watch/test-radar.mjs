import assert from 'node:assert/strict';
import { mock } from 'bun:test';

// Exercise the view and its actions without a live Herdr session or user data.
function makeElement() {
  const node = { children: [], props: {} };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === 'child') target.children.push(args[0]);
      else if (key === 'children') target.children.push(...args[0]);
      else target.props[key] = args;
      return proxy;
    };
  } });
  return proxy;
}
mock.module('gpui-kit', () => ({ div: makeElement }));
mock.module('gpui-base', () => ({ h_flex: makeElement, v_flex: makeElement }));
const { radar } = await import('./radar.js');
const now = 1700001000000;
const worker = (id = 'Main', patch = {}) => ({ id, parent: id === 'Main' ? null : 'Main', status: 'working',
  started: now - 900000, ended: null, tool: null, ...patch });
const event = (kind, label, ago, id = 'Main') => ({ kind, label, at: now - ago, worker: id });
const call = (tool, ago, state = 'running', patch = {}) => ({ id: `${tool}-${ago}`, worker: 'Main', tool,
  intent: null, file: null, start: now - ago, end: state === 'running' ? null : now - ago + 100, state, ...patch });
const session = (patch = {}, snapshot = {}) => ({ address: 'relay/t1', machine: 'relay', status: 'working', omp: true,
  snapshot: { updated: now, workers: [worker()], events: [], ...snapshot }, ...patch });
function render(sessions, state = {}) {
  const actions = new Map();
  const jumps = [];
  const ui = { now, sessions, state, t: { muted: 'muted', done: 'done', working: 'working', blocked: 'blocked' },
    age: ms => `${Math.floor(ms / 1000)}s`, text: label => makeElement().child(label),
    button: (id, label, action) => { actions.set(id, action); return makeElement().child(label); },
    openTab: (...args) => jumps.push(args), peek: address => jumps.push(['terminal', address]) };
  const rows = radar(ui);
  const labels = [];
  function visit(node) {
    if (typeof node === 'string') labels.push(node);
    else for (const child of node.children) visit(child);
  }
  rows.forEach(visit);
  return { rows, labels, actions, jumps };
}
const has = (view, value) => view.labels.some(label => label.includes(value));

// Heartbeat freshness must not reset the age of actual work, including children.
let view = render([session({}, { workers: [worker(), worker('Scout')],
  events: [event('result', 'read', 200000), event('tool', 'search · Looking', 240000, 'Scout')] })]);
assert(has(view, 'Radar · 2 suspected issues'));
assert(has(view, '200s quiet'));
assert(has(view, '240s quiet'));
assert(has(view, 'relay · relay/t1 · worker Scout'));
view.actions.get('radar-cards-relay/t1-Scout')();
view.actions.get('radar-terminal-relay/t1-Scout')();
assert.deepEqual(view.jumps, [['Cards', 'relay/t1'], ['terminal', 'relay/t1']]);

const errors = [event('error', 'read', 80000), event('error', 'read', 70000), event('error', 'read', 60000)];
view = render([session({}, { events: [...errors, event('error', 'write', 50000)],
  calls: undefined })]);
assert(has(view, 'Repeated failures'));
assert(has(view, 'read · 3 failures'));
assert.equal(view.actions.size, 2, 'one alert for the worker rather than one for every error');
assert(has(view, 'legacy feed'));
assert(!has(render([session({}, { events: [...errors, event('result', 'read', 1000)] })]), 'Repeated failures'));
assert(!has(render([session({}, { events: errors.map(e => ({ ...e, at: now - 700000 })) })]), 'Repeated failures'));
assert(!has(render([session({}, { workers: [worker('Main', { started: now - 10000 })], events: errors })]), 'Repeated failures'));

// Calls carry duration and outcomes; mirrored events must not double the count.
const failedCalls = [call('read', 80000, 'error'), call('read', 70000, 'error'), call('read', 60000, 'error')];
view = render([session({}, { events: errors, calls: failedCalls })]);
assert(has(view, 'read · 3 failures'));
assert(!has(view, '6 failures'));
assert(!has(render([session({}, { calls: [...failedCalls, call('read', 1000, 'ok')] })]), 'Repeated failures'));
assert(!has(render([session({}, { calls: failedCalls.slice(0, 2), events: errors })]), 'Repeated failures'));
view = render([session({}, { calls: [call('bash', 180000, 'running', { intent: 'Building target' })] })]);
assert(has(view, 'Long-running tool'));
assert(has(view, '180s running'));
assert(has(view, 'bash · running · Building target'));
assert(!has(view, 'Suspected stall'));
assert(has(render([session({}, { calls: [call('read', 119999)] })]), 'Radar · 0 suspected issues'));
assert(!has(render([session({}, { calls: [call('read', 180000, 'ok')] })]), 'Long-running tool'));
assert(!has(render([session({}, { workers: [worker('Main', { started: now - 10000 })], calls: [call('read', 180000)] })]), 'Long-running tool'));

// Resolved, idle, human-blocked and stale feeds cannot generate actionable alarms.
for (const status of ['idle', 'done', 'blocked']) {
  assert(has(render([session({ status }, { events: errors, calls: failedCalls })]), 'Radar · 0 suspected issues'));
  const parallel = render([session({ status }, { workers: [worker(), worker('Builder')],
    calls: [call('bash', 180000, 'running', { worker: 'Builder' })] })]);
  assert(has(parallel, 'Long-running tool') && has(parallel, 'worker Builder') && !has(parallel, 'worker Main'));
  assert(has(render([session({}, { workers: [worker('Main', { status })], events: errors })]), 'Radar · 0 suspected issues'));
}
assert(has(render([session({}, { review: { title: 'Review' }, events: errors })]), 'Radar · 0 suspected issues'));
assert(has(render([session({}, { workers: [worker('Main', { tool: 'ask' })] })]), 'Radar · 0 suspected issues'));
assert(has(render([session({}, { updated: now - 90001, events: errors })]), 'not assessed'));
assert(has(render([session({}, { updated: now + 90001, events: errors })]), 'not assessed'));
assert(has(render([session({ snapshot: null })]), 'not assessed'));
assert(!has(render([session({ omp: false, snapshot: null })]), 'not assessed'));
assert(has(render([]), 'No actionable signals'));
const truncated = render([session({}, { truncated: true, calls: [],
  workers: [worker('Main', { tool: 'bash', toolStarted: now - 240000 })] })]);
assert(has(truncated, 'Long-running tool') && !has(truncated, 'Suspected stall'));
assert(has(render([session({}, { workers: [worker('Main', { ended: now - 1000 })] })]), 'Radar · 0 suspected issues'));
assert(has(render([session({}, { events: [event('result', 'Approval closed', 1000)] })]), 'Radar · 0 suspected issues'));

// Ranking is cross-session, deterministic and paginated instead of flooding the panel.
const many = Array.from({ length: 20 }, (_, i) => session({ address: `t${i}`, machine: null }));
many.push(session({ address: 'tools/t1' }, { calls: [call('build', 120000)] }));
many.push(session({ address: 'errors/t1' }, { events: errors }));
const state = {};
view = render(many, state);
assert.equal(view.labels.filter(label => label === 'Repeated failures').length, 1);
assert(view.labels.indexOf('Repeated failures') < view.labels.indexOf('Long-running tool'));
assert(view.labels.indexOf('Long-running tool') < view.labels.indexOf('Suspected stall'));
assert.equal([...view.actions.keys()].filter(id => id.startsWith('radar-cards-')).length, 12);
view.actions.get('radar-next')();
assert.equal(state.radarPage, 1);
assert.equal([...render(many, state).actions.keys()].filter(id => id.startsWith('radar-cards-')).length, 10);
render([], state);
assert.equal(state.radarPage, 0);
console.log('PASS: radar work clocks, worker evidence, retry resolution, compatibility, human/stale suppression, ranking, bounded rows and navigation');

import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { record } from './extension/herdr-watch.js';

const context = id => ({ agent: { id, kind: id === 'Main' ? 'main' : 'sub', parentId: 'Main' },
  isIdle: () => false, getContextUsage: () => null, sessionManager: {} });
const fresh = () => ({ workers: [], events: [], session: 'fixture' });
const data = fresh();
const send = (type, fields, at, id = 'Main', target = data) => record(target, { type, ...fields }, context(id), at);
const start = (toolCallId, toolName = 'read', args = {}) => ({ toolCallId, toolName, args });
const first = start('private-upstream-id', 'read', { i: 'Reading module source', path: '/home/private-client/src/cards.js:2-9', token: 'NEVER_STORE' });
send('tool_execution_start', first, 1000);
send('tool_execution_start', start('second', 'write', { i: 'Writing fixture', path: '/workspace/tests/fixture.js', content: 'NEVER_STORE' }), 1100);
send('tool_execution_start', first, 1200);
assert.equal(data.calls.length, 2, 'duplicate start does not add a card');
assert.equal(data.workers[0].tools, 2);
assert.deepEqual(data.calls[0], { id: 'c1', worker: 'Main', tool: 'read', intent: 'Reading module source', file: 'cards.js', start: 1000, end: null, state: 'running' });
send('tool_execution_end', { ...first, result: { content: 'NEVER_STORE' } }, 1400);
assert.equal(data.calls[0].state, 'ok');
assert.equal(data.calls[1].state, 'running', 'overlapping second call stays current');
assert.equal(data.workers[0].tool, 'write');
send('tool_execution_end', { ...first, isError: true }, 1500);
assert.equal(data.calls[0].state, 'ok', 'duplicate end cannot rewrite outcome');
send('tool_execution_end', { ...start('second', 'write'), isError: true }, 1600);
assert.equal(data.calls[1].state, 'error');
assert.equal(data.calls[1].end, 1600);
send('tool_execution_end', start('reordered'), 1700);
send('tool_execution_start', start('reordered'), 1800);
assert.equal(data.calls.at(-1).state, 'ok', 'end before start never reopens a call');
assert.equal(data.workers[0].tool, null);
send('tool_execution_start', start('interrupted'), 2000);
send('agent_end', { messages: [{ role: 'assistant', stopReason: 'aborted' }] }, 2200);
assert.deepEqual([data.calls.at(-1).state, data.calls.at(-1).end], ['interrupted', 2200]);
send('tool_execution_end', start('interrupted'), 2300);
assert.equal(data.calls.at(-1).state, 'interrupted');
send('tool_execution_start', start('restart'), 2400);
send('agent_start', {}, 2500);
assert.equal(data.calls.at(-1).state, 'interrupted', 'new turn closes abandoned calls');
send('tool_execution_start', start('private-upstream-id'), 2600, 'Worker');
assert.equal(data.calls.at(-1).worker, 'Worker', 'worker-local correlation IDs cannot collide');
assert.notEqual(data.calls.at(-1).id, data.calls[0].id);

for (const [tool, args, file, intent] of [
  ['edit', { path: '/work/src/module.js', i: 'Editing module' }, 'module.js', 'Editing module'],
  ['read', { path: '/work/src/module.js:2-9:raw', i: 'Reading module' }, 'module.js', 'Reading module'],
  ['read', { path: '/private/.env', i: 'Reading configuration' }, null, 'Reading configuration'],
  ['write', { path: '/private/credentials.json', i: 'Updating configuration', content: 'SECRET_VALUE' }, null, 'Updating configuration'],
  ['read', { path: 'https://example.test/private.js', i: 'Reading reference' }, null, 'Reading reference'],
  ['read', { path: '/work/module.js', i: 'Reviewing read/write behavior' }, 'module.js', 'Reviewing read/write behavior'],
  ['read', { path: '/work/*.js', i: 'Reading modules' }, null, 'Reading modules'],
  ['read', { path: '/work/a.js;/work/b.js', i: 'Reading modules' }, null, 'Reading modules'],
  ['bash', { path: '/work/module.js', command: 'cat PRIVATE_FILE', i: 'Inspecting module' }, null, 'Inspecting module'],
]) {
  const fixture = fresh();
  send('tool_execution_start', start('sensitive-correlation', tool, args), 1000, 'Main', fixture);
  assert.equal(fixture.calls[0].file, file);
  assert.equal(fixture.calls[0].intent, intent);
  const json = JSON.stringify(fixture);
  for (const secret of ['sensitive-correlation', '/private', '/work', 'https://', 'SECRET_VALUE', 'PRIVATE_FILE']) assert(!json.includes(secret), secret);
  assert.deepEqual(Object.keys(fixture.calls[0]).sort(), ['id', 'worker', 'tool', 'intent', 'file', 'start', 'end', 'state'].sort());
}
for (const secret of ['private-client', '/home/', 'NEVER_STORE', 'private-upstream-id']) assert(!JSON.stringify(data).includes(secret), secret);
const activity = fresh();
send('tool_execution_start', start('b1', 'eval', { code: 'await browser.open({url:"https://PRIVATE"})' }), 1, 'Main', activity);
send('tool_execution_start', start('b2', 'eval', { code: 'print("PRIVATE")' }), 2, 'Main', activity);
assert.equal(activity.calls[0].browser, true);
assert.equal(activity.calls[1].browser, undefined);
assert(!JSON.stringify(activity).includes('PRIVATE'));
const bounded = fresh();
send('tool_execution_start', start('active'), 1, 'Main', bounded);
for (let i = 0; i < 105; i++) {
  const fields = start(`finished-${i}`);
  send('tool_execution_start', fields, 10 + i * 2, 'Main', bounded);
  send('tool_execution_end', fields, 11 + i * 2, 'Main', bounded);
}
assert.equal(bounded.calls.length, 100);
assert.equal(bounded.calls[0].state, 'running', 'completed calls are evicted before active calls');
assert(bounded.truncated);
const retained = bounded.calls.map(call => call.id);
send('tool_execution_end', { ...start('finished-0'), isError: true }, 999, 'Main', bounded);
assert.deepEqual(bounded.calls.map(call => call.id), retained, 'late duplicate end cannot resurrect an evicted call');
send('tool_execution_start', start('finished-0'), 1000, 'Main', bounded);
assert.deepEqual(bounded.calls.map(call => call.id), retained, 'late duplicate start cannot resurrect an evicted call');
for (const endFirst of [true, false]) {
  const resumed = fresh();
  const step = (type, at) => send(type, start('delayed'), at, 'Main', resumed);
  step('tool_execution_start', 1100);
  if (endFirst) step('agent_end', 1200);
  step('agent_start', 1300);
  step('tool_execution_end', 1400);
  assert.deepEqual(resumed.calls.map(c => c.state), ['interrupted']);
  assert.equal(resumed.workers[0].tool, null);
}
for (const path of ['.ssh/id_ecdsa', 'server.key', 'cert.pem', 'kubeconfig', 'deploy/htpasswd', '/home/user/.docker/config.json']) {
  const sample = fresh();
  send('tool_execution_start', start('test', 'read', { path }), 1000, 'Main', sample);
  assert.equal(sample.calls[0].file, null);
}
const overflow = fresh();
for (let i = 0; i < 110; i++) send('tool_execution_start', start(`active-${i}`), i, 'Main', overflow);
assert.equal(overflow.calls.length, 100);
send('agent_end', {}, 200, 'Main', overflow);
assert(overflow.calls.every(call => call.state === 'interrupted' && call.end === 200));

// Render the real view with the same minimal GPUI adapter as the existing refresh test.
function element() {
  const node = { children: [], id: null };
  const proxy = new Proxy(node, { get(target, method) {
    if (method === 'children') return target.children;
    if (method === 'node') return target;
    return value => {
      if (method === 'child') target.children.push(value);
      else if (method === 'children') target.children.push(...value);
      else if (method === 'id') target.id = value;
      return proxy;
    };
  } });
  return proxy;
}
mock.module('gpui-kit', () => ({ div: element }));
mock.module('gpui-base', () => ({ h_flex: element, v_flex: element }));
const { cards } = await import('./cards.js');
const buttons = new Map(), opened = [];
const ui = { selected: { address: 'relay/t1', snapshot: data }, state: {}, now: 3000,
  t: { muted: 'muted', blocked: 'red', working: 'amber', done: 'green', raised: 'raised', dim: 'dim' },
  text: label => element().child(label), age: ms => `${ms}ms`, peek: address => opened.push(address),
  button(id, label, fn) { buttons.set(id, fn); return element().child(label); } };
const labels = rows => rows.flatMap(function flatten(row) {
  return typeof row === 'string' ? [row] : (row?.children ?? []).flatMap(flatten);
});
let output = labels(cards(ui));
assert(output.includes('Running · Worker Worker'));
assert(output.includes('Error · Worker Main'));
assert(!output.includes('File · cards.js'), 'completed cards start collapsed');
const toggle = [...buttons.keys()].find(id => id.endsWith('-c1'));
buttons.get(toggle)();
output = labels(cards(ui));
assert(output.includes('File · cards.js'));
assert(output.includes('400ms'), 'completed duration remains fixed');
assert(output.includes('Current call'));
const active = data.calls.at(-1);
active.state = 'ok'; active.end = 2900;
output = labels(cards(ui));
assert(output.includes('No intent reported'), 'an expanded running card stays expanded when it completes');
assert(!output.includes('Current call'));
buttons.get('cards-terminal')();
assert.deepEqual(opened, ['relay/t1']);
ui.selected = { address: 't2', snapshot: { session: 'other', calls: [data.calls[0]] } };
assert(!labels(cards(ui)).includes('File · cards.js'), 'expanded state belongs to its session');
ui.selected.snapshot = { calls: [] };
assert(labels(cards(ui)).some(label => label.startsWith('No tool activity yet')));
ui.selected.snapshot = {};
assert(labels(cards(ui)).some(label => label.includes('newer OMP Watch extension')));
ui.selected.snapshot = null;
ui.selected.reason = 'Stale OMP feed';
assert(labels(cards(ui)).includes('Stale OMP feed'));
ui.selected = null;
assert(labels(cards(ui)).some(label => label.startsWith('Select an OMP session')));
ui.selected = { address: 't1', snapshot: { ...bounded, workers: [{ id: 'Builder', status: 'working', tool: 'build' }] } };
assert(labels(cards(ui)).includes('Running · Worker Builder · details omitted'));
console.log('PASS: call lifecycle pairs, worker identity, privacy, bounded retention, card expansion, duration, terminal routing and legacy states');

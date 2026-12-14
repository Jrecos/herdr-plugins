import assert from 'node:assert/strict';
import { mock } from 'bun:test';

function element() {
  const node = { children: [] };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === 'child') target.children.push(args[0]);
      if (key === 'children') target.children.push(...args[0]);
      if (key === 'when' && args[0]) args[1](proxy);
      return proxy;
    };
  } });
  return proxy;
}
mock.module('gpui-kit', () => ({ div: element }));
mock.module('gpui-base', () => ({ h_flex: element, v_flex: element }));
const { board } = await import('./board.js');
const now = 1700001000000;
const todo = (title, status, phase = null) => ({ title, status, phase });
const worker = (id = 'Main', patch = {}) => ({ id, parent: id === 'Main' ? null : 'Main',
  status: 'working', ended: null, tool: null, intent: null, progress: null, ...patch });
const session = (address = 'relay/t1', patch = {}, snapshot = {}) => ({ address, machine: address.includes('/') ? address.split('/')[0] : null,
  title: 'Example project', feed: `/fictional/${address}.json`, omp: true, status: 'working',
  snapshot: { session: 'sample-session', updated: now, workers: [worker()], ...snapshot }, ...patch });
function render(sessions, state = {}, selected = sessions[0]) {
  const actions = new Map();
  const jumps = [];
  const rows = board({ sessions, state, selected, now,
    t: { accent: 'accent', blocked: 'blocked', working: 'working', done: 'done', muted: 'muted' },
    text: label => element().child(label),
    button: (id, label, fn) => { actions.set(id, fn); return element().child(label); },
    openTab: (...args) => jumps.push(args), peek: address => jumps.push(['terminal', address]) });
  function labels(node, result = []) {
    if (typeof node === 'string') result.push(node);
    else for (const child of node.children) labels(child, result);
    return result;
  }
  return { rows, labels: rows.flatMap(row => labels(row)), actions, jumps,
    cards: rows.filter(row => labels(row).includes('Session inspector')).map(row => labels(row)) };
}
const has = (view, label) => view.labels.some(value => value.includes(label));
const laneCards = view => {
  let lane;
  const result = {};
  for (const row of view.rows) {
    const strings = [];
    const visit = node => typeof node === 'string' ? strings.push(node) : node.children.forEach(visit);
    visit(row);
    if (['Waiting', 'Working', 'Review', 'Done'].includes(strings[0])) lane = strings[0];
    if (strings.includes('Session inspector')) (result[lane] ??= []).push(strings);
  }
  return result;
};

// Todo details become one worker card, not a card per todo or mirrored progress.
const working = worker('Builder', { todos: [todo('Read inputs', 'completed'), todo('Implement queue', 'in_progress', 'Build'),
  todo('Check cancellation', 'pending', 'Verify'), todo('Write report', 'pending')], progress: { total: 4, done: 1, current: 'Implement queue' } });
let view = render([session('relay/t1', {}, { workers: [working, working] })]);
assert.equal(view.cards.length, 1);
assert(has(view, 'Implement queue') && has(view, 'Phase · Build') && has(view, 'Next · Check cancellation · Verify'));
assert(has(view, '1/4 complete · 1 active · 2 pending'));
assert(!has(view, 'Legacy progress'));
assert.equal(laneCards(view).Working.length, 1);
const multiActive = render([session('t1', {}, { workers: [worker('Main', { todos: [
  todo('First active', 'in_progress'), todo('Second active', 'in_progress'), todo('Queued check', 'pending'),
] })] })]);
assert(has(multiActive, '1 more active todo'));
assert(has(multiActive, 'Next · Queued check'));
assert.equal(multiActive.cards.length, 1);
view.actions.get('board-inspect-relay%2Ft1-Builder')();
view.actions.get('board-peek-relay%2Ft1-Builder')();
assert.deepEqual(view.jumps, [['Inspector', 'relay/t1'], ['terminal', 'relay/t1']]);
assert(has(view, 'relay · relay/t1 · Example project'));

// Pending todos are waiting when idle, and never become done just because the worker ended.
view = render([session('t2', { status: 'idle' }, { workers: [worker('Main', { status: 'idle', todos: [todo('First queued', 'pending'), todo('Second queued', 'pending')] })] })]);
assert.equal(laneCards(view).Waiting.length, 1);
assert(has(view, 'Queued · First queued') && has(view, 'Next · Second queued'));
assert(has(view, 'local · t2'));
view = render([session('t2', { status: 'done' }, { workers: [worker('Main', { status: 'done', ended: now, todos: [todo('Unfinished', 'in_progress')] })] })]);
assert.equal(laneCards(view).Waiting.length, 1);
assert(has(view, 'unresolved or omitted todos'));
view = render([session('t2', { status: 'done' }, { workers: [worker('Main', { status: 'done', todos: [todo('Kept complete', 'completed')], todosOmitted: 8 })] })]);
assert.equal(laneCards(view).Waiting.length, 1);
assert(has(view, '8 omitted'));
view = render([session('t2', { status: 'done' }, { workers: [worker('Main', { status: 'done',
  todos: [todo('Retained complete task', 'completed')], todosOmitted: 8, progress: { done: 9, total: 9 } })] })]);
assert.equal(laneCards(view).Done.length, 1, 'omitted completed history does not move complete work to Waiting');
assert(has(view, '9/9 complete'));
assert(!has(view, 'Completion is not assumed'));

// Review is a root-only fact. Parallel children keep their own live status.
view = render([session('relay/t1', { status: 'blocked' }, { review: { title: 'Approve example plan' }, workers: [worker(), working] })]);
assert.equal(laneCards(view).Review.length, 1);
assert.equal(laneCards(view).Working.length, 1);
assert(has(view, 'Approve example plan'));
view.actions.get('board-plans-relay%2Ft1-Main')();
assert.deepEqual(view.jumps, [['Plans', 'relay/t1']]);
for (const patch of [{ status: 'blocked' }, { status: 'error' }, { tool: 'ask' }, { ended: now }]) {
  view = render([session('t1', {}, { workers: [worker('Child', patch)] })]);
  assert.equal(laneCards(view).Waiting.length, 1);
}
view = render([session('t1', { status: 'idle' }, { workers: [worker('Main', { todos: [todo('Verified', 'completed')] })] })]);
assert.equal(laneCards(view).Done.length, 1);
view = render([session('t1', { status: 'working' }, { workers: [worker('Main', { todos: [todo('Earlier task', 'completed')] })] })]);
assert.equal(laneCards(view).Working.length, 1, 'a completed todo must not override a running worker');

// Older feeds remain useful without inventing todos or activity for empty idle children.
view = render([session('t1', {}, { workers: [worker('Main', { progress: { done: 2, total: 5, current: 'Original progress' } }), worker('Quiet', { status: 'idle' })] })]);
assert.equal(view.cards.length, 1);
assert(has(view, 'Legacy progress · 2/5 · Original progress'));
view = render([session('t1', { status: 'done' }, { workers: [worker('Main', { status: 'done', progress: { done: 2, total: 5 } })] })]);
assert.equal(laneCards(view).Waiting.length, 1, 'a finished worker does not complete unresolved legacy progress');
view = render([session('t1', {}, { workers: [worker('Main', { todos: [] })] })]);
assert(has(view, 'No todos reported'));
assert(!has(view, 'Legacy feed'));

// Stale or absent data cannot masquerade as current task cards; non-OMP terminals do not count.
view = render([session('t1', { snapshot: null }), session('t2', {}, { updated: now - 90001 }),
  session('t3', {}, { updated: now + 90001 }), session('t4', { omp: false, snapshot: null })]);
assert.equal(view.cards.length, 0);
assert(has(view, '3 OMP feeds unavailable or stale'));
view = render([session('t1', {}, { truncated: true })]);
assert(has(view, '1 partial snapshot'));
assert.equal(render([session(), session()]).cards.length, 1);
view = render([session('t1'), session('relay/t1'), session('other/t1')]);
assert.equal(view.cards.length, 3, 'equal local terminal ids on different hosts are separate sessions');
assert(has(view, 'local · t1') && has(view, 'relay · relay/t1') && has(view, 'other · other/t1'));

// Pagination is bounded, counts cover all pages, and filtering/reused terminal sources reset it.
const sessions = Array.from({ length: 29 }, (_, i) => session(`node/t${String(i).padStart(2, '0')}`));
const state = {};
view = render(sessions, state);
assert.equal(view.cards.length, 12);
assert(has(view, 'Worker board · 29'));
view.actions.get('board-next')();
view = render(sessions, state);
assert.equal(state.boardPage, 1);
assert(has(view, '13–24 of 29'));
view.actions.get('board-next')();
view = render(sessions, state);
assert.equal(view.cards.length, 5);
view.actions.get('board-prev')();
assert.equal(state.boardPage, 1);
view.actions.get('board-selected')();
view = render(sessions, state, sessions[4]);
assert.equal(view.cards.length, 1);
assert.equal(state.boardPage, 0);
assert(has(view, 'node/t04'));
view = render(sessions, state, sessions[7]);
assert.equal(view.cards.length, 1);
assert(has(view, 'node/t07') && !has(view, 'node/t04'));
view.actions.get('board-all')();
view = render(sessions, state);
view.actions.get('board-next')();
const replaced = sessions.map((s, i) => i === 0 ? { ...s, snapshot: { ...s.snapshot, session: 'replacement' } } : s);
render(replaced, state);
assert.equal(state.boardPage, 0);
view = render(replaced, state);
view.actions.get('board-next')();
render(replaced.map((s, i) => i === 0 ? { ...s, feed: '/fictional/new-source.json' } : s), state);
assert.equal(state.boardPage, 0);
assert(has(render([], { boardScope: 'selected' }), 'Select an OMP session'));

// Expand retained todo details without creating more cards or carrying selection into a new source.
const expandedState = {};
const expandedSessions = [session('t1', {}, { workers: [working] })];
view = render(expandedSessions, expandedState);
assert(!has(view, 'Pending · Write report'));
view.actions.get('board-todos-t1-Builder')();
view = render(expandedSessions, expandedState);
assert(has(view, 'Active · Implement queue · Build'));
assert(has(view, 'Pending · Write report'));
assert(has(view, 'Done · Read inputs'));
assert.equal(view.cards.length, 1);
view.actions.get('board-todos-t1-Builder')();
assert(!has(render(expandedSessions, expandedState), 'Pending · Write report'));
view.actions.get('board-todos-t1-Builder')();
assert(!has(render([session('t1', {}, { session: 'different-session', workers: [working] })], expandedState), 'Pending · Write report'));

// Rendering and actions do not change reported worker or todo status.
const input = [session('t1', {}, { workers: [working] })];
const before = JSON.stringify(input);
view = render(input);
for (const action of view.actions.values()) action();
assert.equal(JSON.stringify(input), before);
console.log('PASS: derived lanes, real todo summaries, review ownership, legacy states, freshness, source isolation, pagination and read-only navigation');

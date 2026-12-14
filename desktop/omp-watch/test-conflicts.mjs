import assert from 'node:assert/strict';
import { mock } from 'bun:test';

function element() {
  const node = { children: [] };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === 'child') target.children.push(args[0]);
      else if (key === 'children') target.children.push(...args[0]);
      return proxy;
    };
  } });
  return proxy;
}
mock.module('gpui-kit', () => ({ div: element }));
mock.module('gpui-base', () => ({ h_flex: element, v_flex: element }));
const { conflicts, initConflicts } = await import('./conflicts.js');
const now = 1700001000000;
const edit = (patch = {}) => ({ worker: 'Main', tool: 'edit', paths: ['src/app.js'],
  start: now - 10000, end: now - 5000, state: 'ok', ...patch });
const session = (address = 't1', calls = [edit()], patch = {}, snapshot = {}) => ({ address,
  machine: address.includes('/') ? address.split('/')[0] : null, omp: true, title: 'Session',
  snapshot: { session: `session-${address}`, updated: now, project: { repo: 'repo-a', tree: 'tree-a', prefix: '' },
    workers: [{ id: 'Main' }, { id: 'Builder' }], calls, ...snapshot }, ...patch });
function render(sessions, state = initConflicts()) {
  const actions = new Map(), jumps = [], labels = [];
  const rows = conflicts({ now, sessions, state, t: { muted: '#999', working: '#ff0' },
    age: ms => `${ms / 1000}s`, text: label => element().child(label),
    button: (id, label, action) => { actions.set(id, action); return element().child(label); },
    openTab: (...args) => jumps.push(args) });
  function visit(node) {
    if (typeof node === 'string') labels.push(node);
    else for (const child of node.children) visit(child);
  }
  rows.forEach(visit);
  return { rows, labels, actions, jumps };
}
const has = (view, label) => view.labels.some(value => value.includes(label));
const riskCount = view => view.labels.filter(value => ['Shared checkout path', 'Same path in separate worktrees', 'Competing Git operations'].includes(value)).length;

let view = render([session(), session('t2')]);
assert(has(view, 'Conflicts · 1 potential risk'));
assert(has(view, 'Shared checkout path'));
assert(has(view, 'Execution intervals overlap'));
assert(has(view, 'not a confirmed file conflict'));
assert(has(view, 't1 · worker Main'));
assert(has(view, 't2 · worker Main'));
view.actions.get('conflicts-diffs-0-b')();
view.actions.get('conflicts-inspect-0-a')();
assert.deepEqual(view.jumps, [['Diffs', 't2'], ['Inspector', 't1']]);
view = render([session('t1', [edit(), edit({ worker: 'Builder' })])]);
assert.equal(riskCount(view), 1);
assert(has(view, 't1 · worker Builder'));
assert.equal(riskCount(render([session('t1', [edit(), edit({ start: now - 9000 })])])), 0,
  'a worker does not compete with its own calls');
assert.equal(riskCount(render([session(), session('t2', [edit()], {}, { session: 'session-t1' })])), 0,
  'duplicate reports of the same snapshot worker are not separate actors');

for (const other of [session('remote/t2'),
  session('t2', [edit()], {}, { project: { repo: 'other-repo', tree: 'tree-a', prefix: '' } }),
  session('t2', [edit({ paths: ['Src/app.js'] })]), session('t2', [edit({ paths: ['other/app.js'] })]),
  session('remote/t2', [edit()], { machine: null }), session('t2', [edit()], { machine: undefined })]) {
  assert.equal(riskCount(render([session(), other])), 0);
}
view = render([session('remote/t1'), session('remote/t2')]);
assert.equal(riskCount(view), 1);
assert(has(view, 'remote · same checkout'));
view = render([session(), session('t2', [edit()], {}, { project: { repo: 'repo-a', tree: 'tree-b', prefix: 'nested' } })]);
assert(has(view, 'Same path in separate worktrees'));
assert(has(view, 'not the same physical file'));
const isolated = edit({worker: 'Builder', project: {repo: 'repo-a', tree: 'isolated', prefix: ''}});
assert(has(render([session('t1', [edit(), isolated])]), 'Same path in separate worktrees'));
assert.equal(riskCount(render([session('t1', [edit(), {...isolated, project: {...isolated.project, repo: 'other'}}])])), 0);
assert.equal(riskCount(render([session(), session('t2', [edit({ paths: ['nested/src/app.js'] })], {},
  { project: { repo: 'repo-a', tree: 'tree-a', prefix: 'nested' } })])), 0,
  'paths are already repo-relative and must not be prefixed again');

view = render([session(), session('t2', [edit({ start: now - 4000, end: now - 1000 })])]);
assert(has(view, 'Sequential touches · no interval overlap'));
assert(!has(view, 'Execution intervals overlap'));
assert(has(render([session(), session('t2', [edit({ start: now - 5000, end: now - 1000 })])]), 'Sequential touches'));
view = render([session('t1', [edit({ start: now - 20000, end: null, state: 'running' })], {}, { updated: now - 10000 }),
  session('t2', [edit({ start: now - 9000, end: now - 1000 })])]);
assert(has(view, 'Sequential touches'), 'running intervals end at the last observed snapshot, not an invented later end');
assert(has(render([session('t1', [edit({ start: now - 700000, end: null, state: 'running' })]), session('t2')]), 'Execution intervals overlap'));
assert.equal(riskCount(render([session('t1', [edit({ start: now - 700000, end: now - 600001 })]), session('t2')])), 0);
for (const call of [edit({ start: now + 1 }), edit({ end: now + 1 }), edit({ end: now - 20000 }),
  edit({ state: 'error' }), edit({ state: 'interrupted' }),
  edit({ worker: 'Unknown' }), edit({ start: NaN })]) {
  assert.equal(riskCount(render([session('t1', [call]), session('t2')])), 0);
}
view = render([session('t1', [edit({ start: now - 30000, end: now - 20000 }), edit()]), session('t2')]);
assert.equal(riskCount(view), 1);
assert(has(view, 'Execution intervals overlap'));
assert(!has(view, 'Sequential touches'));

for (const paths of [['/src/app.js'], ['../src/app.js'], ['src/../app.js'], ['src//app.js'], ['src/./app.js'], ['src/app.js\n']]) {
  assert.equal(riskCount(render([session('t1', [edit({ paths })]), session('t2')])), 0);
}
view = render([session('t1', [edit({ file: 'src/app.js', paths: undefined, intent: 'PRIVATE PROMPT', args: 'PRIVATE ARGS' })]), session('t2')]);
assert(has(view, 'partial feeds'));
assert(!has(view, 'PRIVATE'));
assert.equal(riskCount(view), 0);
assert.equal(riskCount(render([session('t1', [edit({ tool: 'bash' })]), session('t2')])), 0);
assert.equal(riskCount(render([session('t1', [edit({ tool: 'write' })]), session('t2')])), 1);
const git = mutation => edit({ tool: 'bash', paths: undefined, git: mutation });
view = render([session('t1', [git('commit')]), session('t2', [git('reset')])]);
assert(has(view, 'Competing Git operations'));
assert(has(view, 'git commit / git reset · shared checkout'));
view = render([session('t1', [git('commit')]), session('t2', [git('push')], {},
  { project: { repo: 'repo-a', tree: 'tree-b', prefix: '' } })]);
assert(has(view, 'shared repository, separate worktrees'));
assert.equal(riskCount(render([session('t1', [git('status')]), session('t2', [git('reset')])])), 0);
assert.equal(riskCount(render([session('t1', [git('reset; PRIVATE')]), session('t2', [git('reset')])])), 0);

for (const updated of [now - 90001, now + 90001]) {
  view = render([session(), session('t2', [edit()], {}, { updated })]);
  assert.equal(riskCount(view), 0);
  assert(has(view, 'unavailable or stale'));
}
for (const snapshot of [{ calls: undefined }, { project: undefined }, { project: { repo: 'repo-a', tree: '', prefix: '' } }]) {
  assert(has(render([session('t1', [], {}, snapshot)]), 'legacy or unidentified'));
}
assert(has(render([session('t1', [], {}, { truncated: true })]), 'partial feeds'));
assert(!has(render([session('t1', [], { omp: false, snapshot: null })]), 'unavailable'));
assert(has(render([]), 'not a clean-worktree check'));

const many = Array.from({ length: 140 }, (_, i) => session(`t${i}`));
const state = initConflicts();
view = render(many, state);
assert(has(view, 'Assessment capped'));
assert.equal(riskCount(view), 10);
assert(view.rows.length < 20);
view.actions.get('conflicts-next')();
assert.equal(state.conflictsPage, 1);
assert.equal(riskCount(render(many, state)), 10);
render([], state);
assert.equal(state.conflictsPage, 0);
const dense = Array.from({ length: 80 }, (_, i) => session(`t${i}`,
  Array.from({ length: 100 }, () => edit({ paths: Array.from({ length: 16 }, (_, n) => `file-${n}`) }))));
assert(has(render(dense), 'Assessment capped'));
assert(riskCount(render(dense)) <= 10);
const sparse = Array.from({ length: 129 }, (_, i) => session(`t${i}`, [edit({ paths: [`file-${i}`] })]));
assert(has(render(sparse), 'Assessment capped'));
console.log('PASS: conflict risk identity, intervals, workers, worktrees, Git, coverage gaps, bounded assessment and navigation');

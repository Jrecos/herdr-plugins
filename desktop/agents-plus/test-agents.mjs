import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// Record visible text and clicks without loading the desktop host.
function element() {
  const node = {key: null, kids: [], child(value) {this.kids.push(value); return this;},
    children(values) {this.kids.push(...values); return this;},
    when(on, fn) {return on ? fn(this) : this;},
    id(value) {this.key = value; return this;},
    on_click(fn) {this.click = fn; return this;}};
  return new Proxy(node, {get: (target, key) => key in target ? target[key] : function() {return this;}});
}
const walk = node => node && typeof node === 'object' ? [node, ...node.kids.flatMap(walk)] : [];
const text = node => node && typeof node === 'object' ? node.kids.map(text).join(' ') : String(node ?? '');
const get = (tree, id) => {const node = walk(tree).find(node => node.key === id); assert(node, `Missing ${id}`); return node;};
let list = [], all = [], width = 268, sort = 'priority', order, viewProps = {};
const actions = [], overlays = [];
const cx = {notify() {}, stop_propagation() {}, timer: {every() {}}};
const src = readFileSync(new URL('./main.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '').replace('export default class ', 'class ');
const Agents = vm.runInNewContext(`${src}\nAgents`, {
  View: class {}, div: element, image: element, svg: element, v_flex: element, h_flex: element,
  agents: () => list, terminals: () => all, panes: () => [], spaces: () => [], focused: () => ({}),
  theme: () => ({}), props: () => viewProps, shared: () => sort, setAgentOrder: value => {order = value;},
  run: (command, args) => actions.push({command, args}),
  openOverlay: spec => overlays.push(spec),
  layout: () => ({id: 'sidebar', size: {px: width}}),
  localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
});
const sidebar = new Agents();
sidebar.init({}, cx);
const render = () => sidebar.render(cx);
const fold = id => get(render(), id).click({}, cx);
const agent = (address, status = 'working', pinned = false) => ({address, status, pinned, space: 's', space_name: 'Project', seq: 1});
list = [agent('remote/t1', 'working', true)];
all = [
  {address: 'remote/t1', state: 'live'},
  {address: 'remote/t2', parent: 'remote/t1', state: 'live', status: 'working'},
  {address: 'remote/t3', parent: 'remote/t2', state: 'live', status: 'error', name: 'Approval'},
  {address: 'remote/t4', parent: 'remote/t1', state: 'live', status: 'done'},
];
const header = render();
assert(text(header).includes('[1]'), 'the compact header retains the agent count');
get(header, 'omp-watch').click({}, cx);
assert.deepEqual(JSON.parse(JSON.stringify(actions.pop())), {command: 'mod.open', args: {name: 'omp-watch'}});
get(header, 'omp-usage').click({}, cx);
const overlay = JSON.parse(JSON.stringify(overlays.pop()));
const manifest = JSON.parse(readFileSync(new URL('../omp-watch/mod.json', import.meta.url), 'utf8'));
assert.deepEqual(overlay, {mod: 'omp-watch', ...manifest.overlay, props: {tab: 'Usage'}});
assert.equal(actions.length, 0, 'Usage opens its own overlay without queuing a command');
viewProps = {view: 'usage-toolbar'};
const toolbar = new Agents();
toolbar.init(viewProps, {});
const shortcut = toolbar.render(cx);
assert.equal(text(shortcut), 'Usage', 'the toolbar does not render another agent list');
get(shortcut, 'usage-toolbar-button').click({}, cx);
assert.deepEqual(JSON.parse(JSON.stringify(overlays.pop())), overlay, 'both shortcuts open Usage directly');
assert.equal(actions.length, 0);
viewProps = {};
width = 76;
assert(!walk(render()).some(node => node.key === 'omp-usage'), 'the collapsed rail stays compact');
width = 268;
assert(text(get(render(), 'sub-remote/t3')).includes('[!!]'));
assert(text(get(render(), 'sub-remote/t4')).includes('[--]'), 'completed descendants do not promote their parent to Done');
assert.deepEqual(walk(render()).filter(node => node.key?.startsWith('sub-')).map(node => node.key),
  ['sub-remote/t2', 'sub-remote/t3', 'sub-remote/t4'], 'preserve depth-first sibling order');
for (const mode of ['priority', 'grouped']) {
  sort = mode;
  fold('pinned');
  assert(text(get(render(), 'pinned')).includes('[!!]'), `${mode} folded Pinned retains descendant urgency`);
  fold('pinned');
}
fold('fold-remote/t1');
assert(text(get(render(), 'ag-remote/t1')).includes('[!!]'), 'folded parent retains descendant urgency');
assert(!walk(render()).some(node => node.key === 'sub-remote/t3'));
width = 76;
assert(text(get(render(), 'ag-remote/t1')).includes('[!!]'), 'rail retains descendant urgency');
width = 268;
list = [agent('remote/t1')];
fold('sp-s');
assert(text(get(render(), 'sp-s')).includes('[!!]'), 'folded space retains descendant urgency');
fold('sp-s');
sort = 'priority';
list = [agent('idle', 'idle'), agent('done', 'done'), agent('working'), agent('remote/t1')];
render();
assert.deepEqual(Array.from(order), ['remote/t1', 'done', 'working', 'idle']);
fold('sec-4');
assert(text(get(render(), 'sec-4')).includes('[!!]'));

// Missing root snapshots still retain their live descendants, but dead children do not count.
sidebar.folded.clear();
list = [agent('root', 'idle')];
all = [{address: 'child', parent: 'root', state: 'live', status: 'blocked'},
  {address: 'dead', parent: 'root', state: 'dead', status: 'blocked'}];
assert(text(get(render(), 'sub-child')).includes('[!!]'));
assert(!walk(render()).some(node => node.key === 'sub-dead'));
width = 76;
assert(text(get(render(), 'ag-root')).includes('[!!]'));
all = [{address: 'child', parent: 'root', state: 'live', status: 'done'}];
assert(text(get(render(), 'ag-root')).includes('[--]'));
list = [agent('root', 'done')];
assert(text(get(render(), 'ag-root')).includes('[ok]'), 'parent completion still ranks as Done');
list = [{...agent('root', 'done'), focused: true}];
render();
list = [{...agent('root', 'idle'), focused: true}];
assert(text(get(render(), 'ag-root')).includes('[ok]'), 'viewed Done stays Done');
width = 268;

// Parent-link access must stay linear, including a flat list with no descendants.
let reads = 0;
list = Array.from({length: 200}, (_, i) => agent(`t${i}`, 'idle'));
all = list.map(a => ({address: a.address, state: 'live', get parent() {reads++; return null;}}));
render();
assert.equal(reads, all.length);

// Corrupt cyclic ancestry must neither recurse forever nor render a root as its own child.
list = [agent('cycle')];
all = [{address: 'cycle', parent: 'cycle', state: 'live', status: 'blocked'}];
assert(!walk(render()).some(node => node.key === 'sub-cycle'));
all = [{address: 'cycle', parent: 'other', state: 'live'},
  {address: 'other', parent: 'cycle', state: 'live', status: 'blocked'}];
render();
assert(walk(render()).filter(node => node.key?.startsWith('sub-')).length <= 1);
// A listed child's link stays under its parent, but its children belong to its own row.
sidebar.folded.clear();
sidebar.changed = {};
list = [agent('root', 'idle'), {...agent('listed', 'idle'), pane: 'pane-listed'}];
all = [
  {address: 'root', state: 'live'},
  {address: 'bridge', parent: 'root', state: 'live', status: 'idle'},
  {address: 'listed', parent: 'bridge', state: 'live', status: 'idle'},
  {address: 'leaf', parent: 'listed', state: 'live', status: 'blocked'},
  {address: 'sibling', parent: 'root', state: 'live', status: 'idle'},
];
for (const mode of ['priority', 'grouped']) {
  sort = mode;
  let tree = render();
  assert.deepEqual(walk(get(tree, 'ag-list')).slice(1).filter(node => /^(ag-|sub-)/.test(node.key)).map(node => node.key),
    ['ag-root', 'sub-bridge', 'sub-listed', 'sub-sibling', 'ag-listed', 'sub-leaf']);
  get(tree, 'sub-listed').click({}, cx);
  get(tree, 'ag-listed').click({}, cx);
  assert.equal(actions.at(-2).command, 'terminal.peek');
  assert.equal(actions.at(-2).args.terminal, 'listed');
  assert.equal(actions.at(-1).command, 'pane.focus');
  assert.equal(actions.at(-1).args.pane, 'pane-listed');
  fold('fold-root');
  tree = render();
  assert(text(get(tree, 'ag-root')).includes('[!!]'), 'all descendants still determine urgency');
  assert(text(get(tree, 'fold-root')).includes('3'), 'count matches the parent-owned subrows');
  assert(get(tree, 'sub-leaf'), 'folding an ancestor does not hide another pane row children');
  fold('fold-root');
}

// Nested listed agents must not duplicate each later descendant under every ancestor.
sort = 'priority';
reads = 0;
list = Array.from({length: 128}, (_, i) => agent(`nested-${i}`, i === 127 ? 'blocked' : 'idle'));
all = list.map((a, i) => ({address: a.address, state: 'live', status: a.status,
  get parent() {reads++; return i ? `nested-${i - 1}` : null;}}));
const nested = render();
const subrows = walk(nested).filter(node => node.key?.startsWith('sub-')).map(node => node.key);
assert.equal(reads, all.length, 'nested snapshots read each parent once');
assert.deepEqual(subrows, list.slice(1).map(a => `sub-${a.address}`));
assert.equal(new Set(subrows).size, subrows.length);
assert.deepEqual(Array.from(order), list.map(a => a.address), 'equal urgency preserves listed order');
fold('fold-nested-0');
assert(text(get(render(), 'ag-nested-0')).includes('[!!]'));
width = 76;
assert(text(get(render(), 'ag-nested-0')).includes('[!!]'));
width = 268;
console.log('agents-plus regression checks passed');

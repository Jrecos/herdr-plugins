import assert from 'node:assert/strict';
import { mock } from 'bun:test';

function element() {
  const node = { children: [] };
  const proxy = new Proxy(node, { get(_, method) {
    if (method === 'node') return node;
    return value => {
      if (method === 'child') node.children.push(value);
      if (method === 'children') node.children.push(...value);
      return proxy;
    };
  } });
  return proxy;
}
let inputCount = 0;
mock.module('gpui-kit', () => ({ div: element }));
mock.module('gpui-base', () => ({ h_flex: element, v_flex: element,
  Input: { new: input => element().child({ input }) },
  InputState: { new() {
    inputCount++;
    let value = '', handler;
    return { value: () => value, set_value: next => { value = next; }, on: (_, fn) => { handler = fn; },
      type(next) { value = next; handler?.({}, { notify() {} }); } };
  } } }));
const files = new Map(), reads = [], copied = [], opened = [];
let live = [], beforeRead = async () => {}, fail = false;
mock.module('herdr', () => ({ home: () => '/home/demo', terminals: () => live,
  async readTextFile(path, options) {
    reads.push([path, options.on]);
    await beforeRead(path);
    if (fail) throw new Error('Unavailable');
    return files.get(path) ?? null;
  } }));
const { review, initReview } = await import('./review.js');
const clock = Date.now;
Date.now = () => 100000;
const feed = '/home/demo/.cache/herdr-omp/t1-11111111-1111-4111-8111-111111111111.json';
const original = '# Original requested plan\nImplement parser\n## Errors\nKeep diagnostics';
const session = { address: 'lab/t1', machine: 'lab', omp: true, cwd: '/workspace/demo', feed,
  snapshot: { version: 1, terminal: 't1', session: 'session-one', updated: 100000, workers: [], events: [],
    review: { id: 'non-uuid-review', title: 'Parser plan', since: 90000, inline: true } } };
function terminal(s = session) {
  return { address: s.address, cwd: s.cwd, state: 'live', program: { key: 'omp' }, labels: { 'omp.watch': s.feed } };
}
function publish(content = original, patch = {}) {
  files.set(feed, JSON.stringify(session.snapshot));
  files.set(feed + '.plan', JSON.stringify({ version: 1, session: 'session-one', reviewId: 'non-uuid-review', content, ...patch }));
}
const buttons = new Map();
const state = initReview();
const ui = { state, selected: session, sessions: [session], now: 100000,
  t: { muted: 'muted', working: 'amber', accent: 'blue', raised: 'raised', foreground: 'white' },
  text: text => element().child(text), openTab: (...args) => opened.push(args),
  button(id, label, fn) { buttons.set(id, fn); return element().child(label); } };
function render() { buttons.clear(); return review(ui); }
function labels(rows) {
  return rows.flatMap(function flatten(row) {
    return typeof row === 'string' ? [row] : (row?.node?.children ?? []).flatMap(flatten);
  }).join('\n');
}
let pending;
function context() {
  return { notify() {}, write_to_clipboard: text => copied.push(text),
    spawn(fn) { pending = Promise.resolve().then(() => fn(context())); } };
}
function click(id) {
  assert(buttons.has(id), `Missing button ${id}`);
  pending = undefined; buttons.get(id)(context()); return pending;
}
async function load() { render(); await click('review-load'); render(); }
function annotate(index, text) {
  click(`review-annotate-${index}`); render(); state.input.type(text); click('review-save'); render();
}
function preview() { click('review-preview'); render(); assert(buttons.has('review-copy')); }
try {
  live = [terminal()]; publish();
  const initial = labels(render());
  assert.match(initial, /Nothing is sent/);
  assert.equal(reads.length, 0, 'render must not read the sidecar or snapshot');
  await load();
  assert.match(labels(render()), /1  # Original requested plan/);
  assert.match(labels(render()), /original requested snapshot/i);
  assert.match(labels(render()), /Live overlay edits are not shown/);
  assert.equal(copied.length, 0);
  annotate(0, 'Keep this heading.'); annotate(1, 'Handle malformed input.');
  preview();
  const text = state.preview.text;
  assert.match(text, /Heading 1: # Original requested plan\nFeedback: Keep this heading\./);
  assert.match(text, /Line 2: Implement parser\nFeedback: Handle malformed input\./);
  assert.match(text, /Target: lab\/t1 \| machine: lab/);
  assert.match(text, /Session: session-one/);
  assert.match(text, /Review: non-uuid-review/);
  assert.match(text, /loaded snapshot: 100000/);
  assert(labels(render()).includes(text), 'the exact copied text is visible before copying');
  await click('review-copy');
  assert.deepEqual(copied, [text]); assert.deepEqual(opened, [], 'copy never sends, opens or approves');
  assert(reads.every(([path, on]) => [feed, feed + '.plan'].includes(path) && on === 'lab'));
  click('review-annotate-1'); render(); state.input.type('Preserve error positions.');
  assert(!buttons.has('review-copy') || state.preview === null);
  click('review-save'); render(); preview();
  assert.match(state.preview.text, /Preserve error positions/); assert(!state.preview.text.includes('Handle malformed input'));
  click('review-delete-0'); render(); preview(); assert(!state.preview.text.includes('Heading 1:'));
  click('review-annotate-1'); render(); state.input.type('x'.repeat(2001)); click('review-save');
  assert.match(state.notice, /1–2000/); click('review-cancel'); render();
  const before = copied.length;
  for (const replacement of [
    { cwd: '/workspace/other' }, { labels: { 'omp.watch': '/tmp/arbitrary' } },
    { state: 'dead' }, { report: { app: 'codex' } }, { program: { key: 'shell' } },
  ]) {
    preview(); live = [{ ...terminal(), ...replacement }];
    const count = reads.length;
    await click('review-copy');
    assert.equal(copied.length, before); assert.equal(reads.length, count, 'invalid live target is rejected before file reads');
    live = [terminal()]; await load(); annotate(1, 'Check errors.');
  }
  for (const patch of [{ session: 'other-session' }, { reviewId: 'other-review' }, { version: 2 },
    { content: '' }, { content: 'x'.repeat(65537) }, { content: 12 }]) {
    publish(original, patch); await load();
    assert(!buttons.has('review-annotate-0'), 'invalid sidecars do not expose plan text');
    assert.equal(copied.length, before);
  }
  for (const raw of [null, '{broken', JSON.stringify({ version: 1 })]) {
    publish(); files.set(feed, raw); await load(); assert(!buttons.has('review-annotate-0'));
  }
  publish(); fail = true; await load(); fail = false;
  assert(!buttons.has('review-annotate-0'));
  for (const change of [
    () => { ui.selected = { ...session, machine: null }; },
    () => { ui.selected = { ...session, snapshot: { ...session.snapshot, session: 'replacement' } }; },
    () => { live = [{ ...terminal(), cwd: '/other' }]; },
    () => { state.active = false; },
  ]) {
    publish(); ui.selected = session; state.active = true; live = [terminal()]; render();
    beforeRead = async () => { await Promise.resolve(); change(); render(); };
    await click('review-load');
    assert(!labels(render()).includes('1  # Original requested plan'), 'async load cannot cross session, machine or visibility');
    beforeRead = async () => {};
  }
  ui.selected = session; state.active = true; live = [terminal()]; publish(); await load(); annotate(1, 'Check errors.'); preview();
  beforeRead = async path => {
    if (path === feed + '.plan') { ui.selected = { ...session, snapshot: { ...session.snapshot, session: 'replacement' } }; render(); }
  };
  await click('review-copy'); assert.equal(copied.length, before, 'async session switch cannot copy old feedback');
  beforeRead = async () => {}; ui.selected = session; publish(); await load(); annotate(1, 'Check errors.'); preview();
  publish('# Replacement plan');
  await click('review-copy'); assert.equal(copied.length, before);
  assert(!buttons.has('review-annotate-0') || !labels(render()).includes('1  # Original requested plan'));
  assert.match(state.notice, /changed/);
  publish(); await load(); annotate(1, 'Check errors.'); preview();
  let sidecarReads = 0;
  beforeRead = async path => { if (path.endsWith('.plan') && ++sidecarReads === 2) publish('# Changed during verification'); };
  await click('review-copy'); assert.equal(copied.length, before, 'sidecar change during final verification cannot copy');
  beforeRead = async () => {};
  publish(); await load(); annotate(1, 'Check errors.'); preview();
  beforeRead = async path => {
    if (path === feed + '.plan') files.set(feed, JSON.stringify({ ...session.snapshot, review: null }));
  };
  await click('review-copy');
  assert.equal(copied.length, before, 'resolution while reading the original plan prevents copying');
  beforeRead = async () => {};
  publish(); await load(); annotate(1, 'Check errors.');
  session.snapshot.review = null;
  assert.match(labels(render()), /Plans native guide/);
  assert(!labels(render()).includes('Check errors.'), 'resolved review immediately hides plan and annotations');
  click('review-guide'); assert.deepEqual(opened, [['Plans', 'lab/t1']]);
  session.snapshot.review = { id: 'non-uuid-review', title: 'Parser plan', since: 90000, inline: true };
  publish(); render(); assert(!buttons.has('review-annotate-0'), 'returning to a review cannot restore cleared notes or content');
  await load(); annotate(1, 'Old note');
  ui.selected = { ...session, feed: '/tmp/arbitrary' }; render();
  const count = reads.length; await click('review-load');
  assert.equal(reads.length, count, 'an arbitrary session feed cannot be read');
  ui.selected = session; publish('a'.repeat(65536)); await load();
  assert(labels(render()).includes('a'.repeat(65536)), 'the exact UTF-16 size limit is supported');
  publish('a\n'.repeat(30)); await load();
  assert.match(labels(render()), /Lines 1–20 of 31/); click('review-next');
  assert.match(labels(render()), /Lines 21–31 of 31/);
  session.address = 't1'; session.machine = null; live = [terminal()]; publish(); await load();
  annotate(0, 'Local feedback.'); preview();
  await click('review-copy');
  assert.equal(copied.length, before + 1, 'local target can copy after successful verification');
  assert.match(copied.at(-1), /Target: t1 \| machine: local/);
  assert(reads.some(([path, on]) => path === feed + '.plan' && on === null));
  session.snapshot.updated = 1;
  assert.match(labels(render()), /Plans native guide/); assert(!buttons.has('review-copy'));
  session.snapshot.updated = 100000; session.snapshot.review.inline = false;
  const legacyReads = reads.length; assert.match(labels(render()), /Plans native guide/);
  assert(!buttons.has('review-load')); assert.equal(reads.length, legacyReads);
  assert.equal(inputCount, 1, 'native input state is allocated once outside render');
  console.log('PASS: original inline plan, line/heading annotations, edit/delete, manual feedback copy, sidecar validation, live target verification, asynchronous session isolation and resolution invalidation');
} finally { Date.now = clock; }

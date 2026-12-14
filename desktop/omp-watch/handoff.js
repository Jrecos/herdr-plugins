import { div } from 'gpui-kit';
import { h_flex, v_flex, Input, InputState } from 'gpui-base';
import { home, readTextFile, terminals } from 'herdr';
import { source as feedSource, decode } from './snapshot.js';

const fields = [
  ['summary', 'Summary', 'What the receiver needs to know', 800],
  ['decisions', 'Decisions', 'Only decisions you explicitly record', 800],
  ['next', 'Next action', 'What should happen next', 500],
  ['files', 'Manual file paths', 'Source paths separated by ;', 1000],
];
const clean = value => String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\r/g, '').trim();
const line = (value, limit = 200) => clean(value).replace(/\s+/g, ' ').slice(0, limit);
const identity = s => s ? JSON.stringify([s.address, s.machine ?? null, s.feed, s.cwd, s.snapshot?.session]) : null;
const fresh = (s, now) => s?.omp && typeof s.snapshot?.session === 'string' && s.snapshot.session.length > 0
  && Number.isFinite(s.snapshot.updated) && Math.abs(now - s.snapshot.updated) <= 90000;
const host = s => s.machine ?? 'local';

export function initHandoff() {
  const state = { source: null, target: null, preview: null, notice: '', current: null, inputs: {}, page: 0, includeFiles: false };
  for (const [key, , placeholder] of fields) {
    const input = InputState.new({ placeholder });
    input.on('change', (_, cx) => { state.preview = null; state.notice = ''; cx.notify(); });
    state.inputs[key] = input;
  }
  return state;
}

function transfer(state, source, target) {
  const todos = [], files = new Set();
  let omitted = 0, legacy = false;
  for (const worker of source.snapshot.workers ?? []) {
    if (!Array.isArray(worker.todos)) legacy = true;
    for (const task of worker.todos ?? []) {
      if (task.status !== 'pending' && task.status !== 'in_progress') continue;
      todos.push(`- [${task.status}] ${line(worker.id, 60)}: ${line(task.title, 180)}${task.phase ? ` (phase: ${line(task.phase, 60)})` : ''}`);
    }
    omitted += worker.todosOmitted ?? 0;
  }
  if (state.includeFiles) for (const call of source.snapshot.calls ?? []) {
    if (call.file) files.add(line(call.file, 120));
  }
  const names = [...files];
  const sections = [
    'OMP session handoff',
    `Source: ${line(source.address)} | host: ${line(host(source))}`,
    `Source session: ${line(source.snapshot.session)}`,
    `Source folder: ${line(source.cwd || 'Unknown')}`,
    `Destination: ${line(target.address)} | host: ${line(host(target))}`,
    `Destination session: ${line(target.snapshot.session)}`,
    host(source) !== host(target) ? 'CROSS-HOST: source paths are not destination paths. Verify file access before continuing.' : 'Same host. Verify the destination working folder before continuing.',
  ];
  for (const [key, label, , limit] of fields.slice(0, 3)) sections.push(`\n${label}:\n${clean(state.inputs[key].value()).slice(0, limit) || 'Not provided.'}`);
  sections.push('\nUnfinished tasks reported by source snapshot:', ...todos.slice(0, 12));
  if (!todos.length) sections.push(legacy ? 'Task detail unavailable in this feed. Do not assume there is no unfinished work.' : 'No unfinished tasks reported.');
  if (legacy && todos.length) sections.push('Some workers do not report task detail.');
  if (todos.length > 12 || omitted) sections.push(`Additional task details omitted: ${Math.max(0, todos.length - 12) + omitted}.`);
  sections.push('\nAvailable file basenames only. Paths and relevance are not confirmed:', ...names.slice(0, 12).map(name => `- ${name}`));
  if (!state.includeFiles) sections.push('Not shared. Source file metadata is excluded.');
  else if (!names.length) sections.push('No file basenames reported.');
  if (names.length > 12) sections.push(`${names.length - 12} additional basenames omitted.`);
  sections.push(`\nManual file paths on source host:\n${clean(state.inputs.files.value()).slice(0, 1000) || 'Not provided.'}`,
    '\nReview this context before acting. No message was sent or submitted automatically.');
  const text = sections.join('\n');
  return text.length <= 7000 ? text : `${text.slice(0, 6940)}\n[Preview capped at 7000 characters. Remaining text omitted.]`;
}

export function handoff(ui) {
  const { state, t } = ui;
  const note = (label, color = t.muted) => div().w_full().text_size(12).text_color(color).child(label);
  if (!state.inputs) return [note('Handoff form is not initialized.', t.working)];
  state.current = ui;
  const source = ui.selected;
  const key = identity(source);
  if (state.source !== key) {
    state.source = null; state.target = null; state.preview = null; state.includeFiles = false;
  }
  const rows = [ui.text('Session handoff', t.accent), note('Compose, preview, then copy and open. You paste and review in the receiver. Nothing is sent or submitted.')];
  if (!fresh(source, ui.now)) return [...rows, note(source?.reason || 'Select a fresh OMP source session. Legacy feeds need a session identity.', t.working)];
  if (state.source !== key) {
    state.preview = null;
    return [...rows, note(`Source · ${source.address} · ${host(source)}`),
      note('Start a clean draft for this source. Any previous source draft will be erased.'),
      ui.button('handoff-start', 'Start clean handoff', () => {
        const current = state.current?.selected;
        if (!fresh(current, Date.now())) return;
        for (const input of Object.values(state.inputs)) input.set_value('');
        state.source = identity(current); state.target = null; state.preview = null;
        state.notice = ''; state.page = 0; state.includeFiles = false;
      })];
  }
  const targets = ui.sessions.filter(s => s.address !== source.address && fresh(s, ui.now));
  const target = targets.find(s => identity(s) === state.target);
  if (state.target && !target) { state.target = null; state.preview = null; }
  rows.push(note(`Source · ${source.address} · ${host(source)} · ${source.cwd || 'Folder unknown'}`));
  rows.push(ui.text('Destination', t.accent));
  if (!targets.length) rows.push(note('No other fresh OMP session. Open another OMP session and wait for its feed.'));
  const pages = Math.max(1, Math.ceil(targets.length / 4));
  state.page = Math.min(state.page, pages - 1);
  if (target) rows.push(note(`Selected · ${target.address} · ${host(target)}`, t.accent));
  if (pages > 1) rows.push(h_flex().gap(6).items_center().children([
    ui.button('handoff-prev', 'Previous', () => { state.page = Math.max(0, state.page - 1); }),
    note(`Destinations ${state.page + 1}/${pages}`),
    ui.button('handoff-next', 'Next', () => { state.page = Math.min(pages - 1, state.page + 1); }),
  ]));
  for (const candidate of targets.slice(state.page * 4, state.page * 4 + 4)) rows.push(ui.button(`handoff-target-${encodeURIComponent(candidate.address)}`,
    `${candidate.address} · ${host(candidate)} · ${line(candidate.title || 'Untitled session', 80)}`, () => {
      state.target = identity(candidate); state.preview = null; state.notice = '';
    }, target === candidate));
  if (target) rows.push(note(host(source) !== host(target)
    ? `Cross-host transfer · ${host(source)} to ${host(target)}. File paths refer to the source host. Review private context before copying.`
    : `Same-host transfer · destination folder ${target.cwd || 'unknown'}.`, t.working));
  for (const [field, label, , limit] of fields) rows.push(v_flex().w_full().gap(4)
    .child(note(`${label} · maximum ${limit} characters`)).child(Input.new(state.inputs[field]).w_full()));
  rows.push(ui.button('handoff-files', state.includeFiles ? 'File basenames included · exclude' : 'File basenames excluded · include', () => {
    state.includeFiles = !state.includeFiles; state.preview = null; state.notice = '';
  }, state.includeFiles));
  rows.push(note('Structured unfinished task titles are included. Available file basenames are optional. No raw events, tool arguments, output, or inferred decisions.'));
  const resolve = () => {
    const current = state.current;
    const from = current?.selected;
    const to = current?.sessions.find(s => identity(s) === state.target);
    if (identity(from) !== key || state.source !== key || !fresh(from, Date.now()) || !fresh(to, Date.now()) || from.address === to.address) return null;
    return { from, to };
  };
  rows.push(h_flex().gap(6).children([
    ui.button('handoff-preview', 'Preview transfer', () => {
      state.preview = null;
      const pair = resolve();
      if (!pair) { state.notice = 'Source or destination changed or became stale. Select fresh sessions.'; return; }
      if (!clean(state.inputs.summary.value()) || !clean(state.inputs.next.value())) {
        state.notice = 'Enter a summary and next action before previewing.'; return;
      }
      if (fields.some(([field, , , limit]) => clean(state.inputs[field].value()).length > limit)) {
        state.notice = 'A field exceeds its character limit. Shorten it before previewing.'; return;
      }
      state.preview = { source: identity(pair.from), target: identity(pair.to), text: transfer(state, pair.from, pair.to) };
      state.notice = '';
    }),
    ui.button('handoff-clear', 'Clear draft', () => {
      for (const input of Object.values(state.inputs)) input.set_value('');
      state.preview = null; state.notice = '';
    }),
  ]));
  if (state.preview) {
    const preview = state.preview;
    rows.push(ui.text(`Exact plain text preview · ${preview.text.length}/7000 characters`, t.accent));
    rows.push(v_flex().w_full().gap(2).p(10).rounded(6).bg(t.raised).children(
      preview.text.split('\n').map(part => div().w_full().whitespace_normal().text_size(12).child(part || ' '))));
    rows.push(ui.button('handoff-copy-open', preview.verifying ? 'Checking sessions…' : 'Copy & open target', cx => {
      if (preview.verifying || state.preview !== preview) return;
      const currentPair = () => {
        const pair = resolve();
        if (!pair || state.preview !== preview || identity(pair.from) !== preview.source || identity(pair.to) !== preview.target
          || transfer(state, pair.from, pair.to) !== preview.text) return null;
        const live = terminals();
        for (const session of [pair.from, pair.to]) {
          const term = live.find(s => s.address === session.address && s.state === 'live');
          const file = term && feedSource(term, home());
          const app = term?.report?.app;
          if (!file || file.path !== session.feed || file.on !== (session.machine ?? null) || term.cwd !== session.cwd
            || (app ? app !== 'omp' : term.program?.key !== 'omp')) return null;
        }
        return pair;
      };
      const unavailable = () => {
        if (state.preview !== preview) return;
        state.preview = null; state.notice = 'Transfer changed or a session is unavailable. Preview again before copying.';
      };
      const pair = currentPair();
      if (!pair) { unavailable(); return; }
      preview.verifying = true;
      cx.spawn(async cx => {
        const refresh = async session => {
          const raw = await readTextFile(session.feed, { on: session.machine ?? null });
          return { ...session, snapshot: decode(raw, session.address) };
        };
        try {
          // Two matching reads bracket a common point in time across independent hosts.
          for (let pass = 0; pass < 2; pass++) {
            const [from, to] = await Promise.all([refresh(pair.from), refresh(pair.to)]);
            if (!currentPair() || !fresh(from, Date.now()) || !fresh(to, Date.now())
              || identity(from) !== preview.source || identity(to) !== preview.target
              || transfer(state, from, to) !== preview.text) {
              unavailable(); cx.notify(); return;
            }
          }
        } catch {
          unavailable(); cx.notify(); return;
        }
        preview.verifying = false;
        try {
          cx.write_to_clipboard(preview.text);
          ui.peek(pair.to.address);
          state.notice = 'Copied. Paste and review in the destination yourself. Nothing was sent.';
        } catch {
          state.notice = 'Copy or opening the target failed. The clipboard may contain the preview. Nothing was sent.';
        }
        cx.notify();
      });
    }));
  }
  if (state.notice) rows.push(note(state.notice, t.working));
  rows.push(note('Clipboard contents can be read by other applications. Clear your clipboard after use.'));
  return rows;
}

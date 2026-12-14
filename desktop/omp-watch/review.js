import { div } from 'gpui-kit';
import { h_flex, v_flex, Input, InputState } from 'gpui-base';
import { home, readTextFile, terminals } from 'herdr';
import { source, decode } from './snapshot.js';

const key = s => s ? JSON.stringify([s.address, s.machine ?? null, s.cwd, s.feed, s.snapshot?.session,
  s.snapshot?.review?.id, s.snapshot?.review?.since, s.snapshot?.review?.title, s.snapshot?.review?.inline]) : null;
const fresh = s => s?.omp && typeof s.snapshot?.session === 'string' && s.snapshot.session.length > 0
  && Number.isFinite(s.snapshot.updated) && Math.abs(Date.now() - s.snapshot.updated) <= 90000
  && s.snapshot.review?.inline === true && typeof s.snapshot.review.id === 'string' && s.snapshot.review.id.length > 0;
const clean = text => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim();

export function initReview() {
  const state = { active: true, current: null, source: null, request: null, plan: null, notes: new Map(), editing: null,
    preview: null, page: 0, notice: '', input: InputState.new({ placeholder: 'Feedback on this original line or heading' }) };
  state.input.on('change', (_, cx) => { state.preview = null; state.notice = ''; cx.notify(); });
  return state;
}

function clear(state) {
  state.request = null; state.plan = null; state.notes.clear(); state.editing = null;
  state.preview = null; state.page = 0; state.notice = '';
}

function live(s) {
  const term = terminals().find(term => term.address === s.address && term.state === 'live');
  const file = term && source(term, home());
  return file && file.path === s.feed && file.on === (s.machine ?? null) && term.cwd === s.cwd
    && (term.report?.app ? term.report.app === 'omp' : term.program?.key === 'omp');
}

async function readPlan(s, valid) {
  if (!valid() || !live(s)) throw new Error('Review changed');
  const snapshot = async () => {
    const raw = await readTextFile(s.feed, { on: s.machine ?? null });
    if (!valid() || !live(s)) throw new Error('Review changed');
    const current = { ...s, snapshot: decode(raw, s.address) };
    if (!fresh(current) || key(current) !== key(s)) throw new Error('Review changed');
  };
  await snapshot();
  if (!valid() || !live(s)) throw new Error('Review changed');
  const raw = await readTextFile(s.feed + '.plan', { on: s.machine ?? null });
  if (!valid() || !live(s)) throw new Error('Review changed');
  const plan = JSON.parse(raw);
  if (plan?.version !== 1 || plan.session !== s.snapshot.session || plan.reviewId !== s.snapshot.review.id
    || typeof plan.content !== 'string' || !plan.content.trim() || plan.content.length > 65536) throw new Error('Invalid plan');
  await snapshot();
  if (!valid() || !live(s)) throw new Error('Review changed');
  const confirmed = await readTextFile(s.feed + '.plan', { on: s.machine ?? null });
  if (!valid() || !live(s) || confirmed !== raw) throw new Error('Original plan changed');
  return plan.content;
}

function feedback(state) {
  const { plan } = state;
  return ['Plan review feedback. Manual use in OMP only. No approval.',
    `Target: ${plan.address} | machine: ${plan.machine ?? 'local'}`,
    `Session: ${plan.session}`, `Review: ${plan.reviewId}`, `Original requested plan: ${plan.title}`,
    `Requested: ${plan.since ?? 'unknown'} | loaded snapshot: ${plan.updated}`,
    'Anchors refer to the original requested snapshot, not live overlay edits.', '',
    ...[...state.notes].sort(([a], [b]) => a - b).flatMap(([index, note]) => [
      `${note.kind === 'heading' ? 'Heading' : 'Line'} ${index + 1}: ${plan.lines[index]}`,
      `Feedback: ${note.text}`, '',
    ]), 'Please review this feedback in OMP before taking action.'].join('\n');
}

export function review(ui) {
  const { state, t } = ui;
  const note = (text, color = t.muted) => div().w_full().whitespace_normal().text_size(12).text_color(color).child(text);
  if (!state.input) return [note('Review form is not initialized.', t.working)];
  state.current = ui.selected;
  const s = ui.selected, identity = key(s);
  if (identity !== state.source || !fresh(s) || state.active === false) { clear(state); state.source = identity; }
  const rows = [ui.text('Review pending plan', t.accent),
    note('Annotate the original requested snapshot. Nothing is sent, changed in the editor, or approved.')];
  if (!fresh(s)) return [...rows, note('Inline preview is unavailable. Use the Plans native guide for this session.'),
    ui.button('review-guide', 'Plans native guide', () => ui.openTab('Plans', s?.address))];
  const valid = () => state.active !== false && state.source === identity && key(state.current) === identity
    && fresh(state.current);
  rows.push(note(`${s.address} · ${s.machine ?? 'local'} · ${s.snapshot.review.title || 'Untitled plan'}`));
  rows.push(ui.button('review-load', state.request ? 'Loading…' : state.plan ? 'Reload and discard notes' : 'Load original plan', cx => {
    if (!valid() || state.request) return;
    clear(state);
    const request = {}; state.request = request;
    const target = { ...s, snapshot: { ...s.snapshot, review: { ...s.snapshot.review } } };
    const current = () => valid() && state.request === request;
    cx.spawn(async cx => {
      try {
        const content = await readPlan(target, current);
        if (!current()) return;
        state.plan = { content, lines: content.split(/\r?\n/), address: target.address, machine: target.machine,
          session: target.snapshot.session, reviewId: target.snapshot.review.id, title: target.snapshot.review.title,
          since: target.snapshot.review.since, updated: target.snapshot.updated };
      } catch {
        if (current()) state.notice = 'Original plan unavailable or review changed. Load again or use Plans.';
      } finally {
        if (state.request === request) { state.request = null; cx.notify(); }
      }
    });
  }));
  const plan = state.plan;
  if (plan) {
    rows.push(note('Original requested snapshot. Live overlay edits are not shown.', t.working));
    const pages = Math.ceil(plan.lines.length / 20);
    rows.push(h_flex().gap(6).children([
      ui.button('review-prev', 'Previous lines', () => { state.page = Math.max(0, state.page - 1); }),
      note(`Lines ${state.page * 20 + 1}–${Math.min(plan.lines.length, (state.page + 1) * 20)} of ${plan.lines.length}`),
      ui.button('review-next', 'Next lines', () => { state.page = Math.min(pages - 1, state.page + 1); }),
    ]));
    const firstRow = rows.length;
    for (let index = state.page * 20; index < Math.min(plan.lines.length, (state.page + 1) * 20); index++) {
      const line = plan.lines[index], kind = /^\s{0,3}#{1,6}\s+\S/.test(line) ? 'heading' : 'line';
      const annotation = state.notes.get(index);
      rows.push(v_flex().w_full().gap(4).p(8).rounded(5).bg(t.raised)
        .child(note(`${index + 1}  ${line || ' '}`, kind === 'heading' ? t.accent : t.foreground))
        .child(ui.button(`review-annotate-${index}`, annotation ? `Edit ${kind} note` : `Annotate ${kind}`, () => {
          if (!valid() || state.plan !== plan) return;
          state.editing = { index, kind }; state.input.set_value(annotation?.text ?? ''); state.preview = null; state.notice = '';
        }))
        .children(annotation ? [note(`Your note · ${annotation.text}`, t.accent),
          ui.button(`review-delete-${index}`, 'Delete note', () => {
            if (!valid() || state.plan !== plan) return;
            state.notes.delete(index); state.preview = null;
            if (state.editing?.index === index) state.editing = null;
          })] : []));
    }
    if (state.editing) {
      const editing = state.editing;
      const position = editing.index - state.page * 20;
      rows.splice(position >= 0 && position < 20 ? firstRow + position + 1 : rows.length,
        0, note(`Editing ${editing.kind} ${editing.index + 1} · maximum 2000 characters`), Input.new(state.input).w_full(),
        h_flex().gap(6).children([
          ui.button('review-save', 'Save note', () => {
            if (!valid() || state.plan !== plan || state.editing !== editing) return;
            const text = clean(state.input.value());
            if (!text || text.length > 2000) { state.notice = 'Enter a note of 1–2000 characters. Use Delete note to remove it.'; return; }
            state.notes.set(editing.index, { kind: editing.kind, text }); state.editing = null; state.preview = null; state.notice = '';
          }),
          ui.button('review-cancel', 'Cancel edit', () => { state.editing = null; state.preview = null; state.notice = ''; }),
        ]));
    }
    rows.push(ui.button('review-preview', 'Preview feedback', () => {
      if (!valid() || state.plan !== plan) return;
      if (state.editing || !state.notes.size) { state.notice = 'Save your note and add at least one annotation before previewing.'; return; }
      state.preview = { text: feedback(state), copying: false }; state.notice = '';
    }));
    if (state.preview) {
      const preview = state.preview;
      rows.push(ui.text('Exact feedback to copy', t.accent), note(preview.text),
        ui.button('review-copy', preview.copying ? 'Checking original plan…' : 'Copy feedback for manual use in OMP', cx => {
          const current = () => valid() && state.plan === plan && state.preview === preview && !state.editing && feedback(state) === preview.text;
          if (!current() || preview.copying) return;
          preview.copying = true;
          const target = { ...s, snapshot: { ...s.snapshot, review: { ...s.snapshot.review } } };
          cx.spawn(async cx => {
            try {
              const content = await readPlan(target, current);
              if (!current()) return;
              if (content !== plan.content) { clear(state); state.notice = 'Original plan changed. Load and annotate again.'; return; }
              cx.write_to_clipboard(preview.text);
              state.notice = 'Copied. Paste and review in the same OMP session yourself. Nothing was sent or approved.';
            } catch {
              if (current()) { clear(state); state.notice = 'Copy failed or review changed. Load again before copying.'; }
            } finally {
              preview.copying = false;
              cx.notify();
            }
          });
        }));
    }
  }
  if (state.notice) rows.push(note(state.notice, t.working));
  rows.push(note('Feedback stays in this view until you copy it. Other applications can read your clipboard.'));
  return rows;
}

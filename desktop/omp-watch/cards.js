import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

export function cards(ui) {
  const { selected, t, now, text, button, age, state } = ui;
  if (!selected) return [text('Select an OMP session to see tool activity.', t.muted)];
  const rows = [h_flex().w_full().items_center().gap(8)
    .child(text('Tool activity').flex_1())
    .child(button('cards-terminal', 'Open terminal', () => ui.peek(selected.address)))];
  const snapshot = selected.snapshot;
  if (!snapshot) return [...rows, text(selected.reason || 'No OMP feed is available.', t.muted)];
  if (!Array.isArray(snapshot.calls)) return [...rows, text('Activity cards need a newer OMP Watch extension.', t.muted)];
  const calls = snapshot.calls.slice(-100);
  if (!calls.length) return [...rows, text('No tool activity yet. Calls appear when this session uses a tool.', t.muted)];
  if (state.cards?.address !== selected.address || state.cards?.session !== snapshot.session) {
    state.cards = { address: selected.address, session: snapshot.session, expanded: new Map() };
  }
  const expanded = state.cards.expanded;
  const present = new Set(calls.map(call => call.id));
  for (const id of expanded.keys()) if (!present.has(id)) expanded.delete(id);
  const current = calls.filter(call => call.state === 'running').length;
  const errors = calls.filter(call => call.state === 'error').length;
  rows.push(text(`${current} running · ${calls.length - current} finished · ${errors} errors`, errors ? t.blocked : t.muted));
  if (snapshot.truncated) {
    rows.push(text('Partial history. Some calls or events are not retained.', t.working));
    const visible = new Set(calls.filter(c => c.state === 'running').map(c => c.worker));
    for (const worker of snapshot.workers) {
      if (worker.status !== 'working' || !worker.tool || visible.has(worker.id)) continue;
      rows.push(h_flex().w_full().gap(8)
        .child(text(worker.tool, t.working))
        .child(text(`Running · Worker ${worker.id} · details omitted`, t.muted).flex_1()));
    }
  }
  calls.sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || b.start - a.start);
  const labels = { running: 'Running', ok: 'Completed', error: 'Error', interrupted: 'Interrupted' };
  for (const call of calls) {
    if (!expanded.has(call.id)) expanded.set(call.id, call.state === 'running' || call.state === 'error');
    const open = expanded.get(call.id);
    const tint = call.state === 'error' ? t.blocked : call.state === 'ok' ? t.done
      : call.state === 'running' ? t.working : t.muted;
    const ms = Math.max(0, (call.end ?? now) - call.start);
    const elapsed = ms < 1000 ? `${ms}ms` : age(ms);
    const card = v_flex().w_full().min_w(0).gap(6).p(10).rounded(6).bg(t.raised)
      .child(h_flex().w_full().min_w(0).items_center().gap(8)
        .child(button(`cards-${encodeURIComponent(selected.address)}-${call.id}`, open ? '▾' : '▸',
          () => expanded.set(call.id, !open), open))
        .child(text(call.tool).flex_1())
        .child(text(elapsed, t.muted).flex_none()))
      .child(text(`${labels[call.state] ?? call.state} · Worker ${call.worker}`, tint));
    if (open) {
      card.child(div().w_full().text_size(13).text_color(t.foreground).child(call.intent || 'No intent reported'));
      if (call.file) card.child(text(`File · ${call.file}`, t.muted));
      card.child(text(call.end === null ? 'Current call' : `Finished ${age(Math.max(0, now - call.end))} ago`, t.dim));
    } else if (call.intent) card.child(text(call.intent, t.muted));
    rows.push(card);
  }
  return rows;
}

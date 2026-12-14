import { h_flex, v_flex } from 'gpui-base';

export function progress(ui) {
  const { t, now, sessions, selected, text, button, age } = ui;
  const color = (status) => t[status === 'error' ? 'blocked' : status] ?? t.muted;
  const elapsed = (start, end = now) => age(Math.max(0, end - start));
  const todo = value => `Todos ${value.done}/${value.total}${value.current ? ` · ${value.current}` : ''}`;

  if (!sessions.length) return [text('No agent sessions available.', t.muted)];

  return sessions.map((session) => {
    const snapshot = session.snapshot;
    const active = selected?.address === session.address;
    const card = v_flex().w_full().flex_none().gap(6).p(12).rounded(7)
      .font_family('JetBrains Mono').bg(active ? t.selected : t.raised);
    card.child(h_flex().w_full().items_center().gap(8)
      .child(text(session.title || session.address).flex_1())
      .child(text(session.status, color(session.status)).flex_none())
      .child(button(`progress-select-${session.address}`, 'Select', () => ui.select(session.address), active))
      .child(button(`progress-peek-${session.address}`, 'Peek', () => ui.peek(session.address))));
    card.child(text(`${session.address}${session.parent ? ` · parent ${session.parent}` : ''}`, t.muted));

    if (!snapshot) {
      card.child(text([session.reason, session.since !== null && `Status age ${elapsed(session.since)}`].filter(Boolean).join(' · '), t.muted));
      return card;
    }

    const workers = snapshot.workers;
    let working = 0;
    let latest = null;
    for (const worker of workers) if (worker.status === 'working') working++;
    for (const event of snapshot.events) if (!latest || event.at >= latest.at) latest = event;
    const root = workers.find((worker) => worker.parent === null);
    const time = root ? `Elapsed ${elapsed(root.started, root.ended ?? now)}` : 'Elapsed unavailable';
    card.child(text(`${time} · ${workers.length} ${workers.length === 1 ? 'worker' : 'workers'} · ${working} working`, t.muted));
    card.child(text(`Updated ${elapsed(snapshot.updated)} ago${snapshot.truncated ? ' · Partial snapshot' : ''}`, snapshot.truncated ? t.working : t.dim));
    card.child(latest
      ? text(`Latest · ${latest.worker} · ${latest.kind} · ${latest.label} · ${elapsed(latest.at)} ago`, latest.kind === 'error' || latest.kind === 'blocked' ? t.blocked : t.foreground)
      : text('Latest activity unavailable', t.muted));

    if (root?.progress) card.child(text(todo(root.progress)));
    for (const worker of workers.filter(w => w.tool || w.intent).slice(0, 3)) {
      card.child(text(`${worker.id} · ${[worker.tool, worker.intent].filter(Boolean).join(' · ')}`, t.muted));
    }
    return card;
  });
}

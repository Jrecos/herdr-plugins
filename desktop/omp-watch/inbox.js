import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

export function inbox(ui) {
  const { t, now, sessions, text, button, age } = ui;
  const terminals = new Map(sessions.map(session => [session.address, session]));
  // Terminal children have their own prompts; only internal workers share an action.
  const groups = new Map();
  const add = (session, label, reason, since) => {
    const address = session.address;
    if (!groups.has(address)) groups.set(address, { address, items: [] });
    groups.get(address).items.push({ label, reason, since });
  };
  const order = (a, b) => (a.since ?? Infinity) - (b.since ?? Infinity)
    || a.label.localeCompare(b.label);

  for (const session of terminals.values()) {
    const workers = session.snapshot?.workers ?? [];
    const blocked = workers.filter(worker => worker.status === 'blocked');
    const details = worker => {
      const reason = worker.intent || worker.tool || 'Blocked reason unavailable';
      if (worker.since !== undefined) return { reason, since: worker.since };
      // Snapshots written before `since` existed: fall back to the latest blocked event.
      let latest = null;
      for (const event of session.snapshot.events) {
        if (event.worker === worker.id && event.kind === 'blocked' && (!latest || event.at > latest.at)) latest = event;
      }
      return { reason: latest?.label || reason, since: latest?.at ?? null };
    };
    const rootWorker = blocked.find(worker => worker.parent === null);
    if (session.status === 'blocked') {
      const review = session.snapshot?.review;
      const detail = rootWorker ? details(rootWorker) : null;
      const label = `${session.address} · ${session.title || 'Terminal'}`;
      if (review) add(session, label, review.title, review.since ?? session.since ?? null);
      if (!review || rootWorker?.since != null) {
        add(session, label, detail?.reason || 'Open the terminal to see the request', detail?.since ?? session.since ?? null);
      }
    }
    for (const worker of blocked) {
      if (worker === rootWorker && session.status === 'blocked') continue;
      const detail = details(worker);
      add(session, `${session.address} · worker ${worker.id}`, detail.reason, detail.since);
    }
  }

  const queue = [...groups.values()];
  for (const group of queue) {
    group.items.sort(order);
    group.since = group.items[0].since;
    group.label = group.address;
  }
  queue.sort(order);
  const unavailable = [...terminals.values()].filter(session => !session.snapshot).length;
  const result = [
    text(`Needs attention · ${queue.length} · longest wait first`, queue.length ? t.blocked : t.muted),
    text('Open a terminal to answer directly. Nothing is sent automatically.', t.muted),
  ];
  if (unavailable) result.push(text(`${unavailable} terminal${unavailable === 1 ? '' : 's'} without OMP snapshots. Worker details unavailable.`, t.muted));
  if (!queue.length) result.push(text('No blocked terminals or reported workers.', t.done));

  for (const group of queue) {
    const session = terminals.get(group.address);
    const heading = h_flex().w_full().gap(8).items_center()
      .child(div().flex_1().min_w(0).child(text(`${group.address} · ${session.title || 'Terminal'}`)))
      .child(button(`inbox-peek-${group.address}`, 'Open to answer', () => ui.peek(group.address)));
    const card = v_flex().w_full().gap(8).p(10).rounded(6)
      .bg(t.popover).border_1().border_color(t.border).child(heading);
    for (const item of group.items) {
      card.child(v_flex().w_full().gap(3)
        .child(h_flex().w_full().gap(8)
          .child(div().flex_1().min_w(0).child(text(item.label, t.muted)))
          .child(text(item.since === null ? 'Wait unknown' : `Waiting ${age(Math.max(0, now - item.since))}`, t.blocked)))
        .child(div().w_full().text_size(13).text_color(t.foreground).whitespace_normal().child(item.reason)));
    }
    result.push(card);
  }
  return result;
}

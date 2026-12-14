import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

export function inspector(ui) {
  const { t, now, sessions, selected, text, button, age, state } = ui;
  if (!selected) return [text('Select a terminal session to inspect its OMP workers.', t.muted)];
  const snapshot = selected.snapshot;
  const key = encodeURIComponent(selected.address);
  const color = (status) => status === 'error' ? t.blocked : (t[status] ?? t.muted);
  const line = (label, value, tint = t.foreground) => h_flex().w_full().gap(10)
    .child(text(label, t.muted).w(100).flex_none())
    .child(text(value, tint).flex_1());
  const choose = (id) => {
    state.inspectorWorker = { address: selected.address, session: snapshot.session, id };
  };
  const rows = [
    h_flex().w_full().gap(10).items_center()
      .child(text(`Terminal · ${selected.address}`).flex_1())
      .child(text(selected.status, color(selected.status)))
      .child(button(`inspector-peek-${key}`, 'Open terminal', () => ui.peek(selected.address))),
  ];
  if (selected.parent) {
    const parent = sessions.find((session) => session.address === selected.parent);
    rows.push(parent
      ? button(`inspector-terminal-parent-${key}`, `Parent terminal · ${parent.address}`, () => ui.select(parent.address))
      : text(`Parent terminal · ${selected.parent} · unavailable`, t.muted));
  }
  const childTerminals = sessions.filter((session) => session.parent === selected.address);
  for (const child of childTerminals) {
    rows.push(button(`inspector-terminal-child-${encodeURIComponent(child.address)}`,
      `Child terminal · ${child.address} · ${child.status}`, () => ui.select(child.address)));
  }
  if (!snapshot) {
    rows.push(text(selected.reason || 'No OMP worker snapshot is available.', t.muted));
    return rows;
  }

  // Worker ids belong to this snapshot, never to the terminal address space.
  const workers = snapshot.workers;
  const byId = new Map(workers.map((worker) => [worker.id, worker]));
  const children = new Map();
  for (const worker of workers) {
    if (!children.has(worker.parent)) children.set(worker.parent, []);
    children.get(worker.parent).push(worker);
  }
  const saved = state.inspectorWorker;
  const activeId = saved?.address === selected.address && saved.session === snapshot.session
    ? saved.id : (workers.find((worker) => worker.parent === null) ?? workers[0])?.id;
  const active = byId.get(activeId);
  const elapsed = (worker) => age(Math.max(0, (worker.ended ?? now) - worker.started));
  const eventsByWorker = new Map();
  for (const event of snapshot.events) {
    if (!eventsByWorker.has(event.worker)) eventsByWorker.set(event.worker, []);
    eventsByWorker.get(event.worker).push(event);
  }
  rows.push(text(`Internal OMP workers · ${workers.length} · updated ${age(Math.max(0, now - snapshot.updated))} ago`, t.muted));
  rows.push(text('Internal workers have no terminal. Open terminal returns to their owning session.', t.dim));
  if (snapshot.truncated) rows.push(text('Snapshot is truncated. Ancestors and activity may be missing.', t.working));
  if (!workers.length) {
    rows.push(text('No internal workers were reported.', t.muted));
    return rows;
  }

  const visited = new Set();
  const appendTree = (root) => {
    const pending = [{ worker: root, depth: 0 }];
    while (pending.length) {
      const { worker, depth } = pending.pop();
      if (visited.has(worker.id)) continue;
      visited.add(worker.id);
      const missing = worker.parent !== null && !byId.has(worker.parent);
      rows.push(v_flex().w_full().gap(3).p(8).rounded(5)
        .bg(worker.id === activeId ? t.selected : t.background)
        .child(h_flex().w_full().gap(8).items_center()
          .child(div().w(Math.min(depth, 8) * 12).flex_none())
          .child(button(`inspector-worker-${key}-${encodeURIComponent(worker.id)}`,
            `${depth ? '↳ ' : ''}${worker.id}`, () => choose(worker.id), worker.id === activeId))
          .child(text(worker.status, color(worker.status)).flex_none())
          .child(text(worker.model ?? 'Model unavailable', t.muted).flex_1())
          .child(text(elapsed(worker), t.muted).flex_none()))
        .child(text(`${worker.tool ?? 'No current tool'} · ${worker.intent ?? 'No intent reported'}`, t.muted))
        .when(missing, (element) => element.child(text(`Missing parent worker · ${worker.parent}`, t.working))));
      const descendants = children.get(worker.id) ?? [];
      for (let i = descendants.length - 1; i >= 0; i--) pending.push({ worker: descendants[i], depth: depth + 1 });
    }
  };
  for (const worker of workers) if (worker.parent === null || !byId.has(worker.parent)) appendTree(worker);
  const disconnected = workers.filter((worker) => !visited.has(worker.id));
  if (disconnected.length) {
    rows.push(text('Worker ancestry contains a cycle. Unlinked workers are shown below.', t.working));
    for (const worker of disconnected) appendTree(worker);
  }

  if (!active) {
    rows.push(text(`Selected worker ${activeId} is no longer in this snapshot. Select a worker above.`, t.working));
    return rows;
  }
  const activity = eventsByWorker.get(active.id) ?? [];
  const latest = activity.reduce((last, event) => !last || event.at >= last.at ? event : last, null);
  rows.push(div().w_full().mt(8).border_t(1).border_color(t.border));
  rows.push(text(`Worker · ${active.id}`));
  rows.push(line('Status', active.status, color(active.status)));
  rows.push(line('Model', active.model ?? 'Unavailable'));
  rows.push(line('Elapsed', elapsed(active)));
  rows.push(line('Tool', active.tool ?? 'No current tool'));
  rows.push(v_flex().w_full().gap(4).child(text('Intent', t.muted))
    .child(div().w_full().text_size(13).text_color(t.foreground).child(active.intent ?? 'No intent reported')));
  rows.push(line('Counts', `${active.tools} tools · ${activity.length} recorded events · ${(children.get(active.id) ?? []).length} direct workers`));
  rows.push(line('Tokens', active.tokens === null ? 'Unavailable' : active.tokens.toLocaleString()));
  rows.push(line('Window', active.window === null ? 'Unavailable' : active.window.toLocaleString()));
  rows.push(line('Own cost', active.cost === null ? 'Unavailable' : `$${active.cost.toFixed(6)}`));
  if (active.progress) {
    rows.push(line('Progress', `${active.progress.done}/${active.progress.total}`));
    if (active.progress.current) rows.push(div().w_full().text_size(13).text_color(t.muted).child(active.progress.current));
  }
  rows.push(line('Activity', latest ? `${latest.kind} · ${age(Math.max(0, now - latest.at))} ago` : 'No recorded activity'));
  if (active.parent === null) rows.push(line('Parent', 'Root worker'));
  else if (byId.has(active.parent)) {
    rows.push(button(`inspector-parent-${key}`, `Inspect parent worker · ${active.parent}`, () => choose(active.parent)));
  } else rows.push(line('Parent', `${active.parent} · missing from snapshot`, t.working));
  const ancestry = new Set([active.id]);
  let ancestor = byId.get(active.parent);
  const path = [active.id];
  while (ancestor && !ancestry.has(ancestor.id)) {
    ancestry.add(ancestor.id);
    path.unshift(ancestor.id);
    ancestor = byId.get(ancestor.parent);
  }
  rows.push(line('Worker path', path.join(' / ')));
  rows.push(text('Recent worker activity', t.muted));
  for (const event of [...activity].sort((a, b) => b.at - a.at).slice(0, 8)) {
    rows.push(v_flex().w_full().gap(3).p(6).bg(t.raised)
      .child(text(`${event.kind} · ${age(Math.max(0, now - event.at))} ago`, color(event.kind)))
      .child(div().w_full().text_size(13).text_color(t.foreground).child(event.label)));
  }
  return rows;
}

import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

const EVENT_PAGE = 40;
const WORKER_PAGE = 8;
const clock = (at) => new Date(at).toISOString().slice(0, 23).replace('T', ' ');

export function timeline(ui) {
  const { t, selected, state, text, button } = ui;
  if (!selected) return [text('Select an OMP session to explore its execution timeline.', t.muted)];
  if (!selected.snapshot) return [
    text(selected.reason || 'No execution snapshot is available for this session.', t.muted),
    button('timeline-missing-peek', 'Open terminal', () => ui.peek(selected.address)),
  ];

  const snapshot = selected.snapshot;
  const session = `${selected.address}:${snapshot.session}`;
  if (state.timeline?.session !== session) {
    state.timeline = { session, worker: null, page: 0, workerPage: 0, event: null };
  }
  const view = state.timeline;
  const workers = snapshot.workers;
  const workerIds = new Set(workers.map((worker) => worker.id));
  // Events can outlive their worker summaries in bounded snapshots.
  const ids = [...workerIds];
  for (const event of snapshot.events) {
    if (!workerIds.has(event.worker)) {
      ids.push(event.worker);
      workerIds.add(event.worker);
    }
  }
  if (view.worker !== null && !workerIds.has(view.worker)) {
    view.worker = null;
    view.page = 0;
  }
  const update = patch => Object.assign(view, patch);
  const color = (status) => t[status === 'error' ? 'blocked' : status] || t.muted;
  const row = () => h_flex().w_full().gap(8).items_center().flex_none();
  const note = (label) => div().text_size(12).text_color(t.muted).child(label);
  const events = snapshot.events.filter((event) => view.worker === null || event.worker === view.worker)
    .sort((a, b) => a.at - b.at);
  const lastPage = Math.max(0, Math.ceil(events.length / EVENT_PAGE) - 1);
  view.page = Math.min(view.page, lastPage);
  const end = events.length - view.page * EVENT_PAGE;
  const start = Math.max(0, end - EVENT_PAGE);
  const lastWorkerPage = Math.max(0, Math.ceil(ids.length / WORKER_PAGE) - 1);
  view.workerPage = Math.min(view.workerPage, lastWorkerPage);
  const shownIds = ids.slice(view.workerPage * WORKER_PAGE, (view.workerPage + 1) * WORKER_PAGE);
  const byId = new Map(workers.map((worker) => [worker.id, worker]));
  let first = snapshot.updated;
  let last = snapshot.updated;
  for (const worker of workers) {
    first = Math.min(first, worker.started);
    last = Math.max(last, worker.ended ?? snapshot.updated);
  }
  for (const event of snapshot.events) {
    first = Math.min(first, event.at);
    last = Math.max(last, event.at);
  }
  const span = Math.max(1, last - first);
  const rows = [
    row().child(text('Execution timeline').flex_1())
      .child(button('timeline-peek', 'Open terminal', () => ui.peek(selected.address))),
    note(`UTC · snapshot ${clock(snapshot.updated)} · ${workers.length} worker summaries · ${snapshot.events.length} retained events`),
    note(snapshot.truncated
      ? 'Bounded history. Earlier activity was omitted by the source.'
      : 'Bounded snapshot history only. This view does not load earlier session history.'),
    note(`${clock(first)} to ${clock(last)} UTC`),
    note('Bars show each worker’s latest turn, not CPU time. Open bars stop at the snapshot time.'),
    row().child(button('timeline-all', 'All workers', () => update({ worker: null, page: 0, event: null }), view.worker === null))
      .child(text(view.worker === null ? 'Filter by clicking a worker below.' : `Filter: ${view.worker}`, t.muted).flex_1()),
  ];
  for (const id of shownIds) {
    const worker = byId.get(id);
    const lane = v_flex().w_full().gap(3).p(6).flex_none().bg(view.worker === id ? t.selected : t.background);
    lane.child(row().child(button(`timeline-worker-${id}`, id, () => update({ worker: id, page: 0, event: null }), view.worker === id))
      .child(text(worker ? `${worker.status} · ${worker.model ?? 'model unavailable'}` : 'Worker summary not retained', worker ? color(worker.status) : t.muted).flex_1()));
    if (worker) {
      const ended = worker.ended ?? snapshot.updated;
      const offset = Math.max(0, (worker.started - first) / span * 100);
      const width = Math.max(0, (ended - worker.started) / span * 100);
      lane.child(h_flex().w_full().h(6).bg(t.border).overflow_hidden()
        .child(div().w(`${offset}%`).h(6).flex_none())
        .child(div().w(`${width}%`).min_w(2).h(6).flex_none().bg(color(worker.status))));
      lane.child(note(`${clock(worker.started)} → ${clock(ended)} UTC${worker.ended === null ? ' · open' : ''}`));
      if (worker.parent !== null) lane.child(note(`Parent: ${worker.parent}`));
    }
    rows.push(lane);
  }
  if (!ids.length) rows.push(text('No workers or events have been recorded.', t.muted));
  if (lastWorkerPage > 0) {
    const navigation = row();
    if (view.workerPage > 0) navigation.child(button('timeline-workers-prev', 'Previous workers', () => update({ workerPage: view.workerPage - 1 })));
    navigation.child(text(`Workers ${view.workerPage * WORKER_PAGE + 1}–${Math.min(ids.length, (view.workerPage + 1) * WORKER_PAGE)} of ${ids.length}`, t.muted).flex_1());
    if (view.workerPage < lastWorkerPage) navigation.child(button('timeline-workers-next', 'Next workers', () => update({ workerPage: view.workerPage + 1 })));
    rows.push(navigation);
  }
  rows.push(note(`Activity · oldest first on each page · ${events.length ? `${start + 1}–${end}` : '0'} of ${events.length} matching retained events · at most ${EVENT_PAGE} rows`));
  const navigation = row();
  if (view.page < lastPage) navigation.child(button('timeline-older', 'Older activity', () => update({ page: view.page + 1, event: null })));
  if (view.page > 0) navigation.child(button('timeline-newer', 'Newer activity', () => update({ page: view.page - 1, event: null })));
  if (view.page > 0) navigation.child(button('timeline-latest', 'Latest activity', () => update({ page: 0, event: null })));
  rows.push(navigation);
  for (let index = start; index < end; index++) {
    const event = events[index];
    rows.push(row().child(text(clock(event.at), t.muted).text_size(11).w(175).flex_none())
      .child(text(event.worker).w(85).flex_none())
      .child(text(event.kind, color(event.kind)).w(55).flex_none())
      .child(text(event.label).flex_1())
      .child(button(`timeline-event-${index}`, 'Inspect', () => update({ event }))));
  }
  if (!events.length) rows.push(text('No retained activity matches this worker filter.', t.muted));
  if (view.event) {
    const event = view.event;
    rows.push(v_flex().w_full().gap(5).p(8).flex_none().bg(t.raised)
      .child(row().child(text('Event details').flex_1())
        .child(button('timeline-event-close', 'Close', () => update({ event: null }))))
      .child(note(`${clock(event.at)} UTC · ${event.worker} · ${event.kind}`))
      .child(div().w_full().text_size(13).text_color(t.foreground).child(event.label)));
  }
  return rows;
}

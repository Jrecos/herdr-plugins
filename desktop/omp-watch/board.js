import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

const PAGE = 12;
const TODO_LABEL = { pending: 'Pending', in_progress: 'Active', completed: 'Done' };
const LANES = [
  { name: 'Waiting', color: 'blocked' },
  { name: 'Working', color: 'working' },
  { name: 'Review', color: 'accent' },
  { name: 'Done', color: 'done' },
];

export function board(ui) {
  const { sessions, selected, state, t, text, button } = ui;
  const selectedOnly = state.boardScope === 'selected';
  const scope = JSON.stringify([selectedOnly, selectedOnly ? selected?.address : null,
    sessions.filter(s => !selectedOnly || s.address === selected?.address)
      .map(s => [s.address, s.feed, s.snapshot?.session]).sort()]);
  if (state.boardSource !== scope) {
    state.boardSource = scope;
    state.boardPage = 0;
    state.boardExpanded = null;
  }
  const cards = [];
  const seen = new Set();
  let unavailable = 0;
  let partial = 0;
  for (const session of sessions) {
    if (session.omp === false || selectedOnly && session.address !== selected?.address || seen.has(session.address)) continue;
    seen.add(session.address);
    const snapshot = session.snapshot;
    if (!snapshot || Math.abs(ui.now - snapshot.updated) > 90000) { unavailable++; continue; }
    if (snapshot.truncated) partial++;
    const workers = new Set();
    for (const worker of snapshot.workers) {
      if (workers.has(worker.id)) continue;
      workers.add(worker.id);
      const root = worker.parent == null;
      const review = root && snapshot.review;
      const status = root ? session.status : worker.status;
      const todos = worker.todos;
      const current = todos?.filter(todo => todo.status === 'in_progress') ?? [];
      const pending = todos?.filter(todo => todo.status === 'pending') ?? [];
      const completed = todos?.filter(todo => todo.status === 'completed').length ?? 0;
      const omitted = worker.todosOmitted ?? 0;
      if (!root && status === 'idle' && !todos?.length && !worker.progress && !worker.intent) continue;
      const completeProgress = worker.progress && worker.progress.done === worker.progress.total;
      const omittedUnresolved = omitted && !completeProgress;
      const finished = (todos?.length > 0 || completeProgress) && !pending.length && !current.length && !omittedUnresolved;
      const legacyPending = todos === undefined && worker.progress && worker.progress.done < worker.progress.total;
      const lane = review ? 'Review'
        : status === 'blocked' || status === 'error' || worker.tool === 'ask' ? 'Waiting'
        : status === 'working' && worker.ended == null ? 'Working'
        : (status === 'done' || finished) && !pending.length && !current.length && !omittedUnresolved && !legacyPending ? 'Done' : 'Waiting';
      const title = review ? review.title || 'Plan awaiting review'
        : current[0]?.title || (pending[0] ? `Queued · ${pending[0].title}` : null) || worker.intent || worker.progress?.current
          || (finished ? 'Reported todos complete' : status === 'done' ? 'Worker finished' : 'No current task reported');
      cards.push({ session, worker, lane, title, current, pending, completed, omitted, omittedUnresolved, review, status, todos });
    }
  }
  const counts = new Map(LANES.map(lane => [lane.name, 0]));
  for (const card of cards) counts.set(card.lane, counts.get(card.lane) + 1);
  cards.sort((a, b) => LANES.findIndex(l => l.name === a.lane) - LANES.findIndex(l => l.name === b.lane)
    || a.session.address.localeCompare(b.session.address) || a.worker.id.localeCompare(b.worker.id));
  const lastPage = Math.max(0, Math.ceil(cards.length / PAGE) - 1);
  state.boardPage = Math.max(0, Math.min(state.boardPage ?? 0, lastPage));
  const start = state.boardPage * PAGE;
  const visible = cards.slice(start, start + PAGE);
  const note = (label, color = t.muted) => div().w_full().text_size(12).text_color(color).whitespace_normal().child(label);
  const rows = [
    h_flex().w_full().gap(6).items_center().flex_wrap()
      .child(text(`Worker board · ${cards.length}`, t.accent).flex_1())
      .child(button('board-all', 'All sessions', () => { state.boardScope = 'all'; }, !selectedOnly))
      .child(button('board-selected', 'Selected session', () => { state.boardScope = 'selected'; }, selectedOnly)),
  ];
  if (unavailable) rows.push(note(`${unavailable} OMP feed${unavailable === 1 ? '' : 's'} unavailable or stale · not classified`, t.working));
  if (partial) rows.push(note(`${partial} partial snapshot${partial === 1 ? '' : 's'} · workers or todos may be missing`, t.working));
  if (!cards.length) rows.push(note(selectedOnly && !selected ? 'Select an OMP session to see its workers.' : 'No workers reported in fresh OMP feeds.'));
  for (const lane of LANES) {
    const laneCards = visible.filter(card => card.lane === lane.name);
    rows.push(h_flex().w_full().items_center().gap(8).mt(6)
      .child(text(lane.name, t[lane.color]).font_bold())
      .child(text(`${counts.get(lane.name)}`, t[lane.color]))
      .child(text(counts.get(lane.name) && !laneCards.length ? 'On another page' : '', t.dim).flex_1()));
    for (const card of laneCards) {
      const { session, worker, review, todos, current, pending, omitted, status } = card;
      const id = `${encodeURIComponent(session.address)}-${encodeURIComponent(worker.id)}`;
      const host = session.machine ?? (session.address.includes('/') ? session.address.split('/')[0] : 'local');
      const box = v_flex().w_full().gap(5).p(10).rounded(6).bg(t.raised).border_1().border_color(t.border)
        .child(h_flex().w_full().gap(8).items_center()
          .child(text(worker.id).font_bold().flex_1())
          .child(text(review ? 'Plan review' : `${status}${worker.tool ? ` · ${worker.tool}` : ''}`, t[lane.color])))
        .child(text(`${host} · ${session.address} · ${session.title || 'Untitled session'}`, t.muted))
        .child(note(card.title, t.foreground));
      const phase = current[0]?.phase ?? (!current.length ? pending[0]?.phase : null);
      if (phase) box.child(note(`Phase · ${phase}`));
      if (todos !== undefined) {
        box.child(note(`Todos · ${worker.progress?.done ?? card.completed}/${worker.progress?.total ?? todos.length} complete · ${current.length} active · ${pending.length} pending${omitted ? ` · ${omitted} omitted` : ''}`));
        const next = current.length || review ? pending[0] : pending[1];
        if (next) box.child(note(`Next · ${next.title}${next.phase ? ` · ${next.phase}` : ''}`));
        if (current.length > 1) box.child(note(`${current.length - 1} more active todo${current.length === 2 ? '' : 's'}`, t.working));
        if (status === 'done' && (pending.length || current.length || card.omittedUnresolved)) {
          box.child(note('Worker finished with unresolved or omitted todos. Completion is not assumed.', t.working));
        }
        if (!todos.length && !omitted) box.child(note('No todos reported. Lane follows worker status.'));
        if (todos.length) {
          const expanded = state.boardExpanded === id;
          box.child(button(`board-todos-${id}`, expanded ? 'Hide todos' : `Show todos (${todos.length})`, () => {
            state.boardExpanded = state.boardExpanded === id ? null : id;
          }, expanded));
          if (expanded) {
            for (const todo of todos) {
              box.child(note(`${TODO_LABEL[todo.status]} · ${todo.title}${todo.phase ? ` · ${todo.phase}` : ''}`,
                todo.status === 'in_progress' ? t.working : todo.status === 'completed' ? t.dim : t.foreground));
            }
          }
        }
      } else {
        box.child(note(worker.progress
          ? `Legacy progress · ${worker.progress.done}/${worker.progress.total}${worker.progress.current ? ` · ${worker.progress.current}` : ''}`
          : 'Legacy feed · todo details unavailable'));
      }
      if (lane.name === 'Waiting' && status === 'idle' && worker.tool !== 'ask') {
        box.child(note('Not actively running. Pending work does not mean it has started.'));
      }
      box.child(h_flex().w_full().gap(6).flex_wrap()
        .child(button(`board-inspect-${id}`, 'Session inspector', () => ui.openTab('Inspector', session.address)))
        .when(Boolean(review), el => el.child(button(`board-plans-${id}`, 'Plans', () => ui.openTab('Plans', session.address))))
        .child(button(`board-peek-${id}`, 'Open owning terminal', () => ui.peek(session.address))));
      rows.push(box);
    }
  }
  if (lastPage > 0) {
    const nav = h_flex().w_full().gap(6).items_center();
    if (state.boardPage > 0) nav.child(button('board-prev', 'Previous', () => { state.boardPage--; }));
    nav.child(text(`${start + 1}–${Math.min(start + PAGE, cards.length)} of ${cards.length}`, t.muted).flex_1());
    if (state.boardPage < lastPage) nav.child(button('board-next', 'Next', () => { state.boardPage++; }));
    rows.push(nav);
  }
  return rows;
}

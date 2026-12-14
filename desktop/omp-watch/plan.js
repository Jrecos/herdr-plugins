import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

const GUIDES = [
  {
    id: 'section', label: 'Section note',
    steps: [
      'Open the review terminal. If Plan Review is dismissed, type /plan-review yourself.',
      'Press Tab or Shift+Tab to focus Contents, then Up/Down to choose a section.',
      'Press a to add a note. Press e to edit an existing note. An empty saved note deletes it.',
      'After a note is added, the primary action becomes Refine plan. Read it before confirming.',
    ],
  },
  {
    id: 'line', label: 'Line note',
    steps: [
      'Open the review terminal. If Plan Review is dismissed, type /plan-review yourself.',
      'Press Tab or Shift+Tab to focus the plan body, then Up/Down to focus a visible line.',
      'Press a to annotate that line, or e to edit its existing note. PageUp/PageDown scroll the plan.',
      'Use u to undo an annotation change. Review your notes before choosing Refine plan.',
    ],
  },
  {
    id: 'reopen', label: 'Reopen dismissed',
    steps: [
      'Open the same session shown below. A review belongs to that session, not its parent.',
      'If Plan Review is already open, continue there. Otherwise type /plan-review in its composer.',
      'Escape dismisses Plan Review without approving or leaving plan mode.',
      'Section edits and annotations are retained when you dismiss and reopen the review.',
    ],
  },
];

export function plan(ui) {
  const { t, sessions, selected, state } = ui;
  const pending = sessions.filter(session => session.snapshot?.review);
  const unavailable = sessions.filter(session => !session.snapshot).length;
  const guide = GUIDES.find(item => item.id === state.planGuide) ?? GUIDES[0];
  const note = (label, color = t.muted) => div().w_full().text_size(12).text_color(color).child(label);
  const rows = [
    ui.text(`Pending Plan Reviews · ${pending.length}`, t.accent),
    note('Open the actual OMP terminal over this workspace. Nothing is typed, submitted or approved for you.'),
  ];

  if (!pending.length) rows.push(note('No pending Plan Reviews reported by the available snapshots.'));
  if (unavailable) rows.push(note(`Review status unavailable for ${unavailable} terminals without an OMP feed.`));

  for (const session of pending) {
    const review = session.snapshot.review;
    const id = encodeURIComponent(session.address);
    rows.push(v_flex().w_full().gap(5).p(10).rounded(6)
      .bg(selected?.address === session.address ? t.selected : t.raised)
      .child(ui.text(review.title || 'Untitled plan', t.foreground))
      .child(ui.text(`${session.address} · ${session.title || 'Untitled session'}`, t.muted))
      .child(h_flex().gap(6).items_center()
        .child(ui.button(`plan-select-${id}`, 'Review guide', () => ui.select(session.address), selected?.address === session.address))
        .child(ui.button(`plan-open-${id}`, 'Open review terminal', () => {
          ui.select(session.address);
          ui.peek(session.address);
        })))
      .child(note(`Snapshot ${ui.age(Math.max(0, ui.now - session.snapshot.updated))} ago. Review availability can change.`)));
  }

  rows.push(ui.text('Annotation guide', t.accent));
  rows.push(h_flex().gap(6).children(GUIDES.map(item => ui.button(`plan-guide-${item.id}`, item.label, () => {
    state.planGuide = item.id;
  }, guide.id === item.id))));

  if (selected && !pending.length) {
    rows.push(ui.text(`Target session · ${selected.address}`, t.accent));
    if (!selected.snapshot) rows.push(note(selected.reason || 'No snapshot available. Review state is unknown.', t.working));
    else if (!selected.snapshot.review) rows.push(note('This snapshot reports no pending review. Open this session to check or reopen an existing plan.'));
    rows.push(ui.button('plan-open-selected', 'Open selected session', () => ui.peek(selected.address)));
  } else if (!pending.length) {
    rows.push(note('Select an OMP session to reopen its plan.'));
  }
  rows.push(...guide.steps.map((step, index) => note(`${index + 1}. ${step}`)));
  rows.push(note('Contents appears only for plans with at least two headings. Use a line note otherwise.'));
  rows.push(note('Enter confirms the focused action. Approval starts implementation immediately.', t.working));
  rows.push(note('Controls follow omp.sh/docs/plan. Herdr uses the plain-terminal keyboard controls, not Tern inline comments.'));
  return rows;
}

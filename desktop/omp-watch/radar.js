import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

const STALL = 180000;
const LONG_TOOL = 120000;
const RECENT = 600000;
const PAGE = 12;
const toolName = event => event.label.split(' · ')[0];

export function radar(ui) {
  const { t, now, sessions, state, text, button, age } = ui;
  const findings = [];
  let unavailable = 0;
  let legacy = 0;
  for (const session of sessions) {
    const snapshot = session.snapshot;
    if (!snapshot || Math.abs(now - snapshot.updated) > 90000) {
      if (session.omp !== false) unavailable++;
      continue;
    }
    if (!Array.isArray(snapshot.calls)) legacy++;
    const suppressed = snapshot.review || ['blocked', 'idle', 'done'].includes(session.status)
      ? snapshot.workers.find(w => !w.parent) : null;
    const events = new Map();
    const calls = new Map();
    for (const event of snapshot.events) {
      if (event.at > now) continue;
      if (!events.has(event.worker)) events.set(event.worker, []);
      events.get(event.worker).push(event);
    }
    for (const call of snapshot.calls ?? []) {
      if (call.start > now) continue;
      if (!calls.has(call.worker)) calls.set(call.worker, []);
      calls.get(call.worker).push(call);
    }
    for (const worker of snapshot.workers) {
      if (worker.status !== 'working' || worker.ended != null || worker.tool === 'ask') continue;
      if (worker === suppressed) continue;
      const activity = (events.get(worker.id) ?? []).filter(event => event.at >= worker.started);
      const executions = (calls.get(worker.id) ?? []).filter(call => call.start >= worker.started);
      const failures = new Map();
      const outcomes = Array.isArray(snapshot.calls)
        ? executions.filter(call => call.end != null && call.end <= now && (call.state === 'ok' || call.state === 'error'))
          .map(call => ({ at: call.end, tool: call.tool, error: call.state === 'error' }))
        : activity.filter(event => event.kind === 'error' || event.kind === 'result')
          .map(event => ({ at: event.at, tool: toolName(event), error: event.kind === 'error' }));
      outcomes.sort((a, b) => a.at - b.at);
      for (const outcome of outcomes) {
        if (outcome.at < now - RECENT) continue;
        if (!outcome.error) failures.delete(outcome.tool);
        else {
          const streak = failures.get(outcome.tool) ?? { count: 0, at: outcome.at };
          streak.count++;
          streak.at = outcome.at;
          failures.set(outcome.tool, streak);
        }
      }
      let finding;
      for (const [tool, streak] of failures) {
        if (streak.count < 3) continue;
        if (!finding || streak.count > finding.count || streak.count === finding.count && streak.at > finding.at) {
          finding = { rank: 0, kind: 'Repeated failures', at: streak.at, count: streak.count,
            evidence: `${tool} · ${streak.count} failures in 10m without a successful retry` };
        }
      }
      let longestRunningCall;
      for (const call of executions) {
        if (call.state !== 'running' || call.end != null || call.tool === 'ask') continue;
        if (!longestRunningCall || call.start < longestRunningCall.start) longestRunningCall = call;
      }
      if (!longestRunningCall && worker.tool && Number.isSafeInteger(worker.toolStarted) && worker.toolStarted >= worker.started) {
        longestRunningCall = { tool: worker.tool, start: worker.toolStarted, intent: worker.intent };
      }
      if (!finding && longestRunningCall && now - longestRunningCall.start >= LONG_TOOL) {
        finding = { rank: 1, kind: 'Long-running tool', at: longestRunningCall.start,
          evidence: `${longestRunningCall.tool} · running${longestRunningCall.intent ? ` · ${longestRunningCall.intent}` : ''}` };
      }
      let last = worker.started;
      let evidence = 'Turn started. No later work event retained.';
      for (const event of activity) {
        if (event.at >= last) { last = event.at; evidence = `${event.kind} · ${event.label}`; }
      }
      for (const call of executions) {
        const at = call.end ?? call.start;
        if (at <= now && at >= last) { last = at; evidence = `${call.tool} · ${call.state}`; }
      }
      if (!finding && !longestRunningCall && !worker.tool && now - last >= STALL) {
        finding = { rank: 2, kind: 'Suspected stall', at: last, evidence: `Last work · ${evidence}` };
      }
      if (finding) findings.push({ ...finding, session, worker: worker.id });
    }
  }
  findings.sort((a, b) => a.rank - b.rank || a.at - b.at
    || a.session.address.localeCompare(b.session.address) || a.worker.localeCompare(b.worker));
  const lastPage = Math.max(0, Math.ceil(findings.length / PAGE) - 1);
  state.radarPage = Math.max(0, Math.min(state.radarPage ?? 0, lastPage));
  const start = state.radarPage * PAGE;
  const rows = [
    text(`Radar · ${findings.length} suspected issue${findings.length === 1 ? '' : 's'}`, findings.length ? t.working : t.done),
    div().text_size(12).text_color(t.muted).whitespace_normal()
      .child('Failures first, then tools running 2m+, then no work for 3m+. Signals, not proof. Fresh heartbeats do not count as work.'),
  ];
  if (unavailable) rows.push(text(`${unavailable} OMP feed${unavailable === 1 ? '' : 's'} unavailable or stale · not assessed`, t.muted));
  if (legacy) rows.push(text(`${legacy} legacy feed${legacy === 1 ? '' : 's'} · tool durations unavailable`, t.muted));
  if (!findings.length) rows.push(text('No actionable signals in fresh, working sessions.', t.done));
  for (const finding of findings.slice(start, start + PAGE)) {
    const { session, worker } = finding;
    const color = finding.rank === 0 ? t.blocked : t.working;
    const host = session.machine ?? (session.address.includes('/') ? session.address.split('/')[0] : 'local');
    rows.push(v_flex().w_full().gap(7).p(10).rounded(6).bg(t.popover).border_1().border_color(t.border)
      .child(h_flex().w_full().gap(8)
        .child(text(finding.kind, color).font_bold().flex_1())
        .child(text(`${age(Math.max(0, now - finding.at))} ${finding.rank === 0 ? 'since failure' : finding.rank === 1 ? 'running' : 'quiet'}`, color)))
      .child(text(`${host} · ${session.address} · worker ${worker}`, t.muted))
      .child(text(session.title || session.address))
      .child(div().w_full().text_size(13).text_color(t.foreground).whitespace_normal().child(finding.evidence))
      .child(h_flex().w_full().gap(6)
        .child(button(`radar-cards-${session.address}-${worker}`, 'Cards', () => ui.openTab('Cards', session.address)))
        .child(button(`radar-terminal-${session.address}-${worker}`, 'Open terminal', () => ui.peek(session.address)))));
  }
  if (lastPage > 0) {
    const navigation = h_flex().w_full().gap(6).items_center();
    if (state.radarPage > 0) navigation.child(button('radar-prev', 'Previous', () => { state.radarPage--; }));
    navigation.child(text(`${start + 1}–${Math.min(start + PAGE, findings.length)} of ${findings.length}`, t.muted).flex_1());
    if (state.radarPage < lastPage) navigation.child(button('radar-next', 'Next', () => { state.radarPage++; }));
    rows.push(navigation);
  }
  return rows;
}

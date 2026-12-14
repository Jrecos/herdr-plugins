import { h_flex, v_flex } from 'gpui-base';

const pageSize = 20;
const timestamp = value => Number.isFinite(value) && value > 0;
const version = value => typeof value === 'string' && value.trim() ? value : null;

function health(session, now) {
  const updated = session.snapshot?.updated ?? session.updated;
  if (timestamp(updated) && updated - now > 90000) return ['Clock skew', 'working', false];
  if (timestamp(updated) && now - updated > 90000) return ['Stale feed', 'working', false];
  if (session.snapshot) return [session.snapshot.runtime ? 'Live feed' : 'Legacy feed', session.snapshot.runtime ? 'done' : 'working', true];
  if (/read|invalid/i.test(session.reason ?? '') && !/reading/i.test(session.reason ?? '')) return ['Read error', 'blocked', false];
  if (!session.feed) return ['Missing feed', 'working', false];
  if (/reading/i.test(session.reason ?? '')) return ['Reading feed', 'muted', false];
  return ['Missing snapshot', 'working', false];
}

export function fleet(ui) {
  const { t, text, button, now, state } = ui;
  const machines = new Map((ui.machines ?? []).map(machine => [machine.name ?? null, { ...machine, sessions: [] }]));
  for (const session of ui.sessions) {
    if (!session.omp && !session.snapshot) continue;
    const name = session.machine ?? (session.address.includes('/') ? session.address.split('/')[0] : null);
    if (!machines.has(name)) machines.set(name, { name, layout: 'ready', sessions: [] });
    machines.get(name).sessions.push({ session, health: health(session, now) });
  }
  let covered = 0, total = 0;
  for (const machine of machines.values()) for (const row of machine.sessions) {
    total++;
    if (row.health[2]) covered++;
  }
  const output = [text(`Feed coverage ${covered}/${total} OMP sessions`, covered === total && total ? t.done : t.muted),
    text('Coverage includes fresh legacy feeds.', t.dim),
    text('Extension updates require an OMP restart, not reload-plugins.', t.muted)];
  if (!machines.size) return [...output, text('No machines or OMP sessions available.', t.dim)];
  state.pages ??= {};
  for (const [name, machine] of machines) {
    const key = JSON.stringify(name);
    const installed = ui.installs?.get(name);
    const sessions = machine.sessions;
    sessions.sort((a, b) => Number(b.session.status === 'blocked' || b.session.status === 'error') - Number(a.session.status === 'blocked' || a.session.status === 'error')
      || a.session.address.localeCompare(b.session.address));
    const fresh = sessions.filter(row => row.health[2]).length;
    const group = v_flex().w_full().min_w(0).gap(6).p(10).rounded(6).bg(t.raised);
    group.child(text(name ?? 'Local machine', t.accent).font_bold());
    group.child(text(`${machine.layout === 'unavailable' ? 'Unavailable' : machine.layout === 'loading' ? 'Loading inventory' : 'Connected'} · ${fresh}/${sessions.length} feeds covered`, machine.layout === 'unavailable' ? t.blocked : t.muted));
    if (machine.layout !== 'ready') group.child(text('Version check unavailable', t.dim));
    else if (!installed) group.child(text('Installed versions pending', t.dim));
    else if (installed.error) group.child(text('Installed versions unavailable · read error', t.blocked));
    else {
      group.child(text(`Installed OMP ${version(installed.omp) ?? 'unknown'}`, t.muted));
      group.child(text(`Installed Watch ${version(installed.watch) ?? 'unknown'}`, t.muted));
      if (timestamp(installed.at)) group.child(text(installed.at - now > 90000 ? 'Version check clock skew' : `Version check ${ui.age(Math.max(0, now - installed.at))} ago`, t.dim));
    }
    if (!sessions.length) group.child(text(machine.layout === 'unavailable' ? 'Session inventory unavailable. No coverage inferred.' : machine.layout === 'loading' ? 'Waiting for session inventory.' : 'No OMP sessions.', t.dim));
    const pages = Math.ceil(sessions.length / pageSize);
    const page = Math.min(Math.max(0, state.pages[key] ?? 0), Math.max(0, pages - 1));
    if (pages > 1) group.child(h_flex().gap(6).items_center()
      .child(button(`fleet-prev-${key}`, 'Previous', () => { state.pages[key] = Math.max(0, page - 1); }))
      .child(text(`${page + 1}/${pages}`, t.dim))
      .child(button(`fleet-next-${key}`, 'Next', () => { state.pages[key] = Math.min(pages - 1, page + 1); })));
    for (const { session, health: [label, color] } of sessions.slice(page * pageSize, (page + 1) * pageSize)) {
      const row = v_flex().w_full().min_w(0).gap(4).pt(8).border_t(1).border_color(t.border);
      row.child(text(`${session.address} · ${session.title || 'Untitled session'}`));
      row.child(text(`Status ${session.status || 'unknown'}`, t[session.status] ?? t.muted));
      row.child(text(label, t[color]));
      const updated = session.snapshot?.updated ?? session.updated;
      row.child(text(timestamp(updated) ? updated > now + 90000 ? 'Feed time is ahead of this machine' : `Feed updated ${ui.age(Math.max(0, now - updated))} ago` : 'Feed update time unknown', t.dim));
      const loaded = session.snapshot?.runtime;
      for (const [field, title] of [['omp', 'OMP'], ['watch', 'Watch']]) {
        const current = version(loaded?.[field]);
        const target = installed && !installed.error ? version(installed[field]) : null;
        if (field === 'watch' && target === 'absent') {
          row.child(text(`Loaded Watch ${current ?? 'unknown'} · not installed at the default path`, t.working));
          continue;
        }
        const differs = current && target && current !== target;
        row.child(text(`Loaded ${title} ${current ?? 'unknown'}${differs ? ' · differs from installed' : current && target ? ' · matches installed' : ''}`, differs ? t.working : t.muted));
        if (differs) row.child(text(`Restart OMP to load installed ${title}.`, t.working));
      }
      if (session.snapshot && !loaded) row.child(text('Legacy snapshot. Loaded versions are not reported.', t.dim));
      row.child(button(`fleet-open-${key}-${session.address}`, 'Open terminal', () => ui.peek(session.address)));
      group.child(row);
    }
    output.push(group);
  }
  return output;
}

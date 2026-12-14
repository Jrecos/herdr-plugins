import { h_flex, v_flex } from 'gpui-base';

const known = value => Number.isFinite(value) && value >= 0;
const memory = bytes => bytes < 1024 * 1024
  ? `${(bytes / 1024).toFixed(1)} KiB`
  : bytes < 1024 * 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
    : `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;

export function resources(ui) {
  const { t, sessions, state, text, button, now, age } = ui;
  const sort = state.sort === 'rss' ? 'rss' : 'cpu';
  const rows = sessions.filter(session => session.omp).map(session => {
    const sample = session.snapshot?.resources;
    const sampled = known(sample?.at);
    const stale = sampled && Math.abs(now - sample.at) > 90000;
    return { session, sample, sampled, stale };
  });
  const value = row => row.sampled && !row.stale && known(row.sample?.[sort]) ? row.sample[sort] : -1;
  rows.sort((a, b) => value(b) - value(a) || a.session.address.localeCompare(b.session.address));
  const line = () => h_flex().w_full().min_w(0).gap(8).items_center();
  const output = [
    text('OMP process only. Internal workers share it.', t.muted),
    text('Child processes excluded. CPU 100% = one core.', t.dim),
    line()
      .child(button('resources-sort-cpu', 'Highest CPU', () => { state.sort = 'cpu'; }, sort === 'cpu'))
      .child(button('resources-sort-rss', 'Highest RSS', () => { state.sort = 'rss'; }, sort === 'rss')),
  ];
  if (!rows.length) return [...output, text('No OMP sessions. Other agents are not measured.', t.dim)];
  for (const { session, sample, sampled, stale } of rows) {
    const cpu = known(sample?.cpu) ? `${sample.cpu.toFixed(1)}%` : 'unknown';
    const rss = known(sample?.rss) ? memory(sample.rss) : 'unknown';
    const pid = Number.isSafeInteger(sample?.pid) && sample.pid > 0 ? sample.pid : 'unknown';
    const workers = session.snapshot?.workers?.reduce((count, worker) => count + (worker.parent != null ? 1 : 0), 0) ?? null;
    const color = stale ? t.working : !sampled ? t.dim : t.foreground;
    const block = v_flex().w_full().min_w(0).gap(5).p(10).rounded(6).bg(t.raised)
      .child(line()
        .child(text(`${session.machine ?? 'Local'} · ${session.address}`, t.accent).flex_1())
        .child(button(`resources-inspect-${session.address}`, 'Inspect', () => ui.openTab('Inspector', session.address))))
      .child(text(session.title || 'Untitled session', t.muted))
      .child(text(`PID ${pid} · ${workers === null ? 'Internal workers unknown' : `${workers} internal worker${workers === 1 ? '' : 's'}`}`, t.dim))
      .child(text(`${stale ? 'Last ' : ''}CPU ${cpu} · RSS ${rss}`, color));
    if (!sampled) block.child(text(session.reason || 'Process sample unavailable. Update the watch extension.', t.dim));
    else block.child(text(`${stale ? 'Stale' : 'Sampled'} ${age(Math.max(0, now - sample.at))} ago${sample.at > now ? ' · host clock ahead' : ''}`, stale ? t.working : t.dim));
    output.push(block);
  }
  return output;
}

import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

const dayMs = 86400000;
const dateKey = ms => new Date(ms).toISOString().slice(0, 10);
const amount = (cost, requests, priced) => `${priced ? `$${cost.toFixed(2)} · ` : ''}${requests} request${requests === 1 ? '' : 's'}`;

// Host-local calendar dates are keys, not instants in the desktop's time zone.
export function calendar({ today, days }) {
  const end = Date.parse(today);
  const start = end - (364 + (new Date(end).getUTCDay() + 6) % 7) * dayMs;
  const points = new Map(days.map(d => [d.day, d]));
  const year = [], month = [];
  let streak = 0, longest = 0;
  for (let ms = start; ms <= end; ms += dayMs) {
    const point = points.get(dateKey(ms));
    if (!point || !(point.requests || point.cost)) { streak = 0; continue; }
    year.push(point);
    if (ms >= end - 29 * dayMs) month.push(point);
    longest = Math.max(longest, ++streak);
  }
  const priced = year.some(p => p.cost > 0);
  const weight = p => priced ? p.cost : p.requests;
  const busiest = year.reduce((best, p) => !best || weight(p) > weight(best) ? p : best, null);
  const total = list => amount(list.reduce((sum, p) => sum + p.cost, 0), list.reduce((sum, p) => sum + p.requests, 0), priced);
  const rows = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((name, i) => {
    let row = name + '  ';
    for (let ms = start + i * dayMs; ms <= end; ms += 7 * dayMs) {
      const p = points.get(dateKey(ms));
      row += p && weight(p) > 0 ? '·░▒▓█'[Math.ceil(4 * Math.sqrt(weight(p) / weight(busiest)))] : '·';
    }
    return row;
  });
  return { year: total(year), month: total(month), active: year.length, longest, rows,
    busiest: busiest ? `${busiest.day} · ${total([busiest])}` : 'No activity yet' };
}

export function overview({ t, now, age, state }) {
  const { quotas, activity } = state;
  const line = (value, color = t.foreground) => div().min_w(0).whitespace_normal().text_color(color).child(value);
  const card = (label, value) => v_flex().gap(2).p(7).rounded(6).bg(t.raised)
    .children([line(label, t.muted).text_size(12), line(value, t.accent).text_size(12).font_bold()]);
  const rows = [], cards = [], limits = [];
  let tightest;
  for (const provider of quotas ?? []) {
    const body = [line(`${provider.provider} · ${provider.accounts} account${provider.accounts === 1 ? '' : 's'}`, t.accent).font_bold()];
    if (!provider.windows.length) body.push(line('No quotas reported', t.muted));
    for (const w of provider.windows) {
      if (w.fraction == null) { body.push(line(`${w.label} · not reported`, t.muted)); continue; }
      const used = Math.min(12, Math.max(0, Math.round(12 * w.fraction)));
      const remaining = `${Math.max(0, Math.round(100 * (1 - w.fraction)))}% left`;
      const ms = w.resetsAt - now;
      const reset = ms > 0 ? ` · resets in ${ms >= dayMs ? `${Math.floor(ms / dayMs)}d ${Math.floor(ms % dayMs / 3600000)}h` : age(ms)}` : '';
      body.push(line(`${w.label}  ${'█'.repeat(used)}${'░'.repeat(12 - used)}  ${remaining}${reset}`, w.fraction >= 0.9 ? t.blocked : t.foreground).text_size(12));
      if (!tightest || tightest.fraction < w.fraction) tightest = { fraction: w.fraction, value: `${provider.provider} · ${w.label} · ${remaining}` };
    }
    limits.push(v_flex().gap(4).p(9).rounded(6).bg(t.raised).children(body));
  }
  if (tightest) cards.push(card('Tightest quota', tightest.value));
  if (activity) cards.push(card('Past year', activity.year), card('Last 30 days', activity.month), card('Busiest day', activity.busiest));
  if (cards.length) rows.push(h_flex().gap(6).flex_wrap().children(cards));
  const body = h_flex().gap(10).flex_wrap();
  const providers = v_flex().gap(6).min_w(0);
  if (limits.length) providers.children(limits);
  else providers.child(line(quotas === undefined ? 'Loading provider limits…' : quotas ? 'No quotas reported' : 'Quotas unavailable. Check Details for account status.', t.muted));
  body.child(providers);
  if (!activity) body.child(line(activity === undefined ? 'Loading usage history…' : 'History unavailable. Check OMP stats and Python 3 on this machine.', t.muted));
  else {
    body.child(v_flex().gap(2).p(9).rounded(6).bg(t.raised)
      .child(line(`Activity · 53 weeks${activity.cached ? ' · stored totals only' : ''}`, t.accent))
      .children(activity.rows.map(row => line(row, t.done).text_size(11)))
      .child(line(`${activity.active} active days · longest streak ${activity.longest} days`, t.muted).text_size(12)));
  }
  rows.push(body);
  return rows;
}

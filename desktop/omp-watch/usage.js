import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { readUsage } from './usage-report.js';
import { readActivity } from './usage-activity.js';
import { readQuotas } from './usage-quotas.js';
import { calendar, overview } from './usage-overview.js';
import { usage as sessionUsage } from './session-usage.js';

export function initUsage() {
  return { active: false, mode: 'overview', status: 'idle', report: '', request: null, at: 0, sessions: {} };
}

function target(state, selected) {
  if (!Object.hasOwn(state, 'machine')) state.machine = selected?.machine ?? null;
}

export function setUsageActive(state, active) {
  if (state.active && !active) {
    state.request = null;
    if (state.status === 'loading') state.status = 'idle';
  }
  state.active = active;
}

export function tickUsage(ui, cx) {
  const { state } = ui;
  target(state, ui.selected);
  if (!state.active || state.mode === 'sessions' || state.request || state.status !== 'idle') return;
  const request = { machine: state.machine, mode: state.mode };
  state.request = request;
  state.status = 'loading';
  state.activity = state.quotas = undefined;
  cx.spawn(async cx => {
    try {
      if (request.mode === 'overview') {
        const receive = async (key, promise) => {
          const result = await promise.catch(() => null);
          if (!state.active || state.request !== request) return;
          state[key] = result;
          cx.notify();
        };
        await Promise.all([
          receive('quotas', readQuotas(request.machine)),
          receive('activity', readActivity(request.machine).then(data => ({ ...calendar(data), cached: data.cached }))),
        ]);
        if (state.request === request) state.status = 'ready';
        return;
      }
      const report = await readUsage(request.machine, request.mode);
      if (!state.active || state.request !== request) return;
      state.report = report;
      state.status = report.trim() ? 'ready' : 'missing';
    } catch {
      if (!state.active || state.request !== request) return;
      state.report = '';
      state.status = 'error';
    } finally {
      if (state.active && state.request === request) {
        state.request = null;
        state.at = Date.now();
        cx.notify();
      }
    }
  });
}

export function usage(ui) {
  const { state, t, button } = ui;
  target(state, ui.selected);
  const line = (value, color = t.foreground) => div().w_full().min_w(0).whitespace_normal()
    .font_family('JetBrains Mono').text_size(13).text_color(color).child(value || ' ');
  const change = (cx, values) => {
    if (!state.active) return;
    Object.assign(state, values, { request: null, status: 'idle', report: '', at: 0 });
    tickUsage({ ...ui, now: Date.now() }, cx);
  };
  const controls = [
    ...['overview', 'usage', 'stats', 'sessions'].map(mode => button(`usage-mode-${mode}`,
      mode === 'usage' ? 'Details' : mode[0].toUpperCase() + mode.slice(1), cx => {
        if (state.mode !== mode) change(cx, { mode });
      }, state.mode === mode)),
    ...(state.mode === 'sessions' ? [] : [button('usage-refresh', 'Refresh', cx => {
      if (!state.request) change(cx, {});
    })]),
  ];
  const toolbar = h_flex().gap(6).flex_wrap().items_center().children(controls);
  if (state.mode === 'sessions') return [toolbar, ...sessionUsage({ ...ui, state: state.sessions })];
  const hosts = [...new Set([null, state.machine, ...(ui.machines ?? []).map(machine => machine.name)])];
  const rows = [toolbar];
  if (state.at) toolbar.child(ui.text(`Checked ${ui.age(Math.max(0, ui.now - state.at))} ago`, t.muted));
  const machines = hosts.length === 1 ? toolbar : h_flex().gap(6).flex_wrap();
  if (machines !== toolbar) rows.push(machines);
  machines.children(hosts.map((machine, i) => button(`usage-host-${i}`,
    machine ?? 'Local machine', cx => {
      if (state.machine !== machine) change(cx, { machine });
    }, machine === state.machine)));
  if (state.mode === 'overview') return [...rows, ...overview(ui)];
  if (state.status === 'idle' || state.status === 'loading') rows.push(line('Loading native OMP report…', t.muted));
  else if (state.status === 'error') rows.push(line('Cannot read the native OMP report on the selected machine.', t.blocked));
  else if (state.status === 'missing') rows.push(line('No native OMP report available on the selected machine.', t.muted));
  else for (const value of state.report.split('\n')) {
    const heading = /^\S.*(?:—.*\baccounts?\b|:)\s*$/.test(value);
    rows.push(line(value, heading ? t.accent : t.foreground));
  }
  return rows;
}

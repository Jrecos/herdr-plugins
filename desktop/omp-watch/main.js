import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { agents, checking, closeOverlay, exec, home, machines, nextCommand, props, readTextFile, run, terminals, window } from 'herdr';
import { progress } from './progress.js';
import { inbox } from './inbox.js';
import { inspector } from './inspector.js';
import { timeline } from './timeline.js';
import { usage, initUsage, setUsageActive, tickUsage } from './usage.js';
import { plan } from './plan.js';
import { source, decode } from './snapshot.js';
import { cards } from './cards.js';
import { radar } from './radar.js';
import { fleet } from './fleet.js';
import { resources } from './resources.js';
import { board } from './board.js';
import { spawn, initSpawn } from './spawn.js';
import { handoff, initHandoff } from './handoff.js';
import { diffs, initDiffs, tickDiffs } from './diffs.js';
import { conflicts } from './conflicts.js';
import { review, initReview } from './review.js';
import { artifacts, initArtifacts } from './artifacts.js';
import { browser, initBrowser } from './browser.js';
import { voice, initVoice } from './voice.js';
import { clearPreview, preview, previewRow } from './media.js';

const interactive = { Artifacts: initArtifacts, Browser: initBrowser, Voice: initVoice };
const identity = (s, keepSession = false) => s
  ? JSON.stringify([s.address, s.machine, s.cwd, s.feed, s.snapshot?.session ?? (keepSession ? s.session : undefined)]) : null;

const tabs = { Progress: progress, Board: board, Inbox: inbox, Radar: radar, Spawn: spawn, Handoff: handoff,
  Diffs: diffs, Conflicts: conflicts, Review: review,
  Artifacts: artifacts, Browser: browser, Voice: voice,
  Fleet: fleet, Resources: resources, Cards: cards, Inspector: inspector, Timeline: timeline, Usage: usage, Plans: plan };
const inventory = `bin="$HOME/.local/bin/omp"
if [ ! -x "$bin" ]; then bin=$(command -v omp) || bin=; fi
if [ -n "$bin" ]; then "$bin" --version 2>/dev/null; fi
printf '\\nwatch:'
file="$HOME/.omp/agent/extensions/herdr-watch.js"
if [ -r "$file" ]; then sed -n "s/^const WATCH_VERSION = '\\\\([^']*\\\\)';$/\\\\1/p" "$file"; else echo absent; fi`;
const t = {
  background: '#08090a', popover: '#16181c', border: '#303339', foreground: '#d5d7dc', muted: '#a9afb8',
  dim: '#9096a1', hover: '#292e36', selected: '#233545', raised: '#191c21', working: '#e2b04a',
  blocked: '#ef777c', done: '#6fd39a', idle: '#9096a1', accent: '#78d9fa',
};
const text = (label, color = t.foreground) => div().min_w(0).truncate().text_size(13).text_color(color).child(label);
const age = ms => ms < 60000 ? `${Math.floor(ms / 1000)}s` : ms < 3600000 ? `${Math.floor(ms / 60000)}m` : `${Math.floor(ms / 3600000)}h ${Math.floor(ms / 60000) % 60}m`;

export default class Watch extends View {
  init(_, cx) {
    this.tab = props()?.tab === 'Usage' ? 'Usage' : 'Progress';
    this.views = { Usage: initUsage() };
    this.cache = new Map();
    this.pending = new Set();
    this.installs = new Map();
    this.probing = new Map();
    if (checking()) return;
    this.views.Spawn = initSpawn();
    this.views.Handoff = initHandoff();
    this.views.Diffs = initDiffs();
    this.views.Review = initReview();
    this.load(cx);
    cx.timer.every(2000, cx => { if (window()?.visible) this.load(cx); });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        const tab = Object.keys(tabs).find(name => name.toLowerCase() === command);
        if (tab) this.show(tab, cx);
      }
    });
  }

  releasePanel() {
    const panel = this.panel;
    if (!panel) return;
    this.panel = null;
    panel.state.active = false;
    return Promise.all([clearPreview(panel.state), panel.state.dispose?.()]);
  }

  async close() {
    setUsageActive(this.views.Usage, false);
    await this.releasePanel();
  }

  syncPanel() {
    const tab = this.picking ? null : this.tab;
    const create = interactive[tab];
    const key = create ? identity(this.selection(Date.now()).selected, tab === 'Voice') : null;
    if (this.panel?.tab === tab && this.panel.key === key && this.panel.state.active) return;
    if (this.panel) this.releasePanel().catch(() => {});
    if (create) this.panel = { tab, key, state: Object.assign(create(), { active: true }) };
  }

  show(tab, cx) {
    this.tab = tab;
    this.picking = false;
    this.syncPanel();
    if (tab === 'Fleet') this.inspectMachines(cx);
    this.refreshUsage(cx);
    cx.notify();
  }

  inspectMachines(cx) {
    const ready = new Set(machines().filter(m => m.layout === 'ready').map(m => m.name));
    for (const name of this.installs.keys()) if (!ready.has(name)) this.installs.delete(name);
    for (const name of this.probing.keys()) if (!ready.has(name)) this.probing.set(name, false);
    if (this.tab !== 'Fleet') return;
    for (const name of ready) {
      const last = this.installs.get(name);
      if (this.probing.has(name) || (last && Date.now() - last.at < 60000)) continue;
      this.probing.set(name, true);
      cx.spawn(async cx => {
        try {
          const { code, stdout } = await exec('sh', ['-c', inventory], { on: name, timeout: 6000 });
          if (!this.probing.get(name)) return;
          if (code !== 0) throw new Error();
          const omp = /^omp\/([\w.+-]{1,64})$/m.exec(stdout)?.[1] ?? null;
          const watch = /^watch:([\w.+-]{1,64})$/m.exec(stdout)?.[1] ?? null;
          this.installs.set(name, { omp, watch, at: Date.now() });
        } catch {
          if (!this.probing.get(name)) return;
          this.installs.set(name, { omp: null, watch: null, at: Date.now(), error: 'Version check failed' });
        } finally {
          this.probing.delete(name);
          this.redraw(cx);
        }
      });
    }
  }

  redraw(cx) {
    if (this.redrawPending) return;
    this.redrawPending = true;
    cx.timer.after(40, cx => {
      this.redrawPending = false;
      this.syncPanel();
      cx.notify();
    });
  }

  refreshUsage(cx) {
    const state = this.views.Usage;
    setUsageActive(state, this.tab === 'Usage' && !this.picking);
    if (state.active) tickUsage({ state, selected: this.selection(Date.now()).selected, now: Date.now() }, cx);
  }

  load(cx) {
    if (this.tab === 'Fleet' || this.installs.size || this.probing.size) this.inspectMachines(cx);
    const live = new Set();
    const now = Date.now();
    const statuses = new Map(agents().map(a => [a.address, a.status]));
    for (const term of terminals()) {
      if (term.state !== 'live') continue;
      const file = source(term, home());
      if (!file) continue;
      const { path, on } = file;
      const key = term.address;
      live.add(key);
      if (this.pending.has(key)) continue;
      const cached = this.cache.get(key);
      const status = statuses.get(key) ?? term.status;
      if (cached?.path === path && cached.status === status && now < cached.nextRead) continue;
      this.pending.add(key);
      cx.spawn(async cx => {
        try {
          const raw = await readTextFile(path, { on });
          const snapshot = raw && decode(raw, key);
          const quiet = (status === 'idle' || status === 'done') && snapshot && !snapshot.review
            && snapshot.workers.every(w => w.status === 'idle' || w.status === 'done');
          const session = snapshot?.session ?? (cached?.path === path ? cached.session : undefined);
          this.cache.set(key, { path, snapshot, session, status, nextRead: quiet ? now + 6000 : now, reason: 'Snapshot missing' });
        } catch {
          this.cache.set(key, { path, session: cached?.path === path ? cached.session : undefined, reason: 'Cannot read OMP snapshot' });
        } finally {
          this.pending.delete(key);
          this.redraw(cx);
        }
      });
    }
    for (const key of this.cache.keys()) if (!live.has(key)) this.cache.delete(key);
    this.refreshUsage(cx);
    if (this.tab === 'Diffs' && !this.picking) {
      const { selected, sessions } = this.selection(now);
      tickDiffs({ now, selected, sessions, state: this.views.Diffs }, cx);
    }
    this.redraw(cx);
  }

  selection(now) {
    const listed = new Map(agents().map(a => [a.address, a]));
    const sessions = [];
    for (const term of terminals()) {
      if (term.state !== 'live') continue;
      const { address, parent } = term;
      const a = listed.get(address);
      const file = source(term, home());
      if (!a && !file && !term.report && !term.program?.agent) continue;
      const cached = this.cache.get(address);
      const data = file && cached?.path === file.path ? cached.snapshot : null;
      const stale = data && Math.abs(now - data.updated) > 90000;
      const snapshot = stale ? null : data || null;
      const title = [a?.space_name, term.name || a?.title || term.title || term.template].filter(Boolean).join(' / ');
      const status = snapshot?.review || snapshot?.workers.some(w => !w.parent && w.status === 'blocked')
        ? 'blocked' : a?.status || term.status || snapshot?.workers.find(w => !w.parent)?.status || 'idle';
      const reason = !file ? 'No OMP feed' : stale ? 'Stale OMP feed' : cached?.reason ?? 'Reading snapshot';
      const machine = address.includes('/') ? address.split('/')[0] : null;
      const app = a?.app || term.report?.app;
      const omp = app ? app === 'omp' : term.program?.key === 'omp' || Boolean(snapshot || (file && term.program?.agent !== false));
      if (!omp && !a && !term.report && !term.program?.agent) continue;
      sessions.push({address, title, status, parent, snapshot, reason: snapshot ? null : reason, since: a?.since ?? term.status_ms ?? null,
        machine, omp, cwd: typeof term.cwd === 'string' && term.cwd.startsWith('/') ? term.cwd : null,
        updated: data?.updated ?? null, feed: file?.path ?? null,
        session: file && cached?.path === file.path ? cached.session : undefined});
    }
    const rank = s => s.status === 'blocked' || s.snapshot?.review ? 0 : s.snapshot ? 1 : s.status === 'working' ? 2 : 3;
    sessions.sort((a, b) => rank(a) - rank(b));
    const selected = sessions.find(s => s.address === this.address) ?? sessions.find(s => s.snapshot) ?? sessions[0];
    return { selected, sessions };
  }

  render() {
    const now = Date.now();
    const { selected, sessions } = this.selection(now);
    setUsageActive(this.views.Usage, this.tab === 'Usage' && !this.picking);
    for (const name of ['Diffs', 'Review']) {
      if (this.views[name]) this.views[name].active = this.tab === name && !this.picking;
    }
    if (selected?.address !== this.address) this.address = selected?.snapshot ? selected.address : undefined;
    const button = (id, label, fn, active = false) => div().id(id).cursor_pointer().flex_none().px(9).py(5).rounded(5)
      .bg(active ? t.selected : t.popover).text_color(active ? t.accent : t.foreground).hover(el => el.bg(t.hover))
      .on_click((_, cx) => { fn(cx); cx.notify(); }).child(label);
    const select = address => { this.address = address; this.picking = false; if (this.tab !== 'Plans') this.tab = 'Inspector'; };
    const peek = address => {
      if (!terminals().some(term => term.address === address && term.state === 'live')) return;
      closeOverlay(props().overlay);
      run('terminal.peek', {terminal: address});
    };
    const openTab = (tab, address) => { this.address = address; this.tab = tab; this.picking = false; };
    const rich = !this.picking && interactive[this.tab];
    const ready = rich && this.panel?.tab === this.tab && this.panel.key === identity(selected, this.tab === 'Voice') && this.panel.state.active;
    if (rich && !ready && this.panel) this.panel.state.active = false;
    if (ready && this.tab === 'Voice' && this.panel.available !== Boolean(selected?.snapshot)) {
      this.panel.available = Boolean(selected?.snapshot);
      this.panel.state.notice = '';
      this.panel.state.reviewed = null;
      this.panel.state.request = null;
      this.panel.state.current = null;
    }
    const ui = { t, now, sessions, selected, select, peek, button, text, age, openTab,
      machines: this.tab === 'Fleet' || this.tab === 'Usage' ? machines() : [], installs: this.installs, state: ready ? this.panel.state : this.views[this.tab] ??= {} };
    if (ready) {
      ui.preview = (bytes, kind) => preview(ui.state, bytes, kind);
      ui.clearPreview = () => clearPreview(ui.state);
      ui.previewRow = () => previewRow(ui.state, this.width ?? 680);
    }
    if (this.views.Spawn && (this.tab !== 'Spawn' || this.picking)) this.views.Spawn.source = null;
    const rows = this.picking ? sessions.map(s => button(`pick-${s.address}`, `${s.address}  ${s.title.slice(0, 66)}`, () => {
      this.address = s.address; this.picking = false; this.syncPanel();
    }, s === selected)) : rich && !ready ? [text('Loading session…', t.muted)] : tabs[this.tab](ui);
    return v_flex().id('watch-root').size_full().min_h(0).p(16).gap(12).bg(t.background).text_color(t.foreground).text_size(13).font_family('JetBrains Mono')
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } })
      .child(h_flex().items_center().gap(10).flex_none()
        .child(text('OMP watch', t.accent).font_bold())
        .child(button('sessions', selected ? `${selected.address} ▾` : 'Sessions', () => { this.picking = !this.picking; this.syncPanel(); }, this.picking))
        .child(text(selected ? selected.title || 'Untitled session' : 'No active agent', t.muted).flex_1())
        .child(button('close', 'Close', () => closeOverlay(props().overlay))))
      .child(h_flex().gap(5).flex_none().flex_wrap().children(Object.keys(tabs).map(tab =>
        button(`tab-${tab}`, tab, cx => this.show(tab, cx), this.tab === tab && !this.picking))))
      .child(v_flex().id(`watch-${this.picking ? 'sessions' : this.tab}`).flex_1().min_h(0).gap(8).pr(8)
        .overflow_y_scrollbar().mode('always').children(rows.map(row => row.flex_none())));
  }
}

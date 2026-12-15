// Modified from Herdr.app's agents mod (Apache-2.0): phosphor palette, close confirmation and OMP Watch.
// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// A viewed done agent stays in Done until left.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// Keep the title, not OMP's spinner and leading glyph.
const clean = (s) => (s ?? "").replace(/[\u2800-\u28ff]/gu, "").replace(/^(?:π(?=[\s>])|[^\p{L}\p{N}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const telling = live && live !== prog && !/^[~/]|^[A-Za-z]:\\/.test(live) && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
// One live forest per snapshot. Break malformed parent cycles before aggregating.
function terminalIndex(all, listed) {
  const index = new Map();
  for (const t of all) {
    if (t.state !== "live") continue;
    index.set(t.address, { t, parent: t.parent, kids: [], count: 0, urgency: RANK[kidStatus(t, listed)] ?? 0 });
  }
  for (const node of index.values()) {
    if (node.parent && !index.has(node.parent)) index.set(node.parent, { kids: [], count: 0, urgency: 0 });
  }
  const state = new Map();
  for (const start of index.values()) {
    if (state.has(start)) continue;
    const path = [];
    let node = start;
    while (node && !state.has(node)) {
      state.set(node, 1);
      path.push(node);
      const parent = index.get(node.parent);
      if (state.get(parent) === 1) node.parent = null;
      node = index.get(node.parent);
    }
    for (const entry of path) state.set(entry, 2);
  }
  const order = [];
  for (const node of index.values()) {
    const parent = index.get(node.parent);
    if (parent) parent.kids.push(node);
    else order.push(node);
  }
  for (let i = 0; i < order.length; i++) {
    for (const child of order[i].kids) order.push(child);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i];
    const parent = index.get(node.parent);
    if (parent) {
      parent.urgency = Math.max(parent.urgency, node.urgency);
      parent.count += listed.has(node.t.address) ? 1 : node.count + 1;
    }
  }
  return index;
}
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "needs_you", 3: "done", 2: "running", 1: "idle" };
// Phosphor terminal palette, laid over the theme's names so every row and header follows it.
const HACK = {
  chrome: "#08090a", background: "#08090a", popover: "#16181c", border: "#1f2227", input: "#2e323a",
  foreground: "#d5d7dc", muted: "#9a9fa8", dim: "#5c616b", hover: "#1b1d22", selected: "#22252b", raised: "#1a1c21",
  working: "#e2b04a", blocked: "#ef6b73", done: "#6fd39a", idle: "#5c616b", accent: "#e6e8eb",
};
const MONO = "JetBrains Mono";
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function closeSession(a, paneCounts) {
  // pane.close refuses a space's last pane; only space.close ends it.
  if (paneCounts.get(a.space) === 1) run("space.close", { id: a.space, confirmed: true });
  else run("pane.close", { pane: a.pane });
}

const openUsage = () => openOverlay({ mod: "omp-watch", kind: "dialog", width: 0.8, height: 0.84, props: { tab: "Usage" } });

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu || props()?.view === "usage-toolbar") return;
    this.folded = new Set();
    this.armed = null;
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    cx.timer.every(30000, (cx) => cx.notify());
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  // Looking at a done agent makes it idle; it stays with Done until you leave
  // it rather than drop away under you. Any other change moves it at once.
  hold(list) {
    const cur = list.find((a) => a.focused);
    const same = cur && cur.address === this.held?.address;
    // Arriving, or any change but done turning idle, sets what it was.
    if (!same || cur.status !== "idle") this.held = cur ? { address: cur.address, rank: RANK[cur.status] ?? 0 } : null;
  }

  rank(a) {
    const sawDone = a.address === this.held?.address && this.held.rank === RANK.done && a.status === "idle";
    return sawDone ? RANK.done : RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Keep listed children as links; their descendants appear under their own pane rows.
  tree(index, addr) {
    const rows = [];
    const stack = [{ kids: index.get(addr)?.kids ?? [], next: 0, lead: [] }];
    while (stack.length) {
      const frame = stack.at(-1);
      if (frame.next === frame.kids.length) {
        stack.pop();
        continue;
      }
      const node = frame.kids[frame.next++];
      const last = frame.next === frame.kids.length;
      rows.push({ t: node.t, lines: [...frame.lead, last ? "└" : "├"] });
      if (node.kids.length && !this.listed.has(node.t.address)) stack.push({ kids: node.kids, next: 0, lead: [...frame.lead, last ? "" : "│"] });
    }
    return rows;
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.peek(k.address))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  // Status as a terminal tag: [⠋] running, [!!] needs you, [ok] done, [--] idle.
  status(t, a, _compact = false) {
    const tag = (text, color) => div().flex_none().font_family(MONO).text_size(11).font_semibold().text_color(color).child(text);
    if (a.status === "working") return h_flex().flex_none().font_family(MONO).text_size(11).font_semibold().text_color(t.working)
      .child("[").child(div().frames(SPIN, 90)).child("]");
    if (a.status === "blocked") return tag("[!!]", t.blocked).loop("opacity", { from: 0.35, to: 1, period: 900 });
    if (a.status === "done") return tag("[ok]", t.done);
    return tag("[--]", t.idle);
  }

  render(cx) {
    if (props()?.view === "usage-toolbar") {
      const t = theme();
      return h_flex().size_full().items_center().justify_center().pr(6)
        .bg(t.chrome).border_b(1).border_color(t.border)
        .child(h_flex().id("usage-toolbar-button").h(26).px(8).items_center().rounded(6)
          .text_size(12).text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip("Open OMP usage")
          .on_mouse_down("left", (_, cx) => cx.stop_propagation())
          .on_click(openUsage).child("Usage"));
    }
    const t = { ...theme(), ...HACK };
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    this.hold(list);
    const byPriority = sort.id === "priority";
    const index = terminalIndex(all, this.listed);
    const urgency = new Map(list.map((a) => {
      let rank = this.rank(a);
      for (const child of index.get(a.address)?.kids ?? []) rank = Math.max(rank, child.urgency);
      return [a.address, rank];
    }));
    const rankOf = (a) => urgency.get(a.address);
    const statusOf = (a) => SECTION_STATUS[rankOf(a)] ?? "idle";
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const r = row(a, i, index.get(a.address)?.count ?? 0);
      if (collapsed || this.folded.has(a.address)) return [r];
      return [r, ...this.tree(index, a.address).map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, count) => {
      const top = statusOf(a);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(count)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const allSpaces = spaces();
    const paneCounts = new Map(allSpaces.map(s => [s.id, s.tabs.reduce((count, tab) => count + tab.panes, 0)]));
    const tabLabels = new Map(allSpaces.flatMap(s => s.tabs).map(tab => [tab.id, title(tab, leads.get(tab.id))]));
    const labels = new Map(list.map(a => [a.address, tabLabels.get(a.tab) ?? (clean(a.title) || a.program?.name || "")]));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, count = 0) => {
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .px(8)
          .flex_none()
          .items_center()
          .gap(4)
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, { status: statusOf(a) }, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          this.armed = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      const close = div()
        .id(`close-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .font_family(MONO)
        .text_size(13)
        .text_color(this.armed === a.address ? t.blocked : t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(this.armed === a.address ? t.blocked : t.foreground))
        .tooltip("Close session")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (this.armed === a.address) {
            closeSession(a, paneCounts);
            this.armed = null;
            this.hovered = null;
          } else {
            this.armed = a.address;
          }
          cx.notify();
        })
        .child("✕");
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      const twoLine = full && Boolean(more) && more !== a.space_name;
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(twoLine ? 44 : 30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) {
            this.hovered = a.address;
            if (this.armed !== a.address) this.armed = null;
          } else {
            if (this.hovered === a.address) this.hovered = null;
            if (this.armed === a.address) this.armed = null;
          }
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .child(div().w(10).flex_none().font_family(MONO).text_size(12).font_bold()
          .text_color(a.focused ? t.accent : t.dim).child(a.focused ? "▸" : "$"))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().min_w(0).truncate().font_family(MONO).text_size(12.5)
            .text_color(a.status === "blocked" ? t.blocked : idle ? t.muted : t.foreground).when(a.status !== "idle", (el) => el.font_semibold()).child(name))
          .when(twoLine, el => el.child(div().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(`└─ ${more}`))))
        .when(Boolean(machine), el => el.child(div().font_family(MONO).text_size(10.5).text_color("#4de8ff99").child(`@${machine}`)))
        .when(count > 0, el => el.child(fold(a, count)))
        .when(this.hovered === a.address, el => el.child(pin).child(close))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().font_family(MONO).text_size(10.5).text_color(t.dim).child(duration(now - when))))
        // A fixed slot keeps the ✕ still when "[kill?]" replaces the shorter tag.
        .child(h_flex().w(48).flex_none().justify_end().child(this.armed === a.address
          ? div().flex_none().font_family(MONO).text_size(11).font_semibold().text_color(t.blocked).child("[kill?]")
          : this.status(t, this.folded.has(a.address) ? { status: statusOf(a) } : a, byPriority && !isPinned)));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = SECTION_STATUS[g.members.reduce((rank, a) => Math.max(rank, rankOf(a)), 0)];
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().font_family(MONO).text_size(10.5).font_bold().text_color(t[g.status] ?? t.dim).child(`:: ${g.label}`))
        .when(byPriority || !open, (el) => el.child(div().font_family(MONO).text_size(10.5).text_color(t.dim).child(`[${g.members.length}]`)))
        .child(div().flex_1().h(1).bg(t.border))
        .when(!open, (el) => el
          .when(Boolean(top), (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .font_family(MONO)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(12)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(h_flex().gap(6).items_center().font_family(MONO).text_size(10.5)
              .child(div().font_bold().text_color(t.accent).child("~/agents"))
              .child(div().text_color(t.dim).tooltip(`${list.length} procs`).child(`[${list.length}]`))
              .child(div().id("omp-watch").text_color(t.muted).cursor_pointer()
                .hover(s => s.text_color(t.accent)).tooltip("Open OMP watch")
                .on_click(() => run("mod.open", { name: "omp-watch" }))
                .child("$ watch"))
              .child(div().id("omp-usage").text_color(t.muted).cursor_pointer()
                .hover(s => s.text_color(t.accent)).tooltip("Open OMP usage")
                .on_click(openUsage)
                .child("Usage")))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "agents-plus", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}

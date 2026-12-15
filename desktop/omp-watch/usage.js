import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

const known = (value) => Number.isFinite(value) && value >= 0;
const context = (worker) => known(worker.tokens) && known(worker.window) && worker.window > 0
  ? worker.tokens / worker.window : null;
const percent = ratio => `${Number((ratio * 100).toFixed(1))}%`;
const quantity = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const peakLabel = (peak) => peak
  ? `${percent(peak.ratio)} · ${count(peak.worker.tokens)} / ${count(peak.worker.window)} tokens · ${peak.address} / ${peak.worker.id}`
  : "unknown";
const summary = () => ({ sessions: 0, workers: 0, cost: 0, costKnown: 0, contextKnown: 0, peak: null,
  absent: 0, stale: 0, truncated: 0 });
const incomplete = row => row.absent || row.stale || row.truncated || row.costKnown !== row.workers;
const spend = (row) => !row.costKnown ? "Estimate unknown"
  : `Est. ${usd(row.cost)} USD${incomplete(row) ? " · partial" : ""}`;
const coverage = (row) => [
  row.costKnown < row.workers && `${quantity(row.workers - row.costKnown, "cost")} missing`,
  row.contextKnown < row.workers && `${quantity(row.workers - row.contextKnown, "context")} missing`,
  row.absent && quantity(row.absent, "missing feed"), row.stale && quantity(row.stale, "stale feed"),
  row.truncated && quantity(row.truncated, "truncated snapshot"),
].filter(Boolean).join(" · ");
const usd = (value) => value === 0 ? "$0.00" : value < 0.0001 ? "<$0.0001" : `$${value.toFixed(value < 1 ? 4 : 2)}`;
const count = (value) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function usage(ui) {
  const { t, sessions, selected, state, text, button } = ui;
  const sort = state.sort === "context" ? "context" : "cost";
  const expanded = state.expanded ?? {};
  const hosts = new Map();
  const total = summary();
  const rows = [];
  for (const session of sessions) {
    if (!session.omp) continue;
    const workers = session.snapshot?.workers ?? [];
    const stale = session.reason === "Stale OMP feed";
    const row = { ...summary(), session, items: workers, sessions: 1, workers: workers.length,
      absent: Number(!session.snapshot && !stale),
      stale: Number(stale),
      truncated: Number(Boolean(session.snapshot?.truncated)) };
    for (const worker of workers) {
      if (known(worker.cost)) {
        row.cost += worker.cost;
        row.costKnown++;
      }
      const ratio = context(worker);
      if (ratio !== null) {
        row.contextKnown++;
        if (!row.peak || ratio > row.peak.ratio) row.peak = { ratio, worker, address: session.address };
      }
    }
    const host = session.machine ?? null;
    if (!hosts.has(host)) hosts.set(host, summary());
    for (const group of [total, hosts.get(host)]) {
      for (const key of ["sessions", "workers", "cost", "costKnown", "contextKnown", "absent", "stale", "truncated"]) group[key] += row[key];
      if (row.peak && (!group.peak || row.peak.ratio > group.peak.ratio)) group.peak = row.peak;
    }
    rows.push(row);
  }
  rows.sort((a, b) => {
    const av = sort === "cost" ? (a.costKnown ? a.cost : -1) : (a.peak?.ratio ?? -1);
    const bv = sort === "cost" ? (b.costKnown ? b.cost : -1) : (b.peak?.ratio ?? -1);
    return bv - av || a.session.address.localeCompare(b.session.address);
  });
  const contextColor = (ratio) => ratio >= 0.9 ? t.blocked : ratio >= 0.8 ? t.working : t.muted;
  const line = () => h_flex().w_full().gap(8).items_center();
  if (!rows.length) return [text("No OMP sessions available. Start OMP in a Herdr terminal.", t.muted)];
  const header = v_flex().w_full().gap(4).p(10).rounded(6).bg(t.raised)
    .child(text(`${spend(total)} · ${quantity(total.sessions, "OMP session")} · ${quantity(total.workers, "reported worker")}`, t.accent).font_bold())
    .child(text(`Highest context · ${peakLabel(total.peak)}`, total.peak ? contextColor(total.peak.ratio) : t.dim));
  const missing = coverage(total);
  if (missing) header.child(text(missing, t.working));
  header.child(text("Visible sessions only. Cost estimates are not billing records.", t.dim));
  const output = [header];
  for (const [host, group] of hosts) {
    output.push(line()
      .child(div().flex_1().min_w(0).child(text(host ?? "Local machine", t.accent)))
      .child(text(`${quantity(group.sessions, "session")} · ${quantity(group.workers, "worker")}`, t.muted))
      .child(text(spend(group)))
      .child(text(group.peak ? `${percent(group.peak.ratio)} peak` : "Peak unknown", group.peak ? contextColor(group.peak.ratio) : t.dim)));
  }
  output.push(line()
    .child(button("usage-sort-cost", "Highest cost", () => { state.sort = "cost"; }, sort === "cost"))
    .child(button("usage-sort-context", "Highest context", () => { state.sort = "context"; }, sort === "context")));
  for (const row of rows) {
    const { session, items: workers, peak } = row;
    const open = expanded[session.address] ?? session.address === selected?.address;
    const block = v_flex().w_full().gap(5).p(10).rounded(6).bg(t.raised).font_family("JetBrains Mono");
    block.child(line()
      .child(div().flex_1().min_w(0).child(text(`${session.address} · ${session.title || "Untitled session"}`)))
      .child(text(session.status, t[session.status] ?? t.muted))
      .child(button(`usage-inspect-${session.address}`, "Inspect", () => ui.select(session.address))));
    if (!session.snapshot) {
      block.child(text("Context unknown · Estimate unknown · snapshot absent", t.dim));
      block.child(text(session.reason || "Usage snapshot unavailable.", t.muted));
      output.push(block);
      continue;
    }
    block.child(text(`${spend(row)} · ${quantity(workers.length, "reported worker")}`, row.cost >= 1 ? t.working : t.muted));
    block.child(text(`Highest context · ${peakLabel(peak)}`, peak ? contextColor(peak.ratio) : t.dim));
    const gaps = coverage(row);
    if (gaps) block.child(text(gaps, t.dim));
    block.child(line()
      .child(text(`Updated ${ui.age(Math.max(0, ui.now - session.snapshot.updated))} ago`, t.dim))
      .child(button(`usage-workers-${session.address}`, open ? "Hide workers" : "Show workers", () => {
        state.expanded = { ...state.expanded, [session.address]: !open };
      }, open)));
    if (open && !workers.length) block.child(text("No worker usage reported.", t.dim));
    if (open) for (const worker of workers) {
      const ratio = context(worker);
      const tokens = known(worker.tokens) ? count(worker.tokens) : "?";
      const window = known(worker.window) && worker.window > 0 ? count(worker.window) : "?";
      const contextText = ratio === null ? "context unknown" : `${percent(ratio)}${ratio >= 0.9 ? " near exhaustion" : ratio >= 0.8 ? " context warning" : " context"}`;
      block.child(v_flex().w_full().gap(3).pl(8).border_l(1).border_color(ratio !== null && ratio >= 0.8 ? contextColor(ratio) : t.border)
        .child(line()
          .child(div().flex_1().min_w(0).child(text(`${worker.id}${worker.parent === null ? " · root" : ""} · ${worker.model ?? "model unknown"}`)))
          .child(text(worker.status, t[worker.status] ?? t.muted)))
        .child(text(`${tokens} / ${window} tokens · ${contextText}`, ratio === null ? t.dim : contextColor(ratio)))
        .child(text(known(worker.cost) ? `Own estimated ${usd(worker.cost)} USD` : "Own estimated USD unknown", t.muted)));
    }
    output.push(block);
  }
  return output;
}

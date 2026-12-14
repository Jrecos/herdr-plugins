import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

const known = (value) => Number.isFinite(value) && value >= 0;
const context = (worker) => known(worker.tokens) && known(worker.window) && worker.window > 0
  ? worker.tokens / worker.window : null;
const usd = (value) => value === 0 ? "$0.00" : value < 0.0001 ? "<$0.0001" : `$${value.toFixed(value < 1 ? 4 : 2)}`;
const count = (value) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function usage(ui) {
  const { t, sessions, selected, state, text, button } = ui;
  const sort = state.sort === "context" ? "context" : "cost";
  const expanded = state.expanded ?? {};
  const rows = sessions.map((session) => {
    const workers = session.snapshot?.workers ?? [];
    let cost = 0;
    let costKnown = 0;
    let contextKnown = 0;
    let peak = null;
    for (const worker of workers) {
      if (known(worker.cost)) {
        cost += worker.cost;
        costKnown++;
      }
      const ratio = context(worker);
      if (ratio !== null) {
        contextKnown++;
        peak = Math.max(peak ?? 0, ratio);
      }
    }
    return { session, workers, cost, costKnown, contextKnown, peak };
  });
  rows.sort((a, b) => {
    const av = sort === "cost" ? (a.costKnown ? a.cost : -1) : (a.peak ?? -1);
    const bv = sort === "cost" ? (b.costKnown ? b.cost : -1) : (b.peak ?? -1);
    return bv - av || a.session.address.localeCompare(b.session.address);
  });
  const contextColor = (ratio) => ratio >= 0.9 ? t.blocked : ratio >= 0.8 ? t.working : t.muted;
  const line = () => h_flex().w_full().gap(8).items_center();
  const output = [
    line().child(text("Estimated USD, not actual billing. Worker costs are own only.", t.muted)),
    line().child(text("Context warning >=80%, near exhaustion >=90%. Expensive >=$1 USD.", t.muted)),
    line()
      .child(button("usage-sort-cost", "Highest cost", () => { state.sort = "cost"; }, sort === "cost"))
      .child(button("usage-sort-context", "Highest context", () => { state.sort = "context"; }, sort === "context")),
  ];
  if (!rows.length) return [...output, text("No sessions available.", t.dim)];
  for (const row of rows) {
    const { session, workers, cost, costKnown, contextKnown, peak } = row;
    const open = expanded[session.address] ?? session.address === selected?.address;
    const partial = session.snapshot?.truncated || costKnown !== workers.length;
    const costLabel = !costKnown ? "Estimated USD unknown" : `Estimated ${usd(cost)} USD${partial ? " · partial subtotal" : ""}`;
    const contextLabel = peak === null ? "Context unknown" : `Peak context ${(peak * 100).toFixed(1)}%${peak >= 0.9 ? " · near exhaustion" : peak >= 0.8 ? " · warning" : ""}`;
    const block = v_flex().w_full().gap(5).p(10).rounded(6).bg(t.raised).font_family("JetBrains Mono");
    block.child(line()
      .child(div().flex_1().min_w(0).child(text(`${session.address} · ${session.title || "Untitled session"}`)))
      .child(text(session.status, t[session.status] ?? t.muted))
      .child(button(`usage-inspect-${session.address}`, "Inspect", () => ui.select(session.address))));
    if (!session.snapshot) {
      block.child(text("Context unknown · Estimated USD unknown", t.dim));
      block.child(text(session.reason || "Usage snapshot unavailable.", t.muted));
      output.push(block);
      continue;
    }
    block.child(line()
      .child(div().flex_1().min_w(0).child(text(costLabel, cost >= 1 && costKnown ? t.working : t.muted)))
      .child(text(cost >= 1 && costKnown ? "expensive" : "", t.working)));
    block.child(text(contextLabel, peak === null ? t.dim : contextColor(peak)));
    block.child(text(`${costKnown}/${workers.length} worker costs · ${contextKnown}/${workers.length} context windows known${session.snapshot.truncated ? " · snapshot truncated" : ""}`, t.dim));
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
      const contextText = ratio === null ? "context unknown" : `${(ratio * 100).toFixed(1)}%${ratio >= 0.9 ? " near exhaustion" : ratio >= 0.8 ? " warning" : ""}`;
      block.child(v_flex().w_full().gap(3).pl(8).border_l(1).border_color(ratio !== null && ratio >= 0.8 ? contextColor(ratio) : t.border)
        .child(line()
          .child(div().flex_1().min_w(0).child(text(`${worker.id}${worker.parent === null ? " · root" : ""} · ${worker.model ?? "model unknown"}`)))
          .child(text(worker.status, t[worker.status] ?? t.muted)))
        .child(text(`${tokens} / ${window} tokens · ${contextText}`, ratio === null ? t.dim : contextColor(ratio)))
        .child(text(known(worker.cost) ? `Own estimated ${usd(worker.cost)} USD${worker.cost >= 1 ? " · expensive" : ""}` : "Own estimated USD unknown", known(worker.cost) && worker.cost >= 1 ? t.working : t.muted)));
    }
    output.push(block);
  }
  return output;
}

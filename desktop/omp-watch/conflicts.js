import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';

const RECENT = 600000;
const PAGE = 10;
const MAX_SESSIONS = 128;
const MAX_RECORDS = 4096;
const MAX_PAIRS = 40000;
const MAX_FINDINGS = 100;
const mutations = new Set(['add', 'am', 'apply', 'bisect', 'branch', 'checkout', 'cherry-pick', 'clean', 'commit',
  'fetch', 'gc', 'init', 'merge', 'mv', 'notes', 'prune', 'pull', 'push', 'rebase', 'reflog', 'remote', 'repack',
  'reset', 'restore', 'revert', 'rm', 'stash', 'submodule', 'switch', 'tag', 'update-index', 'update-ref', 'worktree']);
const pathOK = path => typeof path === 'string' && path.length > 0 && path.length <= 1024
  && !/[\x00-\x1f\x7f]/.test(path) && !path.startsWith('/')
  && path.split('/').every(part => part && part !== '.' && part !== '..');
const identity = value => typeof value === 'string' && value.length > 0 && value.length <= 1024;

export function initConflicts() { return { conflictsPage: 0 }; }

function assess(sessions, now) {
  const buckets = new Map();
  let records = 0;
  let unavailable = 0;
  let legacy = 0;
  let partial = 0;
  let capped = sessions.length > MAX_SESSIONS;
  for (let i = 0; i < Math.min(sessions.length, MAX_SESSIONS); i++) {
    const session = sessions[i];
    if (session.omp === false) continue;
    const snapshot = session.snapshot;
    if (!snapshot || !Number.isSafeInteger(snapshot.updated) || Math.abs(now - snapshot.updated) > 90000) {
      unavailable++;
      continue;
    }
    const project = snapshot.project;
    const host = session.machine;
    const addressHost = session.address.includes('/') ? session.address.split('/')[0] : null;
    if (!project || !identity(project.repo) || !identity(project.tree) || typeof project.prefix !== 'string'
      || (project.prefix !== '' && !pathOK(project.prefix)) || !identity(snapshot.session)
      || host !== addressHost || !Array.isArray(snapshot.calls)) {
      legacy++;
      continue;
    }
    let incomplete = Boolean(snapshot.truncated);
    if (snapshot.calls.length > 100 || (snapshot.workers?.length ?? 0) > 128) incomplete = true;
    const workers = new Set((snapshot.workers ?? []).slice(0, 128).map(worker => worker.id));
    for (const call of snapshot.calls.slice(0, 100)) {
      if (call.state === 'error' || call.state === 'interrupted') { incomplete = true; continue; }
      if (!Number.isSafeInteger(call.start) || call.start > now || !workers.has(call.worker)) { incomplete = true; continue; }
      const end = call.state === 'running' && call.end === null ? Math.min(now, snapshot.updated) : call.end;
      if (!Number.isSafeInteger(end) || end < call.start || end > now) { incomplete = true; continue; }
      if (end < now - RECENT) continue;
      const paths = call.tool === 'edit' || call.tool === 'write' ? call.paths : null;
      if ((call.tool === 'edit' || call.tool === 'write') && (!Array.isArray(paths) || !paths.length)) incomplete = true;
      if (Array.isArray(paths) && paths.length > 16) incomplete = true;
      const checkout = call.project ?? project;
      const targets = [];
      for (const path of (Array.isArray(paths) ? paths.slice(0, 16) : [])) {
        if (pathOK(path)) targets.push(['path', path]);
        else incomplete = true;
      }
      if (mutations.has(call.git)) targets.push(['git', '']);
      for (const [kind, path] of targets) {
        if (records >= MAX_RECORDS) { capped = true; break; }
        const key = JSON.stringify([host, checkout.repo, kind, path]);
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push({ session, worker: call.worker, actor: JSON.stringify([host, snapshot.session, call.worker]),
          tree: checkout.tree, kind, path, git: call.git, start: call.start, end });
        records++;
      }
    }
    if (incomplete) partial++;
  }
  const findings = new Map();
  let pairs = 0;
  outer: for (const bucket of buckets.values()) {
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        if (++pairs > MAX_PAIRS) { capped = true; break outer; }
        const a = bucket[i], b = bucket[j];
        if (a.actor === b.actor) continue;
        const overlap = Math.max(a.start, b.start) < Math.min(a.end, b.end);
        const shared = a.tree === b.tree;
        const key = JSON.stringify([...[a.actor, b.actor].sort(), a.kind, a.path, shared]);
        const rank = overlap ? (a.kind === 'git' ? 1 : shared ? 0 : 2) : 3;
        const at = Math.max(a.end, b.end);
        const previous = findings.get(key);
        if (previous && (previous.rank < rank || previous.rank === rank && previous.at >= at)) continue;
        if (!previous && findings.size >= MAX_FINDINGS) { capped = true; continue; }
        findings.set(key, { a, b, overlap, shared, rank, at });
      }
    }
  }
  return { findings: [...findings.values()].sort((a, b) => a.rank - b.rank || b.at - a.at
    || a.a.session.address.localeCompare(b.a.session.address) || a.a.path.localeCompare(b.a.path)),
  unavailable, legacy, partial, capped };
}

export function conflicts(ui) {
  const { t, now, sessions, state, text, button, age } = ui;
  const { findings, unavailable, legacy, partial, capped } = assess(sessions, now);
  const lastPage = Math.max(0, Math.ceil(findings.length / PAGE) - 1);
  state.conflictsPage = Math.max(0, Math.min(state.conflictsPage ?? 0, lastPage));
  const start = state.conflictsPage * PAGE;
  const rows = [text(`Conflicts · ${findings.length}${capped ? '+' : ''} potential risk${findings.length === 1 && !capped ? '' : 's'}`, findings.length ? t.working : t.muted),
    div().text_size(12).text_color(t.muted).whitespace_normal().child('Reported edit/write paths and mutating Git calls active or completed in the last 10m. Execution overlap is not a confirmed file conflict. Shell edits and unreported paths are not assessed.')];
  if (unavailable) rows.push(text(`${unavailable} unavailable or stale OMP feeds · not assessed`, t.muted));
  if (legacy) rows.push(text(`${legacy} legacy or unidentified feeds · host/repository/checkout/calls required`, t.muted));
  if (partial) rows.push(text(`${partial} partial feeds · missing paths, workers or retained history`, t.working));
  if (capped) rows.push(text('Assessment capped · 128 sessions, 4096 path/Git records, 40000 comparisons, 100 risks. More activity may be omitted.', t.working));
  if (!findings.length) rows.push(text('No reported overlaps. This is not a clean-worktree check.', t.muted));
  for (let index = start; index < Math.min(start + PAGE, findings.length); index++) {
    const { a, b, overlap, shared, at } = findings[index];
    const kind = a.kind === 'git' ? 'Competing Git operations' : shared ? 'Shared checkout path' : 'Same path in separate worktrees';
    const timing = overlap ? 'Execution intervals overlap' : 'Sequential touches · no interval overlap';
    const box = v_flex().w_full().gap(6).p(10).rounded(6).bg(t.popover).border_1().border_color(t.border)
      .child(text(kind, overlap ? t.working : t.muted).font_bold())
      .child(text(`${timing} · ${age(Math.max(0, now - at))} ago`, t.muted))
      .child(text(a.kind === 'git' ? `git ${a.git} / git ${b.git} · ${shared ? 'shared checkout' : 'shared repository, separate worktrees'}` : a.path))
      .child(text(`${a.session.machine ?? 'local'} · ${shared ? 'same checkout' : 'separate worktrees, not the same physical file'}`, t.muted));
    for (const [side, record] of [['a', a], ['b', b]]) {
      box.child(h_flex().w_full().gap(6).items_center()
        .child(text(`${record.session.address} · worker ${record.worker}`, t.muted).flex_1())
        .child(button(`conflicts-diffs-${index}-${side}`, 'Diffs', () => ui.openTab('Diffs', record.session.address)))
        .child(button(`conflicts-inspect-${index}-${side}`, 'Inspector', () => ui.openTab('Inspector', record.session.address))));
    }
    rows.push(box);
  }
  if (lastPage) {
    const navigation = h_flex().gap(6).items_center();
    if (state.conflictsPage) navigation.child(button('conflicts-prev', 'Previous', () => { state.conflictsPage--; }));
    navigation.child(text(`${start + 1}-${Math.min(start + PAGE, findings.length)} of ${findings.length}${capped ? '+' : ''}`, t.muted).flex_1());
    if (state.conflictsPage < lastPage) navigation.child(button('conflicts-next', 'Next', () => { state.conflictsPage++; }));
    rows.push(navigation);
  }
  return rows;
}

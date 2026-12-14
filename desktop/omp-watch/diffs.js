import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { exec } from 'herdr';

const STATUS_LIMIT = 65536, PATCH_LIMIT = 48000, FILE_PAGE = 20, LINE_LIMIT = 160;
const identity = s => s ? JSON.stringify([s.address, s.machine ?? null, s.cwd, s.feed, s.snapshot?.session]) : null;
const absolute = p => typeof p === 'string' && p.startsWith('/') && !/[\x00-\x1f\x7f]/.test(p) && !p.split('/').includes('..');
const pathOK = p => typeof p === 'string' && p.length > 0 && p.length <= 1024 && !p.startsWith('/')
  && !/[\x00-\x1f\x7f\\]/.test(p) && p.replace(/\/$/, '').split('/').every(p => p && p !== '.' && p !== '..');
const secret = p => p.split('/').some(p => /^(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.npmrc|\.netrc|\.pypirc|credentials(?:\..*)?|secrets?(?:\..*)?|tokens?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)(?:\..*)?)$/i.test(p)
  || /(?:credential|secret|token|password|private|kubeconfig|htpasswd|service[-_]?account|^id_|^\.pgpass|^\.envrc|\.env(?:\.|$)|\.tfstate(?:\.|$)|\.(?:pem|key|p12|pfx|keystore|jks)$)/i.test(p));
const clean = (s, limit = 300) => String(s).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, limit);
const valid = s => s?.omp && absolute(s.cwd) && typeof s.snapshot?.session === 'string';
const options = s => ({ cwd: s.cwd, on: s.machine ?? null, timeout: 5000 });
const git = async (s, args, limit, missing = false) => {
  const result = await exec('env', ['GIT_CONFIG_NOSYSTEM=1', 'GIT_CONFIG_GLOBAL=/dev/null',
    'GIT_NO_LAZY_FETCH=1', 'GIT_ALLOW_PROTOCOL=', 'GIT_TERMINAL_PROMPT=0', 'git',
    '--no-pager', '--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.attributesFile=/dev/null', ...args], options(s))
    .catch(() => { throw new Error('Cannot read Git on the selected machine.'); });
  if (result.code !== 0 && !(missing && result.code === 1 && result.stdout === '')) throw new Error('Git unavailable or checkout unsupported.');
  if (typeof result.stdout !== 'string' || result.stdout.length > limit) throw new Error('Git output exceeded the safe limit. Narrow this checkout.');
  return result.stdout;
};

async function noFilters(s) {
  if (await git(s, ['config', '--name-only', '--get-regexp', '^filter\\.'], 4096, true))
    throw new Error('Checkout has content filters. Git reading is disabled.');
}

export function initDiffs() {
  return { active: true, current: null, key: null, consent: false, generation: 0, pending: false,
    last: -Infinity, files: null, prefix: null, error: '', patch: null, page: 0 };
}

function sync(ui) {
  const state = ui.state;
  state.current = ui;
  const key = identity(ui.selected);
  if (state.key !== key) {
    Object.assign(state, { key, consent: false, generation: state.generation + 1, last: -Infinity,
      files: null, prefix: null, error: '', patch: null, page: 0 });
  }
  return state;
}
const current = (state, key, generation) => state.active && state.consent && state.key === key
  && identity(state.current?.selected) === key && state.generation === generation;

function parseStatus(raw) {
  if (raw && !raw.endsWith('\0')) throw new Error('Incomplete Git status.');
  const fields = raw.split('\0'), files = [];
  for (let i = 0; i < fields.length - 1; i++) {
    const record = fields[i], status = record.slice(0, 2), path = record.slice(3);
    if (!/^[ MTADRCU?!]{2}$/.test(status) || record[2] !== ' ' || !path) throw new Error('Unsupported Git path or status.');
    const renamed = /[RC]/.test(status);
    const old = renamed ? fields[++i] : null;
    if (renamed && !old) throw new Error('Unsupported Git rename.');
    if (!pathOK(path) || (old && !pathOK(old))) { files.push({ unsupported: true }); continue; }
    files.push({ path, old, status, hidden: secret(path) || (old && secret(old)),
      conflict: status.includes('U') || ['AA', 'DD'].includes(status), renamed });
  }
  return files;
}

export function tickDiffs(ui, cx) {
  const state = sync(ui), s = ui.selected;
  if (!state.active || !state.consent || !valid(s) || state.pending || Date.now() - state.last < 1800) return;
  const key = state.key, generation = state.generation;
  state.pending = true; state.last = Date.now();
  cx.spawn(async cx => {
    try {
      const prefix = (await git(s, ['rev-parse', '--show-prefix'], 4096)).replace(/\n$/, '').replace(/\/$/, '');
      if (!current(state, key, generation)) return;
      if (prefix && !pathOK(prefix)) throw new Error('Unsupported checkout folder.');
      await noFilters(s);
      if (!current(state, key, generation)) return;
      const raw = await git(s, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=all', '--', '.'], STATUS_LIMIT);
      if (!current(state, key, generation)) return;
      const files = parseStatus(raw);
      if (JSON.stringify(files) !== JSON.stringify(state.files)) state.patch = null;
      state.files = files; state.prefix = prefix; state.error = '';
    } catch (error) {
      if (current(state, key, generation)) { state.error = error.message; state.files = null; state.patch = null; }
    } finally {
      state.pending = false;
      const queued = state.queued;
      state.queued = null;
      if (current(state, key, generation)) {
        if (queued) {
          const file = state.files?.find(f => f.path === queued.file.path && f.status === queued.file.status);
          if (file) openPatch(state.current, file, queued.staged, cx);
          else if (!state.error) state.error = 'File status changed. Select the comparison again.';
        }
        cx.notify();
      }
    }
  });
}

function openPatch(ui, file, staged, cx) {
  const state = sync(ui), s = ui.selected;
  if (!state.active || !state.consent || !valid(s) || !state.files?.includes(file)
    || file.hidden || file.conflict || file.renamed || file.status === '??') return;
  if (state.pending) {
    if (state.pending === 'patch') state.error = 'A diff is loading. Try again when it finishes.';
    else state.queued = {file, staged};
    return;
  }
  const prefix = state.prefix ? `${state.prefix}/` : '';
  if (!file.path.startsWith(prefix)) return;
  const path = file.path.slice(prefix.length);
  if (!pathOK(path)) return;
  const key = state.key, generation = state.generation;
  state.pending = 'patch'; state.patch = null;
  cx.spawn(async cx => {
    try {
      await noFilters(s);
      if (!current(state, key, generation)) return;
      const raw = await git(s, ['-c', 'diff.external=', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
        '--no-renames', '--ignore-submodules=all', '--unified=3', ...(staged ? ['--cached'] : []), '--', path], PATCH_LIMIT);
      if (!current(state, key, generation)) return;
      const binary = raw.includes('GIT binary patch') || /^Binary files .* differ$/m.test(raw);
      const lines = raw.split('\n');
      state.patch = { path: file.path, staged, binary, lines: binary ? [] : lines.slice(0, LINE_LIMIT).map(line => line.slice(0, 500)),
        truncated: lines.length > LINE_LIMIT || lines.some(line => line.length > 500) };
      state.error = '';
    } catch (error) { if (current(state, key, generation)) state.error = error.message; }
    finally { state.pending = false; if (current(state, key, generation)) cx.notify(); }
  });
}

function touches(s, file, prefix) {
  if (!s.snapshot?.project || s.snapshot.project.prefix !== prefix) return [];
  const names = new Set();
  for (const call of s.snapshot.calls ?? []) {
    if (call.project && call.project.tree !== s.snapshot.project.tree) continue;
    if (call.state === 'ok' && ['edit', 'write'].includes(call.tool) && Array.isArray(call.paths)
      && call.paths.includes(file.path) && typeof call.worker === 'string') names.add(clean(call.worker));
  }
  return [...names].slice(0, 8);
}

export function diffs(ui) {
  const state = sync(ui), s = ui.selected, key = state.key, { t, text, button } = ui;
  const rows = [text('Checkout changes', t.accent), text('Read-only Git. Contents load only when you open a diff. Nothing is sent.', t.muted)];
  if (!valid(s)) return [...rows, text('Select an OMP session with a trusted absolute working folder.', t.working)];
  rows.push(text(`${s.machine ?? 'Local'} · ${clean(s.cwd)}`, t.muted));
  if (!state.consent) return [...rows, text('Enable Git polling for this selected session and checkout.', t.muted),
    button('diffs-enable', 'Enable checkout status', cx => {
      if (!state.active || state.key !== key || identity(state.current?.selected) !== key) return;
      state.consent = true; tickDiffs(state.current, cx);
    })];
  rows.push(h_flex().gap(8).children([
    button('diffs-refresh', state.pending ? 'Reading Git…' : 'Refresh status', cx => { state.last = -Infinity; tickDiffs(state.current, cx); }),
    button('diffs-stop', 'Stop and clear', () => { state.consent = false; state.generation++; state.files = null; state.patch = null; }),
  ]));
  if (state.error) rows.push(text(state.error, t.working));
  if (!state.files) return [...rows, text(state.pending ? 'Reading checkout status…' : 'Status unavailable.', t.dim)];
  rows.push(text('Staged / unstaged status. Untracked folders are summarized. Submodules excluded.', t.dim));
  rows.push(text('Observed successful edit/write touches only. Not authorship. Bounded session history.', t.dim));
  if (s.snapshot?.project?.prefix !== state.prefix) rows.push(text('Checkout prefix does not match feed metadata. Worker touches unavailable.', t.working));
  if (!state.files.length) rows.push(text('No changes reported in this folder.', t.done));
  const pages = Math.max(1, Math.ceil(state.files.length / FILE_PAGE));
  state.page = Math.min(state.page, pages - 1);
  if (pages > 1) rows.push(h_flex().gap(8).children([
    button('diffs-prev', 'Previous files', () => { state.page = Math.max(0, state.page - 1); }),
    text(`Files page ${state.page + 1}/${pages}`, t.muted),
    button('diffs-next', 'Next files', () => { state.page = Math.min(pages - 1, state.page + 1); }),
  ]));
  for (const [i, file] of state.files.slice(state.page * FILE_PAGE, (state.page + 1) * FILE_PAGE).entries()) {
    if (file.unsupported) { rows.push(text('Unsupported filename hidden.', t.working)); continue; }
    if (file.hidden) { rows.push(text('Sensitive path hidden. No contents available.', t.working)); continue; }
    const observed = touches(s, file, state.prefix);
    const line = h_flex().gap(8).items_center().child(text(`${file.status} · ${clean(file.path)}${file.old ? ` ← ${clean(file.old)}` : ''}`).flex_1());
    if (file.conflict) line.child(text('Conflict. Inline diff unavailable.', t.blocked));
    else if (file.renamed) line.child(text('Rename/copy metadata only.', t.muted));
    else if (file.status === '??') line.child(text('Untracked. Metadata only.', t.muted));
    else {
      if (file.status[0] !== ' ') line.child(button(`diffs-staged-${i}`, 'Staged diff', cx => openPatch(state.current, file, true, cx)));
      if (file.status[1] !== ' ') line.child(button(`diffs-working-${i}`, 'Working diff', cx => openPatch(state.current, file, false, cx)));
    }
    rows.push(line);
    rows.push(text(observed.length ? `Observed touches · ${observed.join(', ')}` : 'No exact successful edit/write touch retained.', t.dim));
  }
  if (state.patch) {
    const patch = state.patch;
    rows.push(text(`${patch.staged ? 'Staged' : 'Working'} · ${clean(patch.path)}`, t.accent));
    rows.push(text('Diff snapshot. Reopen the diff to refresh its contents.', t.dim));
    if (patch.binary) rows.push(text('Binary change. Contents not displayed.', t.muted));
    else if (!patch.lines.some(Boolean)) rows.push(text('No textual changes in this comparison.', t.muted));
    else for (const line of patch.lines) rows.push(div().w_full().text_size(12)
      .text_color(line.startsWith('+') ? t.done : line.startsWith('-') ? t.blocked : line.startsWith('@@') ? t.accent : t.muted)
      .child(clean(line, 500)));
    if (patch.truncated) rows.push(text('Diff truncated. At most 160 lines and 500 characters per line.', t.working));
  }
  return rows;
}

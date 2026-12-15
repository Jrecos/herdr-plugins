export function source(term, home) {
  const path = term.labels?.['omp.watch'];
  if (typeof path !== 'string') return null;
  const address = /^(?:([A-Za-z0-9][A-Za-z0-9_.-]*)\/)?(t[0-9a-z]+)$/.exec(term.address);
  if (!address || address[0] !== term.address) return null;
  const [, host, id] = address;
  const on = host || null;
  const remoteHome = /^\/(?:home|Users)\/[A-Za-z0-9_][A-Za-z0-9_.-]*(?=\/)/.exec(path)?.[0];
  const base = on ? remoteHome : home;
  if (!base) return null;
  const prefix = `${base}/.cache/herdr-omp/${id}-`;
  const suffix = path.slice(prefix.length);
  if (!path.startsWith(prefix) || suffix.length !== 41
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/.test(suffix)) return null;
  return {path, on};
}

export function decode(raw, address) {
  const s = JSON.parse(raw);
  const string = v => typeof v === 'string';
  const time = v => Number.isSafeInteger(v) && v > 0 && v < 8640000000000000;
  const optional = v => v === null || Number.isFinite(v);
  if (s?.version !== 1 || s.terminal !== address.split('/').pop() || !string(s.session) || !time(s.updated)
    || !Array.isArray(s.workers) || s.workers.length > 128 || !Array.isArray(s.events) || s.events.length > 300
    || !s.workers.every(w => string(w.id) && time(w.started) && (w.ended === null || time(w.ended))
      && optional(w.cost) && optional(w.tokens) && optional(w.window) && (w.progress === null || Number.isInteger(w.progress?.total)))
    || !s.events.every(e => time(e.at) && string(e.worker) && string(e.label) && string(e.kind))
    || (s.review && !string(s.review.title))) throw new Error('Invalid OMP snapshot');
  const short = v => string(v) && v.length <= 120;
  const nullable = v => v === null || short(v);
  for (const worker of s.workers) {
    if (!Array.isArray(worker.todos) || worker.todos.length > 32 || !worker.todos.every(task =>
      short(task?.title) && nullable(task.phase) && ['pending', 'in_progress', 'completed'].includes(task.status))) {
      delete worker.todos;
      delete worker.todosOmitted;
    } else if (!Number.isSafeInteger(worker.todosOmitted) || worker.todosOmitted < 0) worker.todosOmitted = 0;
  }
  const { runtime, resources, calls } = s;
  if (runtime && (!short(runtime.watch) || !nullable(runtime.omp))) delete s.runtime;
  if (resources && !(Number.isSafeInteger(resources.pid) && resources.pid > 0 && time(resources.at)
    && Number.isSafeInteger(resources.rss) && resources.rss >= 0
    && (resources.cpu === null || (Number.isFinite(resources.cpu) && resources.cpu >= 0)))) delete s.resources;
  if (calls !== undefined && !(Array.isArray(calls) && calls.length <= 100 && calls.every(c =>
    short(c?.id) && short(c.worker) && short(c.tool) && nullable(c.intent) && nullable(c.file) && time(c.start)
    && (c.state === 'running' ? c.end === null : ['ok', 'error', 'interrupted'].includes(c.state) && time(c.end) && c.end >= c.start)))) delete s.calls;
  const id = value => string(value) && /^[0-9a-f]{64}$/.test(value);
  const path = value => string(value) && value.length <= 240 && value.split('/').every(part =>
    /^[a-zA-Z0-9_-][a-zA-Z0-9_ .-]*$/.test(part));
  const project = p => id(p?.repo) && id(p.tree) && (p.prefix === '' || path(p.prefix));
  if (!project(s.project)) delete s.project;
  for (const c of s.calls ?? []) {
    if (c.browser !== true || !['browser', 'eval'].includes(c.tool)) delete c.browser;
    const known = c.project === undefined ? !!s.project : project(c.project);
    if (!known) delete c.project;
    if (!known || !['edit', 'write'].includes(c.tool) || !Array.isArray(c.paths)
      || c.paths.length > 16 || !c.paths.every(path)) delete c.paths;
    if (!known || c.tool !== 'bash' || !short(c.git) || !/^[a-z-]+$/.test(c.git)) delete c.git;
  }
  if (s.review && (s.review.inline !== true || !short(s.review.id) || !s.review.id)) delete s.review.inline;
  return s;
}

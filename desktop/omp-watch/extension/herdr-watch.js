import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// OMP rebinds the same factory to each in-process task. Only the main session owns the file.
let active;
const running = new WeakMap();
const endedToolCallIds = new WeakMap();
const sequences = new WeakMap();
function callFile(tool, args) {
  if (!['read', 'edit', 'write'].includes(tool) || typeof args?.path !== 'string') return null;
  const path = args.path.replace(/(?::(?:raw|\d+(?:[-+]\d*)?))+$/, '');
  if (/[:*?[\]{};\n\r]/.test(path) || /(?:^|[/\\])\.[^/\\]+[/\\]/.test(path)) return null;
  const name = path.split(/[/\\]/).at(-1);
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(name ?? '')
    && !/(?:env|secret|credential|token|password|private|^id_|^kubeconfig|htpasswd|\.(?:key|pem|p12|pfx|jks)$)/i.test(name) ? name : null;
}
function retainCall(data, call) {
  data.calls.push(call);
  if (data.calls.length > 100) {
    const completed = data.calls.findIndex(item => item.state !== 'running');
    data.calls.splice(completed < 0 ? 0 : completed, 1);
    data.truncated = true;
  }
}
function rememberEnd(w, id) {
  if (id == null) return;
  const history = endedToolCallIds.get(w);
  history.add(id);
  if (history.size > 200) history.delete(history.values().next().value);
}

function interruptRunningCalls(w, now) {
  for (const [id, { call }] of running.get(w)) {
    if (!call) continue;
    rememberEnd(w, id);
    call.end = Math.max(call.start, now);
    call.state = 'interrupted';
  }
  running.get(w).clear();
}
function showRunning(w) {
  const calls = [...running.get(w).values()];
  const blocked = calls.find(call => call.tool === 'ask' || call.approval);
  const current = blocked || calls.at(-1);
  w.tool = current?.tool ?? null;
  w.intent = current?.intent ?? null;
  w.status = blocked ? 'blocked' : 'working';
  w.since = blocked?.since ?? null;
  w.toolStarted = current?.since ?? null;
}
const brief = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').slice(0, 120) : null;

function updateTodos(worker, details) {
  if (details?.uncommitted || !Array.isArray(details?.phases)) return;
  const buckets = { in_progress: [], pending: [], completed: [] };
  let total = 0, done = 0;
  for (const phase of details.phases) {
    if (!Array.isArray(phase?.tasks)) continue;
    for (const task of phase.tasks) {
      const status = task?.status;
      if (!Object.hasOwn(buckets, status)) continue;
      total++;
      if (status === 'completed') done++;
      if (buckets[status].length < 32) {
        buckets[status].push({ title: brief(task.content) || 'Untitled task', phase: brief(phase.name), status });
      }
    }
  }
  worker.todos = [...buckets.in_progress, ...buckets.pending, ...buckets.completed].slice(0, 32);
  worker.todosOmitted = total - worker.todos.length;
  worker.progress = total ? { total, done, current: buckets.in_progress[0]?.title ?? null } : null;
}

export function record(data, event, ctx, now) {
  const { id, kind, parentId } = ctx.agent;
  data.calls ??= [];
  let w = data.workers.find(x => x.id === id);
  if (!w) {
    if (data.workers.length >= 128) {
      data.truncated = true;
      const old = data.workers.findIndex(x => x.parent && x.ended != null);
      if (old < 0) return;
      data.workers.splice(old, 1);
    }
    w = { id, parent: kind === 'main' ? null : parentId || 'Main', started: now, ended: null,
      status: ctx.isIdle() ? 'idle' : 'working', tools: 0, progress: null, tool: null, intent: null, since: null,
      tokens: null, window: null, cost: null };
    data.workers.push(w);
    running.set(w, new Map());
    endedToolCallIds.set(w, new Set());
  }
  const emit = (kind, label) => {
    data.events.push({ at: now, worker: id, kind, label: brief(label) || kind });
    if (data.events.length > 300) { data.events.shift(); data.truncated = true; }
  };
  w.model = brief(ctx.model?.id);
  if (!event.type.startsWith('tool_')) {
    const usage = ctx.getContextUsage();
    const stats = ctx.sessionManager.getUsageStatistics?.();
    w.tokens = usage?.tokens ?? null;
    w.window = usage?.contextWindow ?? null;
    w.cost = Number.isFinite(stats?.cost) ? Math.max(0, stats.cost - (stats.subagentCost ?? 0)) : null;
  }
  switch (event.type) {
    case 'session_start': case 'session_switch': {
      if (kind === 'main') {
        const review = ctx.getPendingPlanReview?.();
        if (review) data.review = {id: review.reviewId, title: brief(review.title), since: null};
      }
      emit(w.status === 'idle' ? 'idle' : 'start', 'Session opened');
      break;
    }
    case 'agent_start':
      interruptRunningCalls(w, now);
      showRunning(w);
      w.started = now; w.ended = null;
      emit('start', 'Turn started'); break;
    case 'tool_execution_start': {
      const history = endedToolCallIds.get(w);
      if (history.has(event.toolCallId) || running.get(w).has(event.toolCallId)) break;
      const sequence = (sequences.get(data) ?? 0) + 1;
      sequences.set(data, sequence);
      const call = { id: `c${sequence.toString(36)}`, worker: id, tool: brief(event.toolName) || 'unknown',
        intent: brief(event.intent || event.args?.i), file: callFile(event.toolName, event.args),
        start: now, end: null, state: 'running' };
      retainCall(data, call);
      w.tools++;
      running.get(w).set(event.toolCallId, {tool: call.tool, intent: call.intent, since: now, call});
      showRunning(w);
      emit(event.toolName === 'ask' ? 'blocked' : 'tool', [call.tool, call.intent].filter(Boolean).join(' · '));
      break;
    }
    case 'tool_execution_end': {
      const history = endedToolCallIds.get(w);
      if (history.has(event.toolCallId)) break;
      const call = running.get(w).get(event.toolCallId)?.call;
      rememberEnd(w, event.toolCallId);
      if (call) {
        call.end = Math.max(call.start, now);
        call.state = event.isError ? 'error' : 'ok';
      } else if (event.toolCallId != null) {
        const sequence = (sequences.get(data) ?? 0) + 1;
        sequences.set(data, sequence);
        const ended = { id: `c${sequence.toString(36)}`, worker: id, tool: brief(event.toolName) || 'unknown',
          intent: null, file: null, start: now, end: now, state: event.isError ? 'error' : 'ok' };
        retainCall(data, ended);
      }
      const details = event.result?.details;
      if (event.toolName === 'todo' && !event.isError) updateTodos(w, details);
      emit(event.isError ? 'error' : 'result', event.toolName);
      running.get(w).delete(event.toolCallId);
      showRunning(w);
      break;
    }
    case 'plan_review_requested':
      data.review = { id: event.reviewId, title: brief(event.title), since: now };
      w.ended = null; w.status = 'blocked'; emit('review', event.title); break;
    case 'plan_review_resolved':
      if (data.review?.id === event.reviewId) {
        data.review = null;
        showRunning(w);
        if (!running.get(w).size && ctx.isIdle()) w.status = 'idle';
        w.ended = w.status === 'idle' ? now : null; emit('result', 'Review closed');
      }
      break;
    case 'tool_approval_requested':
      running.get(w).set(`approval:${event.approvalId}`, {tool: brief(event.toolName), approval: true, since: now});
      showRunning(w); emit('blocked', event.toolName); break;
    case 'tool_approval_resolved':
      running.get(w).delete(`approval:${event.approvalId}`);
      showRunning(w); emit('result', 'Approval closed'); break;
    case 'agent_end': {
      const last = event.messages?.findLast(m => m.role === 'assistant');
      w.status = last?.stopReason === 'error' ? 'error' : last?.stopReason === 'aborted' ? 'idle' : 'done';
      interruptRunningCalls(w, now);
      w.ended = now; w.tool = null; w.intent = null; w.since = null; w.toolStarted = null;
      emit(w.status, last?.stopReason || 'Turn finished'); break;
    }
  }
  if (data.review && kind === 'main') { w.status = 'blocked'; w.ended = null; }
}

const WATCH_VERSION = '1.2.0';

export function createSampler() {
  let previous;
  return () => {
    const wall = process.hrtime.bigint();
    const usage = process.cpuUsage();
    const elapsed = previous ? Number(wall - previous.wall) / 1000 : 0;
    const cpu = previous && elapsed > 0
      ? ((usage.user - previous.usage.user + usage.system - previous.usage.system) / elapsed) * 100
      : null;
    previous = { wall, usage };
    return { pid: process.pid, cpu, rss: process.memoryUsage.rss(), at: Date.now() };
  };
}

function publisher(terminal, path, session) {
  const sample = createSampler();
  const data = { version: 1, terminal, session, review: null, workers: [], events: [], calls: [], truncated: false,
    runtime: { watch: WATCH_VERSION, omp: null } };
  let pending;
  const flush = () => {
    clearTimeout(pending); pending = null;
    try {
      data.updated = Date.now();
      if (!data.resources || data.updated - data.resources.at >= 1000) data.resources = sample();
      writeFileSync(path + '.tmp', JSON.stringify(data), { mode: 0o600 });
      renameSync(path + '.tmp', path);
    } catch (error) { console.warn('Herdr snapshot:', error.message); }
  };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const heartbeat = setInterval(() => {
    const active = data.workers.some(w => w.status === 'working');
    if (active || Math.abs(Date.now() - data.updated) >= 30000) flush();
  }, 5000).unref();
  const stop = () => { clearInterval(heartbeat); clearTimeout(pending); };
  return { data, start() {
    flush();
    import('@oh-my-pi/pi-coding-agent').then(({ VERSION }) => {
      if (active?.data !== data || typeof VERSION !== 'string') return;
      data.runtime.omp = VERSION;
      active.update();
    }, () => {});
    // Every session of this process labels the same path, so late hc completions cannot point at a stale file.
    const localHc = join(homedir(), '.local/bin/hc');
    execFile(existsSync(localHc) ? localHc : 'hc', ['label', terminal, `omp.watch=${path}`], { timeout: 5000 },
      error => { if (error) console.warn('Herdr label:', error.message); });
  }, update() { pending ??= setTimeout(flush, 300).unref(); }, stop, close() {
    stop();
    try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') console.warn('Herdr cleanup:', error.message); }
  } };
}

export default function watch(pi) {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!/^t[0-9a-z]+$/.test(terminal ?? '')) return;
  const path = join(homedir(), '.cache', 'herdr-omp', `${terminal}-${randomUUID()}.json`);
  let owner = active;
  function observe(event, ctx) {
    if (!ctx.agent) return;
    const main = ctx.agent.kind === 'main';
    if (main && (event.type === 'session_start' || event.type === 'session_switch')) {
      active?.stop();
      active = owner = publisher(terminal, path, ctx.sessionManager.getSessionId());
      record(active.data, event, ctx, Date.now());
      active.start();
      return;
    }
    if (!active) return;
    owner ??= active;
    if (owner !== active) return;
    if (event.type === 'session_shutdown') {
      if (main) { active.close(); active = undefined; }
      return;
    }
    record(active.data, event, ctx, Date.now());
    active.update();
  }
  for (const name of ['session_start', 'session_switch', 'session_shutdown', 'agent_start', 'agent_end',
    'message_end', 'tool_execution_start', 'tool_execution_end', 'tool_approval_requested', 'tool_approval_resolved',
    'plan_review_requested', 'plan_review_resolved']) pi.on(name, observe);
}

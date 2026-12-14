import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decode } from './snapshot.js';
import watch from './extension/herdr-watch.js';

if (process.argv[2] !== '--fixture') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'watch-quality-')));
  try {
    execFileSync('git', ['init', '-q', home]);
    mkdirSync(join(home, 'src'));
    const bin = join(home, '.local/bin');
    mkdirSync(bin, {recursive: true});
    writeFileSync(join(bin, 'hc'), '#!/bin/sh\nprintf %s "${3#omp.watch=}" > "$HOME/label"\n', {mode: 0o700});
    const flags = process.versions.bun ? ['--no-install'] : [];
    execFileSync(process.execPath, [...flags, import.meta.filename, '--fixture'], {
      cwd: join(home, 'src'), env: { PATH: process.env.PATH, HOME: home, HC_TERMINAL_ID: 'ta' }, timeout: 10000,
    });
  } finally { rmSync(home, {recursive: true, force: true}); }
  console.log('PASS: real repository attribution, nested cwd, filtered paths, plan consent and lifecycle');
} else {
  const handlers = new Map();
  watch({on: (name, handler) => handlers.set(name, handler)});
  const ctx = { cwd: process.cwd(), agent: {kind: 'main', id: 'Main'}, isIdle: () => true,
    getContextUsage: () => null, sessionManager: {getSessionId: () => 'session'} };
  const send = (type, fields = {}) => handlers.get(type)({type, ...fields}, ctx);
  send('session_start');
  send('tool_execution_start', {toolCallId: 'early', toolName: 'edit', args: {paths: ['early.js', 'other.js']}});
  const label = join(process.env.HOME, 'label');
  const feed = () => readFileSync(label, 'utf8');
  const read = () => decode(readFileSync(feed(), 'utf8'), 'ta');
  async function until(predicate) {
    for (let i = 0; i < 150; i++) {
      if (existsSync(label) && predicate(read())) return;
      await delay(20);
    }
    assert.fail('Expected snapshot update');
  }
  await until(s => s.project && s.calls[0]?.paths);
  assert.deepEqual(read().calls[0].paths, ['src/early.js', 'src/other.js']);
  assert.equal(read().project.prefix, 'src');
  send('session_switch');
  const call = (toolCallId, toolName, args) => send('tool_execution_start', {toolCallId, toolName, args});
  call('a', 'edit', {input: '@@:open code.js\n@@:find\nold\n@@:rep\nnew\n@@:open ../lib/code.js\n@@:find\nold\n@@:rep\nnew'});
  call('b', 'write', {path: '../credentials/data.json', content: 'DO_NOT_EXPORT'});
  call('c', 'write', {path: '../../outside.js'});
  call('d', 'bash', {command: 'git rebase DO_NOT_EXPORT'});
  call('e', 'bash', {command: 'echo git commit DO_NOT_EXPORT'});
  const request = {reviewId: 'first', sessionId: 'session', title: 'Plan', planContent: 'DO_NOT_EXPORT'};
  send('plan_review_requested', request);
  await until(s => s.review && s.calls[3]?.git);
  const plan = feed() + '.plan';
  assert(!existsSync(plan));
  const data = read();
  assert.deepEqual(data.calls.map(c => c.paths), [['src/code.js', 'lib/code.js'], undefined, undefined, undefined, undefined]);
  assert.equal(data.calls[3].git, 'rebase');
  assert(!data.calls[4].git);
  assert(!JSON.stringify(data).includes('DO_NOT_EXPORT'));
  assert(!JSON.stringify(data).includes(process.env.HOME));
  data.calls[0].paths = ['../escape'];
  assert(!decode(JSON.stringify(data), 'ta').calls[0].paths);
  process.env.OMP_WATCH_PLAN_PREVIEW = '1';
  send('plan_review_requested', {...request, reviewId: 'second'});
  send('plan_review_resolved', {reviewId: 'first'});
  await until(s => s.review?.inline);
  assert.equal(statSync(plan).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(plan, 'utf8')), {version: 1, session: 'session', reviewId: 'second', content: request.planContent});
  assert(!readFileSync(feed(), 'utf8').includes(request.planContent));
  send('plan_review_resolved', {reviewId: 'second'});
  assert(!existsSync(plan));
  send('plan_review_requested', {...request, planContent: 'x'.repeat(65537)});
  assert(!existsSync(plan));
  send('plan_review_requested', request);
  send('session_switch');
  assert(!existsSync(plan));
  send('plan_review_requested', request);
  send('session_shutdown');
  assert(!existsSync(plan));
  assert(!existsSync(feed()));
}

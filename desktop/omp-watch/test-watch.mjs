import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { record } from './extension/herdr-watch.js';
import { source, decode } from './snapshot.js';

const data = {version: 1, terminal: 't1', session: 'test', workers: [], events: [], updated: Date.now()};
const ctx = {
  agent: {kind: 'main', id: 'Main'}, isIdle: () => false,
  getContextUsage: () => ({tokens: 91, contextWindow: 100}),
  sessionManager: {getUsageStatistics: () => ({cost: 5, subagentCost: 3})},
};
const child = {...ctx, agent: {kind: 'sub', id: 'Ember', parentId: 'Main'}, getContextUsage: () => undefined};
const send = (type, fields = {}, who = ctx) => record(data, {type, ...fields}, who, Date.now());
send('agent_start');
send('agent_start', {}, child);
const [root, red] = data.workers;
assert.equal(red.parent, root.id);
assert.equal(root.cost, 2);
assert.equal(root.tokens, 91);
assert.equal(red.tokens, null);
const todo = {toolName: 'todo', toolCallId: 'a'};
const ask = {toolName: 'ask', toolCallId: 'b', intent: 'Choose color'};
send('tool_execution_start', todo);
send('tool_execution_start', ask);
send('tool_execution_end', {...todo, result: {details: {phases: [{tasks: [
  {status: 'completed', content: 'One'}, {status: 'in_progress', content: 'Two'}, {status: 'abandoned', content: 'Three'},
]}]}}});
assert.deepEqual(root.progress, {done: 1, total: 2, current: 'Two'});
assert.equal(root.status, 'blocked');
assert.equal(root.tool, 'ask');
send('agent_end', {messages: [{role: 'assistant', stopReason: 'error'}]}, child);
assert.equal(red.status, 'error');
assert.equal(root.status, 'blocked');
const approval = {toolName: 'write', approvalId: 'x'};
send('tool_approval_requested', approval);
send('tool_approval_resolved', approval);
assert.equal(root.status, 'blocked');
assert.equal(root.tool, 'ask');
send('tool_approval_requested', approval);
send('tool_execution_end', ask);
assert.equal(root.status, 'blocked');
assert.equal(root.tool, 'write');
send('tool_approval_resolved', approval);
assert.equal(root.status, 'working');
send('agent_end', {messages: [{role: 'assistant', stopReason: 'aborted'}]});
assert.equal(root.status, 'idle');
send('plan_review_requested', {reviewId: 'r2', title: 'Draft', planContent: 'confidential body'});
send('plan_review_resolved', {reviewId: 'r1'});
assert.equal(data.review.id, 'r2');
assert.equal(root.ended, null);
assert.equal(root.status, 'blocked');
assert(!JSON.stringify(data).includes('confidential body'));
send('plan_review_resolved', {reviewId: 'r2'});
assert.equal(data.review, null);
for (let i = 0; i < 305; ++i) send('tool_execution_end', {toolName: `step${i}`});
assert.equal(data.events.length, 300);
assert.equal(data.events[0].label, 'step5');
assert(data.truncated);
const filename = 't1-11223344-1234-1234-1234-111111111111.json';
const localHome = '/Users/alex';
for (const home of ['/home/alex', '/home/sample-user', '/home/sample.user', '/home/_sample', '/Users/alex']) {
  const path = `${home}/.cache/herdr-omp/${filename}`;
  const term = {address: 'relay/t1', labels: {'omp.watch': path}};
  assert.deepEqual(source(term, localHome), {path, on: 'relay'});
  assert.equal(source({...term, address: 'relay/t2'}, localHome), null);
}
const localPath = `${localHome}/.cache/herdr-omp/${filename}`;
assert.deepEqual(source({address: 't1', labels: {'omp.watch': localPath}}, localHome), {path: localPath, on: null});
const linuxPath = `/home/alex/.cache/herdr-omp/${filename}`;
assert.deepEqual(source({address: 't1', labels: {'omp.watch': linuxPath}}, '/home/alex'), {path: linuxPath, on: null});
assert.equal(source({address: 't1', labels: {'omp.watch': `/home/alex/.cache/herdr-omp/${filename}`}}, localHome), null);
for (const path of [
  '/etc/passwd',
  `/root/.cache/herdr-omp/${filename}`,
  `/home/../.cache/herdr-omp/${filename}`,
  `/home/alex/../sample/.cache/herdr-omp/${filename}`,
  `/home/alex/nested/.cache/herdr-omp/${filename}`,
  `/home/alex/.cache/other/${filename}`,
  `/home/alex/.cache/herdr-omp/${filename}/extra`,
  `/home/alex/.cache/herdr-omp/${filename}\n`,
  `/home/alex/.cache/herdr-omp/t1-${'-'.repeat(36)}.json`,
  `/home/alex/.cache/herdr-omp/t2-11223344-1234-1234-1234-111111111111.json`,
]) assert.equal(source({address: 'relay/t1', labels: {'omp.watch': path}}, localHome), null, path);
for (const address of ['relay/t1/extra', 'relay/not-a-terminal', '../t1', '/t1', 'relay/', 'relay/t1\n']) {
  assert.equal(source({address, labels: {'omp.watch': localPath}}, localHome), null, address);
}
assert.equal(source({address: 't1', labels: {}}, localHome), null);
assert.equal(decode(JSON.stringify(data), 'relay/t1').workers[1].id, 'Ember');
assert.throws(() => decode(JSON.stringify(data), 'relay/t2'));
assert.throws(() => decode(JSON.stringify({...data, version: 2}), 'relay/t1'));

// Exercise real execFile lookup without a live Herdr installation or user cache.
const fixture = mkdtempSync(join(tmpdir(), 'watch-test-'));
try {
  const bin = join(fixture, 'bin');
  mkdirSync(bin);
  const log = join(fixture, 'label.log');
  const hc = join(bin, 'hc');
  writeFileSync(hc, '#!/bin/sh\nprintf "%s\\n" "$@" > "$WATCH_LABEL_LOG"\n');
  chmodSync(hc, 0o700);
  const extension = new URL('./extension/herdr-watch.js', import.meta.url).href;
  const code = `
    import watch from ${JSON.stringify(extension)};
    const handlers = new Map();
    watch({on(name, fn) { handlers.set(name, fn); }});
    const ctx = {
      agent: {kind: 'main', id: 'Main'}, isIdle: () => true,
      model: null, getContextUsage: () => null,
      sessionManager: {getSessionId: () => 'sample'},
    };
    handlers.get('session_start')({type: 'session_start'}, ctx);
    process.once('beforeExit', () => handlers.get('session_shutdown')({type: 'session_shutdown'}, ctx));
  `;
  for (const local of [false, true]) {
    if (local) {
      const localBin = join(fixture, '.local', 'bin');
      mkdirSync(localBin, {recursive: true});
      writeFileSync(join(localBin, 'hc'), readFileSync(hc));
      chmodSync(join(localBin, 'hc'), 0o700);
      writeFileSync(hc, '#!/bin/sh\nexit 42\n');
    }
    rmSync(log, {force: true});
    const result = spawnSync(process.execPath, ['--eval', code], {
      env: {...process.env, HOME: fixture, PATH: bin, HC_TERMINAL_ID: 't1', WATCH_LABEL_LOG: log},
      encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').slice(0, 2), ['label', 't1']);
    const label = readFileSync(log, 'utf8').trim().split('\n')[2];
    assert(label.startsWith(`omp.watch=${fixture}/.cache/herdr-omp/t1-`));
    assert(!result.stderr.includes('Herdr label:'));
  }
} finally {
  rmSync(fixture, {recursive: true, force: true});
}
console.log('PASS: worker state, usage, review identity, bounded history, portable paths, version 1 and hc PATH lookup');

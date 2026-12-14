import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, spyOn } from 'bun:test';

function element() {
  const node = { items: [] };
  const proxy = new Proxy(node, { get(target, method) {
    if (method in target) return target[method];
    return value => {
      if (method === 'child') target.items.push(value);
      if (method === 'children') target.items.push(...value);
      return proxy;
    };
  } });
  return proxy;
}
let inputCreations = 0;
mock.module('gpui-base', () => ({
  InputState: { new({ value = '' } = {}) {
    inputCreations++;
    let change;
    return { value: () => value, set_value: next => { value = next; change?.({}, cx); },
      on(event, handler) { if (event === 'change') change = handler; } };
  } },
  Input: { new: state => Object.assign(element(), { input: state }) },
  h_flex: element, v_flex: element,
}));
const calls = [], hcCalls = [];
let fixtureBinary, failLaunch = 0, invalidJson = false, locateMissing = false, pauseGit, onWorktree, onLaunch;
async function command(binary, args, cwd) {
  const child = Bun.spawn([binary, ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, stdout, stderr };
}
mock.module('herdr', () => ({
  async exec(binary, args, options) {
    calls.push({ binary, args, options });
    if (binary === 'sh') return { code: locateMissing ? 1 : 0, stdout: locateMissing ? '' : fixtureBinary, stderr: '' };
    if (pauseGit && binary === 'git') { const pause = pauseGit; pauseGit = null; await pause; }
    if (binary === 'git' && args[0] === 'worktree') onWorktree?.();
    return command(binary, args, options.cwd);
  },
  knownAgents: async ({ on }) => [{ key: 'omp', installed: true, run: [fixtureBinary] }],
  async hc(args) {
    hcCalls.push(args);
    onLaunch?.();
    // An independent process stands in for hc. It never starts OMP or a real terminal.
    return command(process.execPath, ['-e', `
      const args = JSON.parse(process.argv[1]);
      const fs = require('node:fs');
      for (const flag of ['--bg', '--json', '--no-notify', '--no-parent']) if (!args.includes(flag)) process.exit(9);
      if (!fs.statSync(args[args.indexOf('--cwd') + 1]).isDirectory()) process.exit(8);
      if (${invalidJson}) { console.log('unreadable'); process.exit(0); }
      console.log(JSON.stringify({address: 't${hcCalls.length}'}));
      if (${failLaunch === hcCalls.length}) { console.error('fixture launch failed'); process.exit(7); }
    `, JSON.stringify(args)], '/');
  },
}));
const { initSpawn, spawn } = await import('./spawn.js');
const texts = node => typeof node === 'string' ? [node] : (node?.items ?? []).flatMap(texts);
const allNodes = node => typeof node === 'string' ? [] : [node, ...(node?.items ?? []).flatMap(allNodes)];
const tasks = [];
const cx = { notify() {}, spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); } };
async function drain() { while (tasks.length) await Promise.all(tasks.splice(0)); }
const state = initSpawn();
const ui = { state, t: {}, text: value => element().child(value), peek: address => opened.push(address),
  button: (id, label, action) => Object.assign(element().child(label), { id, action }) };
const opened = [];
const render = () => spawn(ui);
const labels = () => render().flatMap(texts);
function click(id) {
  const button = render().flatMap(allNodes).find(node => node?.id === id);
  assert(button, `Missing button ${id}`);
  button.action(cx);
}
function draft() { return state.drafts.get(state.source); }
async function prepare(goal = 'Improve fixture parsing') {
  if (!draft() || state.formSource !== state.source) click('spawn-setup');
  state.goal.set_value(goal);
  click('spawn-preview'); await drain();
  assert.equal(draft().phase, 'ready', draft().error);
  return draft().plan;
}
const folder = await mkdtemp(join(tmpdir(), 'watch-spawn-test-'));
const repo = join(folder, 'repo with spaces');
const time = spyOn(Date, 'now').mockReturnValue(1800000000000);
try {
  await command('mkdir', ['-p', repo], '/');
  assert.equal((await command('git', ['init', '-q', repo], '/')).code, 0);
  await writeFile(join(repo, 'example.txt'), 'baseline\n');
  await command('git', ['add', 'example.txt'], repo);
  const commit = () => command('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty'], repo);
  assert.equal((await commit()).code, 0);
  fixtureBinary = join(folder, 'omp-fixture');
  await writeFile(fixtureBinary, '#!/bin/sh\nprintf "omp/v-fixture\\n"\n', { mode: 0o755 });
  ui.selected = { address: 't-source', machine: null, cwd: repo, omp: true, feed: 'fixture-feed', snapshot: { session: 'fixture-session' } };
  render(); render();
  assert.equal(inputCreations, 2, 'Only init may allocate input states');
  assert.equal(calls.length, 0, 'Render and selection must not execute commands');
  click('spawn-setup');
  assert.equal(inputCreations, 2);
  const hostileGoal = '--print @secrets /quit $(touch sentinel)\nDescribe only the fictional fixture';
  state.model.set_value('provider/model-name');
  click('spawn-effort-high');
  const plan = await prepare(hostileGoal);
  const head = (await command('git', ['rev-parse', 'HEAD'], repo)).stdout.trim();
  assert.equal(plan.head, head);
  assert.equal(plan.members.length, 2);
  assert(labels().includes(`Pinned HEAD ${head}`));
  assert(labels().some(label => label.includes('may incur model charges')));
  assert.equal(hcCalls.length, 0, 'Preview cannot launch terminals');
  assert.equal((await command('git', ['worktree', 'list', '--porcelain'], repo)).stdout.split('worktree ').length, 2, 'Preview cannot create worktrees');
  const submit = render().flatMap(allNodes).find(node => node?.id === 'spawn-launch');
  submit.action(cx); submit.action(cx); await drain();
  assert.equal(hcCalls.length, 2, 'Duplicate submission must not launch twice');
  assert.equal(draft().runs[0].status, 'launched');
  for (const [index, member] of plan.members.entries()) {
    assert.notEqual(member.path, repo);
    assert.equal((await command('git', ['rev-parse', 'HEAD'], member.path)).stdout.trim(), head);
    assert.equal((await command('git', ['branch', '--show-current'], member.path)).stdout.trim(), member.branch);
    const args = hcCalls[index];
    assert.equal(args[args.indexOf('--cwd') + 1], member.path);
    const omp = args.slice(args.indexOf('--') + 1);
    assert.deepEqual(omp.slice(0, 3), [fixtureBinary, '--thinking=high', '--model=provider/model-name']);
    assert.equal(omp.length, 4, 'Task must be one opaque --goal= option, never positional flags or @files');
    assert(omp[3].startsWith('--goal=You are the ' + member.role));
    assert(omp[3].endsWith(hostileGoal));
    assert(!omp.includes('--print'));
    assert.equal(member.terminal, `t${index + 1}`);
  }
  click('spawn-run-0-0'); assert.deepEqual(opened, ['t1']);
  assert.equal((await command('git', ['status', '--porcelain'], repo)).stdout, '');
  assert.equal((await command('git', ['branch', '--show-current'], repo)).stdout.trim(), (await command('git', ['symbolic-ref', '--short', 'HEAD'], repo)).stdout.trim());

  for (const stage of ['queued', 'preflight', 'creating', 'launching']) {
    for (const preset of [0, 1]) {
      click(`spawn-preset-${preset}`);
      const approved = await prepare(`Finish the approved group during ${stage}`);
      const approvedDraft = draft();
      const start = hcCalls.length;
      const runCount = approvedDraft.runs.length;
      const launchButton = render().flatMap(allNodes).find(node => node?.id === 'spawn-launch');
      let resumePreflight;
      if (stage === 'preflight') {
        pauseGit = new Promise(resolve => { resumePreflight = resolve; });
      }
      const leave = () => {
        onWorktree = onLaunch = null;
        // Watch clears source when opening Board or the session picker.
        state.source = null;
        state.goal.set_value('An unrelated edited goal');
        state.model.set_value('other/model');
        time.mockReturnValue(approved.at + 300001);
      };
      if (stage === 'creating') onWorktree = leave;
      if (stage === 'launching') onLaunch = leave;
      launchButton.action(cx);
      if (stage === 'queued') state.source = null;
      if (stage === 'preflight') {
        // The scheduled launch has entered git and is waiting for its result.
        await Promise.resolve();
        state.source = null;
        resumePreflight();
      }
      // Reusing an old callback cannot submit the approved plan twice.
      launchButton.action(cx);
      await drain();
      const run = approvedDraft.runs[runCount];
      assert.equal(run?.status, 'launched', `${stage} navigation must finish ${approved.members.length} agents: ${run?.error}`);
      assert.equal(hcCalls.length - start, approved.members.length);
      assert.equal(approvedDraft.runs.length, runCount + 1);
      for (const [index, member] of approved.members.entries()) {
        assert.equal(member.status, 'launched');
        assert.equal((await command('git', ['rev-parse', 'HEAD'], member.path)).stdout.trim(), approved.head);
        assert(hcCalls[start + index].at(-1).endsWith(approved.goal), 'Use the approved goal, not later form edits');
        assert(hcCalls[start + index].includes(`--model=${approved.model}`));
      }
      time.mockReturnValue(1800000000000);
      render();
    }
  }
  click('spawn-preset-0');

  await prepare(); await commit();
  const before = hcCalls.length;
  click('spawn-launch'); await drain();
  assert.equal(hcCalls.length, before);
  assert.match(draft().runs.at(-1).error, /HEAD changed/);

  const expired = await prepare();
  time.mockReturnValue(expired.at + 300001);
  click('spawn-launch'); await drain();
  assert.match(draft().runs.at(-1).error, /expired/);
  time.mockReturnValue(1800000000000);

  const localDraft = draft();
  const source = ui.selected;
  ui.selected = { ...source, address: 'remote-fixture/t-source', machine: 'remote-fixture', snapshot: { session: 'remote-session' } };
  render(); assert(!draft());
  assert(!labels().some(label => label.includes('Group 1')));
  click('spawn-setup'); assert.equal(state.goal.value(), '');
  click('spawn-preset-1');
  locateMissing = true;
  const remotePlan = await prepare();
  assert.equal(remotePlan.members.length, 3);
  assert.equal(remotePlan.model, '');
  failLaunch = hcCalls.length + 2;
  onLaunch = () => { onLaunch = null; state.source = null; };
  click('spawn-launch'); await drain();
  render();
  const partial = draft().runs.at(-1);
  assert.equal(partial.status, 'stopped');
  assert.match(partial.error, /fixture launch failed/);
  assert.equal(partial.members[0].terminal, `remote-fixture/t${before + 1}`);
  assert.equal(partial.members[1].terminal, `remote-fixture/t${before + 2}`, 'Preserve an ID even when hc returns an error');
  assert.equal(partial.members[2].status, 'planned');
  for (const member of partial.members.slice(0, 2)) assert((await stat(member.path)).isDirectory());
  assert(hcCalls.at(-1).includes('--on'));
  assert.equal(hcCalls.at(-1)[hcCalls.at(-1).indexOf('--on') + 1], 'remote-fixture');
  assert(!hcCalls.at(-1).some(arg => arg.startsWith('--model=')));
  assert(calls.filter(call => call.binary === 'git' && call.options.on === 'remote-fixture').length > 0);
  assert(calls.filter(call => call.binary !== 'git').every(call => call.options.cwd === '/'));

  failLaunch = 0; invalidJson = true;
  await prepare(); click('spawn-launch'); await drain();
  assert.match(draft().runs.at(-1).error, /invalid JSON/);
  assert.equal(draft().runs.at(-1).members[1].status, 'planned');
  invalidJson = false;

  await prepare();
  const replacedButton = render().flatMap(allNodes).find(node => node?.id === 'spawn-launch');
  await prepare('Replace the approved plan');
  const beforeReplaced = hcCalls.length;
  replacedButton.action(cx); await drain();
  assert.equal(hcCalls.length, beforeReplaced, 'A callback for a replaced plan must not launch');

  const staleButton = render().flatMap(allNodes).find(node => node?.id === 'spawn-launch');
  ui.selected = source; render();
  assert.equal(draft(), localDraft);
  click('spawn-setup');
  const staleCount = hcCalls.length;
  staleButton.action(cx); await drain();
  assert.equal(hcCalls.length, staleCount, 'A callback from another session must not launch');

  let resume;
  pauseGit = new Promise(resolve => { resume = resolve; });
  click('spawn-preview');
  await Promise.resolve();
  ui.selected = { ...source, snapshot: { session: 'replacement-session' } }; render();
  resume(); await drain();
  assert.match(localDraft.error, /Source session or form changed/);
  assert.equal(localDraft.plan, null);

  for (const goal of ['\x1b[31m', 'bad\rterminal', '\u009b31m', 'bad\tterminal', '']) {
    if (!draft() || state.formSource !== state.source) click('spawn-setup');
    state.goal.set_value(goal);
    click('spawn-preview'); await drain();
    assert.match(draft().error, /Enter a goal/);
  }
  state.goal.set_value('Check worktree collisions'); state.model.set_value('');
  click('spawn-preview'); await drain();
  const collision = draft().plan;
  await command('git', ['branch', collision.members[0].branch], repo);
  const beforeCollision = hcCalls.length;
  click('spawn-launch'); await drain();
  assert.equal(hcCalls.length, beforeCollision, 'A branch collision must stop without starting a terminal');
  assert.match(draft().runs.at(-1).error, /already exists/);
  assert.equal((await command('git', ['rev-parse', collision.members[0].branch], repo)).stdout.trim(), collision.head);

  await prepare('Stop if the selected session changes during creation');
  let unblockWorktree;
  const delayed = draft().plan;
  // Pause the first launch validation, then change the form while it is awaiting git.
  pauseGit = new Promise(resolve => { unblockWorktree = resolve; });
  click('spawn-launch'); await Promise.resolve();
  state.goal.set_value('Changed goal during launch');
  unblockWorktree(); await drain();
  assert.match(draft().runs.at(-1).error, /form changed/);
  assert.equal(hcCalls.length, beforeCollision);
  assert.equal(delayed.members[0].status, 'planned');

  const expiring = await prepare('Check expiry during async preflight');
  pauseGit = new Promise(resolve => { resume = resolve; });
  const beforeExpiry = hcCalls.length;
  click('spawn-launch'); await Promise.resolve();
  time.mockReturnValue(expiring.at + 300001);
  resume(); await drain();
  assert.match(draft().runs.at(-1).error, /expired/);
  assert.equal(hcCalls.length, beforeExpiry);
  assert.equal((await stat(expiring.members[0].path).then(() => true, () => false)), false);
  time.mockReturnValue(1800000000000);

  state.goal.set_value('A safe fixture goal'); state.model.set_value('fuzzy');
  click('spawn-preview'); await drain(); assert.match(draft().error, /provider\/model/);
  ui.selected = { ...source, cwd: null }; assert(labels().some(label => label.includes('trusted absolute')));
  ui.selected = { ...source, omp: false }; assert(labels().some(label => label.includes('Legacy feeds')));
  assert(calls.filter(call => call.binary === 'git').every(call => !call.args.includes('--force')));
  console.log('PASS: real isolated git worktrees, pinned HEAD, argv safety, explicit launch, session isolation, navigation at queued/preflight/worktree/terminal stages, stale plans, partial failures, terminal IDs and remote routing');
} finally {
  time.mockRestore();
  await rm(folder, { recursive: true, force: true });
}

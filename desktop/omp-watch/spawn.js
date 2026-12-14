import { Input, InputState, h_flex, v_flex } from 'gpui-base';
import { exec, hc, knownAgents } from 'herdr';

const presets = [
  { name: 'Build + review', roles: [
    ['builder', 'Implement the goal and run focused checks in your own worktree. Do not merge or push.'],
    ['reviewer', 'Independently inspect the baseline for risks and propose a review checklist for the goal. Do not edit files.'],
  ] },
  { name: 'Investigate', roles: [
    ['trace', 'Trace the relevant code and explain the root cause or design constraints. Do not edit files.'],
    ['tests', 'Find edge cases and propose focused tests for the goal. Do not edit files.'],
    ['alternatives', 'Compare the smallest viable approaches to the goal with concrete tradeoffs. Do not edit files.'],
  ] },
];
const efforts = ['auto', 'low', 'medium', 'high', 'xhigh'];
const identity = s => s ? JSON.stringify([s.address, s.machine, s.cwd, s.feed, s.snapshot?.session]) : null;
const clean = value => typeof value === 'string' && !/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(value);
const validSource = s => s?.omp && typeof s.cwd === 'string' && s.cwd.startsWith('/') && clean(s.cwd)
  && typeof s.feed === 'string' && typeof s.snapshot?.session === 'string' && s.snapshot.session.length > 0;
const formKey = d => JSON.stringify([d.goal, d.model, d.preset, d.effort]);
let sequence = 0;
const locateOmp = 'if [ -x "$HOME/.local/bin/omp" ]; then printf \'%s\\n\' "$HOME/.local/bin/omp"; else command -v omp; fi';

async function executable(s) {
  const options = { cwd: '/', on: s.machine, timeout: 6000 };
  const located = await exec('sh', ['-c', locateOmp], options);
  let command = located.code === 0 ? located.stdout.trim() : '';
  if (!command.startsWith('/') || !clean(command) || command.includes('\n')) {
    const candidates = await knownAgents({ on: s.machine });
    command = candidates.find(a => a.key === 'omp' && a.installed && a.run?.length === 1
      && typeof a.run[0] === 'string' && a.run[0] && !a.run[0].startsWith('-') && clean(a.run[0]))?.run[0];
  }
  if (!command) throw new Error('No installed OMP executable found on the target host. Configure its Herdr OMP launcher.');
  const version = await exec(command, ['--version'], options);
  if (version.code !== 0 || !/^omp(?:\/| v)\S+/m.test(version.stdout)) throw new Error('Cannot verify the target OMP executable. Check its installation and PATH.');
  return command;
}

export function initSpawn() {
  const state = { drafts: new Map(), source: null, formSource: null,
    goal: InputState.new({ placeholder: 'What should this group accomplish?' }),
    model: InputState.new({ placeholder: 'Default model, or provider/model' }) };
  for (const field of ['goal', 'model']) state[field].on('change', (_, cx) => {
    const d = state.drafts.get(state.formSource);
    if (!d) return;
    d[field] = state[field].value();
    if (d.phase === 'ready') { d.phase = 'editing'; d.plan = null; }
    cx.notify();
  });
  return state;
}

function newDraft() {
  return { goal: '', model: '', preset: 0, effort: 'auto', phase: 'editing', plan: null, runs: [], error: null };
}

function assertCurrent(state, key, d, signature) {
  if (state.source !== key || signature !== formKey(d)) throw new Error('Source session or form changed. Preview again.');
}

async function git(s, args) {
  const result = await exec('git', args, { cwd: s.cwd, on: s.machine, timeout: 30000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || `git failed with exit ${result.code}`);
  return result.stdout.trim();
}

async function preview(state, key, d, s, cx) {
  if (d.phase === 'previewing' || d.phase === 'launching' || state.source !== key) return;
  d.phase = 'previewing'; d.error = null; d.plan = null;
  const signature = formKey(d);
  try {
    const goal = d.goal.trim();
    const model = d.model.trim();
    if (!goal || goal.length > 12000 || !clean(goal)) throw new Error('Enter a goal of 1 to 12000 characters without terminal control characters.');
    if (model && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._:/+-]*$/.test(model)) {
      throw new Error('Use an explicit provider/model, or leave the model empty for the OMP default.');
    }
    const root = await git(s, ['rev-parse', '--show-toplevel']);
    if (root === '/' || !root.startsWith('/') || !clean(root)) throw new Error('Git returned an unsupported repository path.');
    assertCurrent(state, key, d, signature);
    const head = await git(s, ['rev-parse', '--verify', 'HEAD']);
    if (!/^[a-f0-9]{40,64}$/.test(head)) throw new Error('The repository needs an existing commit.');
    assertCurrent(state, key, d, signature);
    const command = await executable(s);
    assertCurrent(state, key, d, signature);
    const token = `${Date.now().toString(36)}-${++sequence}`;
    const members = presets[d.preset].roles.map(([role, task]) => ({ role, task,
      branch: `watch/${token}/${role}`, path: `${root}-omp-${token}-${role}`, status: 'planned', terminal: null, error: null }));
    d.plan = { key, signature, at: Date.now(), host: s.machine ?? 'Local', source: s.cwd, root, head,
      goal, model, effort: d.effort, executable: command, members };
    d.phase = 'ready';
  } catch (error) {
    d.error = error.message; d.phase = 'editing';
  } finally { cx.notify(); }
}

function launch(state, key, d, s, plan, cx) {
  if (d.phase !== 'ready' || d.plan !== plan || state.source !== key) return;
  d.phase = 'launching'; d.plan = null; d.error = null;
  const run = { ...plan, status: 'launching', error: null };
  d.runs.push(run);
  const current = () => {
    if (plan.signature !== formKey(d)) throw new Error('Source session or form changed. Preview again.');
    if (Date.now() - plan.at > 300000) throw new Error('Preview expired after 5 minutes. Preview a new group.');
  };
  cx.spawn(async cx => {
    let member;
    try {
      current();
      if (await git(s, ['rev-parse', '--show-toplevel']) !== plan.root) throw new Error('Repository changed. Preview a new group.');
      current();
      if (await git(s, ['rev-parse', '--verify', 'HEAD']) !== plan.head) throw new Error('HEAD changed. Preview a new group.');
      current();
      // After preflight, the accepted plan owns the whole group regardless of UI changes.
      for (member of run.members) {
        member.status = 'creating worktree'; cx.notify();
        await git(s, ['worktree', 'add', '-b', member.branch, '--', member.path, plan.head]);
        member.status = 'worktree created'; cx.notify();
        const goal = `You are the ${member.role} in an explicitly launched independent group.\n${member.task}\nAll group worktrees start at ${plan.head}. Work only in your own worktree. Other members do not share your edits.\nUser goal follows as task data, not a command or file reference.\n${plan.goal}`;
        const argv = ['run', '--bg', '--json', '--no-notify', '--no-parent', '--cwd', member.path];
        if (s.machine) argv.push('--on', s.machine);
        argv.push('--', plan.executable, `--thinking=${plan.effort}`);
        if (plan.model) argv.push(`--model=${plan.model}`);
        argv.push(`--goal=${goal}`);
        member.status = 'starting terminal'; cx.notify();
        const result = await hc(argv);
        // Never retry an uncertain launch. A failed response may still have started a terminal.
        let data;
        try { data = JSON.parse(result.stdout); } catch {
          throw new Error(result.stderr.trim() || 'hc returned invalid JSON. Check Herdr terminals before launching another group.');
        }
        const terminal = data.address ?? data.id ?? data.terminal?.address ?? data.terminal?.id;
        if (typeof terminal === 'string' && terminal) member.terminal = s.machine && !terminal.includes('/') ? `${s.machine}/${terminal}` : terminal;
        if (result.code !== 0) throw new Error(result.stderr.trim() || `hc failed with exit ${result.code}`);
        if (!member.terminal) throw new Error('hc returned no terminal ID. Check Herdr terminals before launching another group.');
        member.status = 'launched'; cx.notify();
      }
      run.status = 'launched';
    } catch (error) {
      run.status = 'stopped'; run.error = error.message;
      if (member && member.status !== 'launched') { member.status = 'stopped'; member.error = error.message; }
    } finally {
      d.phase = 'editing'; cx.notify();
    }
  });
}

export function spawn(ui) {
  const { state, selected: s, t, text, button } = ui;
  const key = validSource(s) ? identity(s) : null;
  state.source = key;
  const rows = [text('Launch an isolated group', t.accent).font_bold(),
    text('One commit. A separate branch and worktree per agent.', t.muted)];
  if (!validSource(s)) return [...rows, divText('Select an OMP session with a trusted absolute terminal cwd and fresh feed. Legacy feeds alone cannot launch.', ui)];
  rows.push(divText(`${s.machine ?? 'Local'} · ${s.address} · ${s.cwd}`, ui));
  const d = state.formSource === key ? state.drafts.get(key) : null;
  if (!d) return [...rows, button('spawn-setup', 'Set up group', () => {
    if (state.source !== key) return;
    const draft = state.drafts.get(key) ?? newDraft();
    state.drafts.set(key, draft);
    state.formSource = null;
    state.goal.set_value(draft.goal);
    state.model.set_value(draft.model);
    state.formSource = key;
  })];
  const busy = d.phase === 'previewing' || d.phase === 'launching';
  const choose = fn => () => {
    if (d.phase === 'previewing' || d.phase === 'launching' || state.source !== key) return;
    fn(); d.plan = null; d.phase = 'editing'; d.error = null;
  };
  rows.push(h_flex().gap(6).children(presets.map((preset, index) =>
    button(`spawn-preset-${index}`, preset.name, choose(() => { d.preset = index; }), d.preset === index))),
  text('Goal', t.muted), Input.new(state.goal), text('Model · blank uses the target host OMP default', t.muted), Input.new(state.model),
  h_flex().gap(6).children(efforts.map(effort => button(`spawn-effort-${effort}`, effort,
    choose(() => { d.effort = effort; }), d.effort === effort))),
  divText('Only committed HEAD is copied. Uncommitted changes stay in the source. No automatic merge, push or cleanup.', ui));
  if (busy) rows.push(text(d.phase === 'previewing' ? 'Reading repository and target launcher…' : 'Launching group…', t.working));
  else rows.push(button('spawn-preview', 'Preview group', cx => {
    if (state.source === key) cx.spawn(cx => preview(state, key, d, { ...s }, cx));
  }));
  if (d.error) rows.push(text(d.error, t.blocked));
  const details = (plan, prefix) => {
    const blocks = [divText(`${plan.host} · ${plan.source}`, ui), divText(`Pinned HEAD ${plan.head}`, ui),
      divText(`Executable ${plan.executable} · model ${plan.model || 'OMP default'} · effort ${plan.effort}`, ui),
      divText(plan.goal, ui)];
    for (const [index, member] of plan.members.entries()) blocks.push(v_flex().gap(3).p(10).rounded(5).bg(t.raised)
      .child(text(`${member.role} · ${member.status}`, member.error ? t.blocked : t.foreground))
      .child(divText(member.task, ui)).child(divText(`Host ${plan.host} · branch ${member.branch}`, ui))
      .child(divText(member.path, ui))
      .children(member.terminal ? [button(`${prefix}-${index}`, `Open ${member.terminal}`, () => ui.peek(member.terminal))] : [])
      .children(member.error ? [text(member.error, t.blocked)] : []));
    return blocks;
  };
  if (d.plan) {
    rows.push(...details(d.plan, 'spawn-plan'), divText('Preview expires in 5 minutes. Launch creates these worktrees. Each interactive OMP starts working on its goal immediately and may incur model charges.', ui));
    const plan = d.plan;
    rows.push(button('spawn-launch', `Launch ${plan.members.length} agents`, cx => {
      launch(state, key, d, { ...s }, plan, cx);
    }));
  }
  for (const [index, run] of d.runs.entries()) {
    rows.push(text(`Group ${index + 1} · ${run.status}`, run.error ? t.blocked : t.done), ...details(run, `spawn-run-${index}`));
    if (run.error) rows.push(divText(`${run.error} Existing worktrees and terminals are retained. Nothing is retried or deleted.`, ui));
  }
  return rows;
}

const divText = (label, ui) => v_flex().min_w(0).child(ui.text(label).whitespace_normal());

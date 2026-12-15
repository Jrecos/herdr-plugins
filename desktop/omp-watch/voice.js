import { div } from 'gpui-kit';
import { h_flex, Textarea, TextareaState } from 'gpui-base';
import * as herdr from 'herdr';
import { source, decode } from './snapshot.js';

const identity = s => s ? JSON.stringify([s.machine ?? null, s.address, s.cwd, s.feed, s.snapshot?.session]) : null;
const fresh = s => s?.omp && typeof s.snapshot?.session === 'string' && !!s.snapshot.session
  && Number.isFinite(s.snapshot.updated) && Math.abs(Date.now() - s.snapshot.updated) <= 90000;
const draftLimit = 1200;
const safeText = text => typeof text === 'string' && !!text.trim() && text.length <= draftLimit
  && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(text);

// Speech text goes through a private file and stdin, never argv, a shell, or the clipboard.
const speechSource = String.raw`import json, os, pathlib, shutil, stat, subprocess, sys, tempfile, time
op = sys.argv[1]
if sys.platform != 'darwin':
    raise RuntimeError('Local macOS speech only')
if op == 'create':
    print(json.dumps(tempfile.mkdtemp(prefix='omp-watch-voice-')))
    sys.exit(0)
p = pathlib.Path(sys.argv[2])
base = pathlib.Path(tempfile.gettempdir()).resolve()
if not p.is_absolute() or p.parent.resolve() != base or not p.name.startswith('omp-watch-voice-'):
    raise ValueError('Invalid speech directory')
s = p.lstat()
if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid() or stat.S_IMODE(s.st_mode) != 0o700:
    raise ValueError('Unsafe speech directory')
if op == 'clean':
    shutil.rmtree(p)
elif op == 'stop':
    fd = os.open(p / 'stop', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(fd)
elif op == 'play':
    fd = os.open(p / 'text', os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as f:
        s = os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_nlink != 1:
            raise ValueError('Unsafe speech text')
        data = f.read(4801)
    text = data.decode('utf-8')
    if not text.strip() or '[[' in text or len(data) > 4800 or len(text) > 1200 or any((ord(c) < 32 and c not in '\n\t') or 127 <= ord(c) <= 159 or 0x202a <= ord(c) <= 0x202e or 0x2066 <= ord(c) <= 0x2069 for c in text):
        raise ValueError('Invalid speech text')
    if (p / 'stop').exists():
        sys.exit(0)
    proc = subprocess.Popen(['/usr/bin/say', '-r', '180'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        proc.stdin.write(data)
        proc.stdin.close()
        end = time.monotonic() + 12
        while proc.poll() is None:
            if (p / 'stop').exists() or time.monotonic() >= end:
                proc.terminate()
                break
            time.sleep(0.05)
        try:
            code = proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            proc.kill()
            code = proc.wait(timeout=1)
        if code not in (0, -15, -9):
            raise RuntimeError('Speech failed')
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=1)
else:
    raise ValueError('Unknown operation')
`;
const speech = (op, path) => herdr.exec('/usr/bin/python3', ['-I', '-c', speechSource, op, ...(path ? [path] : [])], { on: null, cwd: '/', timeout: 16000 });

export function initVoice() {
  const state = { active: true, current: null, reviewed: null, request: null, playback: null, notice: '' };
  state.input = TextareaState.new({ placeholder: 'Dictate or type here. Review before copying or speaking.', rows: 6 });
  state.input.on('change', (_, cx) => { state.reviewed = null; state.notice = ''; cx.notify(); });
  state.dispose = () => {
    state.input.release();
    const playback = state.playback;
    if (!playback) return;
    playback.stopped = true;
    if (playback.path) return speech('stop', playback.path).catch(() => {});
  };
  return state;
}

export function voice(ui) {
  const { state, t } = ui;
  state.current = ui;
  const key = identity(ui.selected);
  const note = (text, color = t.muted) => div().w_full().whitespace_normal().text_size(12).text_color(color).child(text);
  const current = () => state.active && identity(state.current?.selected) === key;
  const live = () => {
    const selected = state.current?.selected;
    if (!current() || !fresh(selected)) return null;
    const terminal = herdr.terminals().find(term => term.address === selected.address && term.state === 'live');
    const file = terminal && source(terminal, herdr.home());
    const app = terminal?.report?.app;
    return file && file.path === selected.feed && file.on === (selected.machine ?? null) && terminal.cwd === selected.cwd
      && (app ? app === 'omp' : terminal.program?.key === 'omp') ? selected : null;
  };
  const verify = async () => {
    const selected = live();
    if (!selected) return false;
    const snapshot = decode(await herdr.readTextFile(selected.feed, { on: selected.machine ?? null }), selected.address);
    return !!live() && identity({ ...selected, snapshot }) === key && fresh({ ...selected, snapshot });
  };
  const rows = [ui.text('Voice draft', t.accent),
    note('Focus the draft and use your macOS Dictation shortcut. Enable it under System Settings > Keyboard. Stop dictation before review.'),
    ui.button('voice-focus', 'Focus dictation draft', () => { if (current()) state.input.focus(); }),
    Textarea.new(state.input).w_full().h(150),
    note('Up to 1,200 characters. Remove private output before copying or speaking. Leaving this tab clears the draft.'),
    h_flex().gap(6).children([
      ui.button('voice-review', 'Review current text', () => {
        if (!current()) return;
        const text = state.input.value();
        state.reviewed = safeText(text) ? { text, key } : null;
        state.notice = state.reviewed ? 'Reviewed exact text below. Editing invalidates this review.' : 'Enter 1–1,200 characters without hidden control characters.';
      }),
      ui.button('voice-clear', 'Clear draft', () => { if (current()) { state.input.set_value(''); state.reviewed = null; state.notice = ''; } }),
    ])];
  const validReview = () => current() && state.reviewed?.key === key && state.reviewed.text === state.input.value() && safeText(state.reviewed.text);
  if (state.reviewed?.key === key) rows.push(note(state.reviewed.text, t.accent));
  rows.push(note(fresh(ui.selected)
    ? `Manual paste target · ${ui.selected.address} · ${ui.selected.machine ?? 'local Mac'} · ${ui.selected.cwd || 'Unknown folder'}`
    : 'Selected OMP is offline, stale, or legacy. Copy/open and terminal output loading are unavailable. Local drafting and reviewed speech remain available.', t.working));
  rows.push(ui.button('voice-copy', 'Copy reviewed text & peek selected OMP', cx => {
    if (!current()) return;
    if (!validReview() || state.request) { state.notice = 'Review the text and select a fresh OMP session first.'; return; }
    const request = {}; state.request = request;
    const text = state.reviewed.text;
    cx.spawn(async cx => {
      try {
        if (!await verify() || !current() || state.request !== request || !validReview() || state.reviewed.text !== text) {
          if (current()) state.notice = 'Target or draft changed, or OMP is unavailable. Nothing copied or opened.';
          return;
        }
        cx.write_to_clipboard(text);
        ui.peek(state.current.selected.address);
        state.notice = 'Copied. Paste manually into the shown OMP, review there, then decide whether to send. Nothing was sent.';
      } catch { if (current()) state.notice = 'Copy/open failed or target is unavailable. The clipboard may contain the reviewed text. Nothing was sent.'; }
      finally { if (state.request === request) state.request = null; cx.notify(); }
    });
  }));
  rows.push(ui.button('voice-load', 'Replace draft with latest visible terminal output', cx => {
    if (!current() || state.request || state.playback) return;
    const request = {}; state.request = request;
    const before = state.input.value();
    cx.spawn(async cx => {
      try {
        const verified = await verify();
        if (!current() || state.request !== request || state.input.value() !== before) return;
        if (!verified) { state.notice = 'The selected OMP session is unavailable. Draft unchanged.'; return; }
        if (typeof herdr.terminalRows !== 'function') { state.notice = 'This Herdr version cannot read terminal rows. Copy the response manually into the draft.'; return; }
        const info = herdr.terminalRows(state.current.selected.address, 0, 0);
        if (!info || !Number.isSafeInteger(info.total) || info.total < 0) { state.notice = 'No attached terminal view. Peek the selected OMP first, or copy its response manually.'; return; }
        const view = herdr.terminalRows(state.current.selected.address, Math.max(0, info.total - 24), Math.min(24, info.total));
        if (!live() || !view || !Array.isArray(view.rows)) { state.notice = 'Terminal view became unavailable. Draft unchanged.'; return; }
        let text = '';
        rows: for (const row of view.rows.slice(0, 24)) {
          let spaces = 0;
          for (const cell of row.cells ?? []) {
            if (typeof cell.text !== 'string') continue;
            if (!cell.text || cell.text === ' ') { spaces++; continue; }
            if (spaces) text += ' '.repeat(Math.min(spaces, draftLimit - text.length));
            spaces = 0;
            if (text.length + cell.text.length > draftLimit) break rows;
            text += cell.text;
            if (text.length === draftLimit) break rows;
          }
          if (row.wrapped) text += ' '.repeat(Math.min(spaces, draftLimit - text.length));
          else text += '\n';
          if (text.length === draftLimit) break;
        }
        if (!safeText(text)) { state.notice = 'Output is empty or contains hidden controls. Copy only the response you want manually.'; return; }
        state.input.set_value(text); state.reviewed = null;
        state.notice = 'Loaded at most 24 latest terminal rows and 1,200 characters. This can include prompts and tools, not just the response. Edit and review before speaking. Nothing spoken.';
      } catch { if (current()) state.notice = 'OMP output is unavailable. Draft unchanged.'; }
      finally { if (state.request === request) state.request = null; cx.notify(); }
    });
  }));
  rows.push(ui.button('voice-speak', state.playback ? 'Local playback in progress' : 'Speak reviewed text locally · up to 12 seconds', cx => {
    if (!current()) return;
    if (!validReview() || state.playback || state.request) { state.notice = 'Review the text before speaking.'; return; }
    if (state.reviewed.text.includes('[[')) { state.notice = 'Remove embedded speech directives beginning with [[ before speaking.'; return; }
    const playback = { path: null, stopped: false }; state.playback = playback;
    const text = state.reviewed.text;
    const unchanged = () => current() && state.playback === playback && !playback.stopped && validReview() && state.reviewed.text === text;
    cx.spawn(async cx => {
      try {
        const made = await speech('create');
        if (made.code !== 0) throw new Error('Speech unavailable');
        const path = JSON.parse(made.stdout);
        if (typeof path !== 'string' || !path.startsWith('/') || !/\/omp-watch-voice-[A-Za-z0-9_-]+$/.test(path) || /[\u0000-\u001f]/.test(path)) throw new Error('Invalid speech directory');
        playback.path = path;
        if (!unchanged()) return;
        await herdr.writeTextFile(`${path}/text`, text, null);
        if (!unchanged()) return;
        const result = await speech('play', path);
        if (!unchanged()) return;
        state.notice = result.code === 0 ? 'Local playback ended. Playback is capped at 12 seconds.' : 'Local speech failed. Check that macOS has a downloaded system voice.';
      } catch { if (current()) state.notice = 'Local macOS speech is unavailable. Requires /usr/bin/python3, /usr/bin/say, and a downloaded system voice.'; }
      finally {
        if (playback.path) {
          try {
            const cleaned = await speech('clean', playback.path);
            if (cleaned.code !== 0 && current()) state.notice = 'Private temporary speech text could not be removed. Check local temporary storage.';
          } catch { if (current()) state.notice = 'Private temporary speech text could not be removed. Check local temporary storage.'; }
        }
        if (state.playback === playback) state.playback = null;
        cx.notify();
      }
    });
  }));
  if (state.playback) rows.push(ui.button('voice-stop', 'Stop local playback', cx => {
    if (!current() || !state.playback) return;
    const playback = state.playback; playback.stopped = true;
    if (!playback.path) { state.notice = 'Playback cancelled before start.'; return; }
    cx.spawn(async cx => {
      try {
        const result = await speech('stop', playback.path);
        if (current() && state.playback === playback) state.notice = result.code === 0 ? 'Stop requested for this playback only.' : 'Playback has ended or stop failed. The 12-second cap still applies.';
      } catch { if (current() && state.playback === playback) state.notice = 'Stop failed. Playback is still capped at 12 seconds.'; }
      cx.notify();
    });
  }));
  if (state.notice) rows.push(note(state.notice, t.working));
  rows.push(note('Speech runs on this Mac. Leaving requests a stop. Nothing is sent to OMP.'));
  return rows;
}

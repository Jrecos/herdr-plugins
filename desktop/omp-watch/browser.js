import { h_flex, Input, InputState } from 'gpui-base';
import { exec } from 'herdr';

const identity = s => s ? JSON.stringify([s.machine ?? null, s.address, s.cwd, s.feed, s.snapshot?.session]) : null;
const clean = v => String(v ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 80);
// Parse the literal authority before any browser URL normalization can change it.
export function localURL(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\\x00-\x1f\x7f-\x9f]/.test(value)
    || /%(?:0[0-9a-f]|1[0-9a-f]|20|5c|7f)/i.test(value)) return null;
  const match = /^(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})([/?#].*)?$/.exec(value);
  return match && Number(match[3]) <= 65535 ? value : null;
}

const CAPTURE = String.raw`
import base64, os, re, signal, subprocess, sys, tempfile

def fail(message):
    print(message, file=sys.stderr)
    sys.exit(1)

url = sys.argv[1]
m = re.fullmatch(r'(https?)://(localhost|127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})([/?#].*)?', url)
if not m or int(m[3]) > 65535 or len(url) > 2048 or re.search(r'[\s\\\x00-\x1f\x7f-\x9f]|%(?:0[0-9a-f]|1[0-9a-f]|20|5c|7f)', url, re.I):
    fail('Enter a canonical loopback HTTP(S) URL with an explicit port.')
if sys.platform == 'darwin':
    candidates = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', os.path.expanduser('~/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
elif sys.platform.startswith('linux'):
    candidates = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']
else:
    fail('Capture supports macOS Chrome and Linux Chromium only.')
browser = next((p for p in candidates if os.path.isfile(p) and os.access(p, os.X_OK)), None)
if not browser:
    fail('Install Google Chrome in Applications on Mac, or Chromium at /usr/bin/chromium on Linux.')
process = None
signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
with tempfile.TemporaryDirectory(prefix='omp-watch-browser-') as folder:
    image = os.path.join(folder, 'capture.png')
    argv = [browser, '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
        '--disable-default-apps', '--metrics-recording-only', '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1]',
        '--user-data-dir=' + os.path.join(folder, 'profile'), '--window-size=1100,760',
        '--hide-scrollbars', '--timeout=10000', '--screenshot=' + image, url]
    try:
        process = subprocess.Popen(argv, cwd=folder, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            code = process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            fail('Capture timed out. Check that the development server is running on the selected host.')
        if code != 0 or not os.path.isfile(image):
            fail('Chrome/Chromium could not capture. Check the local server and browser sandbox support. Sandbox is never disabled.')
        if os.path.getsize(image) > 2 * 1024 * 1024:
            fail('Screenshot exceeds 2 MiB. Simplify the development page.')
        with open(image, 'rb') as f:
            data = f.read(2 * 1024 * 1024 + 1)
        if not data.startswith(b'\x89PNG\r\n\x1a\n') or len(data) > 2 * 1024 * 1024:
            fail('Browser returned an unsupported screenshot.')
        print(base64.b64encode(data).decode('ascii'))
    finally:
        if process is not None:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
`;

export function initBrowser() {
  const state = { active: true, current: null, key: null, url: InputState.new({ placeholder: 'http://localhost:3000/' }),
    confirmed: null, request: 0, pending: false, error: '', captured: null, page: 0 };
  state.url.on('change', (_, cx) => {
    state.request++; state.confirmed = null; state.captured = null; state.error = '';
    if (state.active) state.current?.clearPreview();
    cx?.notify();
  });
  state.dispose = () => { state.request++; state.url.release(); };
  return state;
}
function sync(ui) {
  const state = ui.state, key = identity(ui.selected);
  state.current = ui;
  if (key !== state.key) {
    state.key = key; state.request++; state.pending = false; state.confirmed = null;
    state.error = ''; state.captured = null; state.page = 0;
    if (state.url.value()) state.url.set_value('');
    ui.clearPreview();
  }
  return state;
}
const current = (state, key, request, url) => state.active && state.key === key && state.request === request
  && identity(state.current?.selected) === key && state.confirmed === url && state.url.value() === url;
const valid = s => s?.omp && typeof s.cwd === 'string' && s.cwd.startsWith('/')
  && !/[\x00-\x1f\x7f]/.test(s.cwd) && typeof s.snapshot?.session === 'string';

function capture(ui, cx) {
  const state = sync(ui), s = ui.selected, url = state.confirmed;
  if (!state.active || !valid(s) || state.pending || !url || state.url.value() !== url || !localURL(url)) return;
  const key = state.key, request = ++state.request;
  state.pending = true; state.error = ''; state.captured = null; ui.clearPreview();
  cx.spawn(async cx => {
    try {
      const result = await exec('/usr/bin/python3', ['-I', '-c', CAPTURE, url], { on: s.machine ?? null, cwd: s.cwd, timeout: 22000 });
      if (!current(state, key, request, url)) return;
      if (result.code !== 0) throw new Error(result.stderr?.trim() || 'Capture failed. Install Python 3 and Chrome/Chromium on the selected host.');
      const data = result.stdout.trim();
      if (data.length > 2796204 || !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('Capture returned an invalid or oversized PNG.');
      const shown = await ui.preview(data, 'png');
      if (!current(state, key, request, url)) { if (state.active && state.request === request) ui.clearPreview(); return; }
      if (!shown) throw new Error('Screenshot could not be displayed.');
      state.captured = new Date().toISOString();
    } catch (error) {
      if (current(state, key, request, url)) state.error = error.message === 'Screenshot could not be displayed.' || error.message.startsWith('Capture returned')
        ? error.message : 'Capture failed. Check Python 3 at /usr/bin/python3, Chrome/Chromium, the selected host server and sandbox support. No sandbox bypass is used.';
    } finally {
      if (state.key === key) state.pending = false;
      if (state.active && state.key === key && identity(state.current?.selected) === key) cx.notify();
    }
  });
}

export function browser(ui) {
  const state = sync(ui), { selected: s, text, button, t } = ui, key = state.key;
  const live = () => state.active && state.key === key && identity(state.current?.selected) === key;
  const rows = [text('Browser', t.accent)];
  if (valid(s)) {
    rows.push(text(`Capture on ${clean(s.machine ?? 'this desktop')} · localhost, 127.0.0.1 or [::1] with a port`, t.muted));
    rows.push(Input.new(state.url).w_full().h(32).px(8).bg(t.raised).text_color(t.foreground));
    rows.push(text('Trusted pages only. Scripts can access the network. Keep secrets out of URLs.', t.working));
    if (!state.confirmed) rows.push(button('browser-confirm', state.pending ? 'Finishing previous capture…' : 'Confirm trusted URL on this host', () => {
      if (!live() || state.pending) return;
      const url = localURL(state.url.value());
      state.request++; state.confirmed = url; state.captured = null; ui.clearPreview();
      state.error = url ? '' : 'Use http(s)://localhost:PORT, 127.0.0.1:PORT or [::1]:PORT. No credentials, aliases or whitespace.';
    }));
    if (state.confirmed && state.confirmed === state.url.value()) {
      rows.push(h_flex().gap(8).children([
        button('browser-capture', state.pending ? 'Capturing…' : state.captured ? 'Refresh screenshot' : 'Capture screenshot', cx => { if (live()) capture(state.current, cx); }),
        button('browser-clear', 'Clear screenshot and trust', () => {
          if (!live()) return;
          state.request++; state.confirmed = null; state.captured = null; state.error = ''; ui.clearPreview();
        }),
      ]));
      if (s.machine == null) rows.push(button('browser-open', 'Open confirmed URL in desktop browser', cx => {
        if (!live() || state.current.selected.machine != null || state.url.value() !== state.confirmed || !localURL(state.confirmed)) return;
        cx.open_url(state.confirmed);
      }));
      else rows.push(text('System browser handoff unavailable for a remote host. Desktop loopback would target the wrong machine.', t.muted));
    }
    if (state.error) rows.push(text(state.error, t.blocked));
    if (state.captured && state.confirmed === state.url.value()) {
      rows.push(text(`Screenshot · ${state.captured} · fresh profile · may show a browser error`, t.muted));
      const preview = ui.previewRow(); if (preview) rows.push(preview);
    }
  } else rows.push(text('Select an OMP session with an absolute working folder to capture a page.', t.muted));
  rows.push(text('OMP browser activity', t.accent), text('Selected session only. Timing, worker and outcome only. No URLs, code or arguments.', t.dim));
  const calls = (s?.snapshot?.calls ?? []).filter(c => c.browser === true || /(?:^|[_.])browser(?:$|[_.])/.test(c.tool ?? ''));
  const pages = Math.max(1, Math.ceil(calls.length / 20)); state.page = Math.min(state.page, pages - 1);
  if (pages > 1) rows.push(h_flex().gap(8).children([
    button('browser-older', 'Older activity', () => { if (live()) state.page = Math.min(pages - 1, state.page + 1); }),
    text(`Page ${state.page + 1}/${pages}`, t.muted),
    button('browser-newer', 'Newer activity', () => { if (live()) state.page = Math.max(0, state.page - 1); }),
  ]));
  const end = calls.length - state.page * 20;
  for (const c of calls.slice(Math.max(0, end - 20), end)) {
    const at = Number.isFinite(c.start) ? new Date(c.start).toISOString() : 'Time unavailable';
    const elapsed = Number.isFinite(c.end) && Number.isFinite(c.start) ? `${Math.max(0, c.end - c.start)} ms` : 'in progress';
    const outcome = ['running', 'ok', 'error', 'interrupted'].includes(c.state) ? c.state : 'unknown';
    const worker = /^[a-zA-Z0-9_. -]{1,80}$/.test(c.worker ?? '') ? c.worker : 'Worker unavailable';
    rows.push(text(`${at} · ${worker} · ${elapsed} · ${outcome}`, outcome === 'error' ? t.blocked : t.muted));
  }
  if (!calls.length) rows.push(text('No browser calls retained. Older feeds may not identify browser eval activity.', t.muted));
  return rows;
}

import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

function element() {
  const target = { nodes: [] };
  const proxy = new Proxy(target, { get(t, name) {
    if (name in t) return t[name];
    return value => { if (name === 'child') t.nodes.push(value); if (name === 'children') t.nodes.push(...value); return proxy; };
  } });
  return proxy;
}
mock.module('gpui-base', () => ({ h_flex: element, Input: { new: element }, InputState: { new: () => {
  let value = '', released = false;
  const events = {};
  return { value() { assert(!released); return value; }, set_value(v) { value = v; events.change?.(); },
    on(name, fn) { events[name] = fn; }, release() { released = true; return true; }, get released() { return released; } };
} } }));
const commands = [];
let execute = () => ({ code: 0, stdout: 'iVBORw0KGgo=', stderr: '' });
mock.module('herdr', () => ({ exec: (command, args, options) => { commands.push({ command, args, options }); return execute(command, args, options); } }));
const { browser, initBrowser, localURL } = await import('./browser.js');
const texts = node => typeof node === 'string' ? [node] : (node?.nodes ?? []).flatMap(texts);
const labels = rows => rows.flatMap(texts).join('\n');
function find(rows, id) {
  for (const row of rows) { if (row?.id === id) return row; const hit = find(row?.nodes ?? [], id); if (hit) return hit; }
}
const tasks = [];
const opened = [];
const cx = { notify() {}, open_url(url) { opened.push(url); }, spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); } };
async function settle() { while (tasks.length) await Promise.all(tasks.splice(0)); }
function ui(machine = null) {
  const view = { state: initBrowser(), t: {}, selected: { machine, address: 't1', cwd: '/tmp', feed: '/fixture-feed', omp: true,
    snapshot: { session: 'fixture-session', calls: [] } }, text: text => element().child(text),
    button: (id, text, action) => Object.assign(element().child(text), { id, action }),
    previews: [], clears: 0, displayed: null,
    async preview(data, kind) { view.previews.push({ data, kind }); view.displayed = data; return true; },
    clearPreview() { view.clears++; view.displayed = null; }, previewRow() { return view.displayed ? element().child('REAL_PREVIEW_ROW') : null; } };
  browser(view);
  return view;
}
function click(view, id) { const control = find(browser(view), id); assert(control, `Missing ${id}`); control.action(cx); }
function confirm(view, url = 'http://localhost:3000/') { view.state.url.set_value(url); click(view, 'browser-confirm'); }
async function capture(view) { click(view, 'browser-capture'); await settle(); return labels(browser(view)); }

for (const value of ['http://localhost:3000/', 'https://127.0.0.1:65535/?a=b', 'http://[::1]:8000/#fixture', 'http://localhost:80']) assert.equal(localURL(value), value);
for (const value of ['', 'http://localhost/', 'http://localhost:0', 'http://localhost:65536', 'http://localhost:03000',
  'HTTP://localhost:3000', 'http://LOCALHOST:3000', 'http://localhost.:3000', 'http://127.1:3000', 'http://2130706433:3000',
  'http://0177.0.0.1:3000', 'http://0x7f000001:3000', 'http://[0:0:0:0:0:0:0:1]:3000', 'http://localhost.evil:3000',
  'http://localhost:3000@evil.test', 'http://user@localhost:3000', 'http://localhost:3000\\@evil.test', 'http://localhost%2e:3000',
  'http://localhost:3000/\n', 'http://localhost:3000/%0a', 'http://localhost:3000/%5Cevil', ' http://localhost:3000/',
  'file:///tmp/page', 'javascript:alert(1)', 'http://localhost:3000/' + 'x'.repeat(2048)]) assert.equal(localURL(value), null, value);
const view = ui();
assert.equal(commands.length, 0, 'Rendering never requests a page');
assert(!find(browser(view), 'browser-capture'));
confirm(view, 'http://example.invalid:3000');
assert(!find(browser(view), 'browser-capture'));
assert(labels(browser(view)).includes('No credentials'));
confirm(view);
assert.equal(commands.length, 0, 'Confirming is not navigation');
let shown = await capture(view);
assert(shown.includes('REAL_PREVIEW_ROW'));
assert(shown.includes('Refresh screenshot'));
assert.equal(view.previews[0].kind, 'png');
assert.equal(commands[0].options.on, null);
assert.equal(commands[0].options.cwd, '/tmp');
assert(commands[0].options.timeout > 15000);
click(view, 'browser-open'); assert.deepEqual(opened, ['http://localhost:3000/']);
view.state.url.set_value('http://localhost:4000/');
assert.equal(view.displayed, null); assert(!find(browser(view), 'browser-open'));
confirm(view); click(view, 'browser-clear');
assert(!find(browser(view), 'browser-capture'));
const remote = ui('dev'); confirm(remote, 'http://127.0.0.1:3000/');
assert(!find(browser(remote), 'browser-open'));
assert(labels(browser(remote)).includes('wrong machine'));
await capture(remote); assert.equal(commands.at(-1).options.on, 'dev');

let release;
execute = () => new Promise(resolve => { release = resolve; });
confirm(view); click(view, 'browser-capture'); await Promise.resolve();
const previewCount = view.previews.length;
view.selected = { ...view.selected, machine: 'other', snapshot: { session: 'different', calls: [] } };
browser(view);
release({ code: 0, stdout: 'iVBORw0KGgo=', stderr: '' }); await settle();
assert.equal(view.previews.length, previewCount, 'Stale host/session capture never reaches image decoding');
assert.equal(view.state.confirmed, null);
const stale = ui(); confirm(stale); const oldOpen = find(browser(stale), 'browser-open');
stale.selected = { ...stale.selected, cwd: '/different' }; browser(stale); oldOpen.action(cx);
assert.equal(opened.length, 1, 'Old handoff never opens a URL for another selection');
confirm(stale); click(stale, 'browser-capture'); await Promise.resolve(); stale.state.active = false;
release({ code: 0, stdout: 'iVBORw0KGgo=' }); await settle(); assert.equal(stale.previews.length, 0);
stale.state.dispose(); assert(stale.state.url.released);

const decoding = ui(); confirm(decoding);
execute = () => ({ code: 0, stdout: 'iVBORw0KGgo=' });
let finishPreview;
decoding.preview = () => new Promise(resolve => { finishPreview = resolve; });
click(decoding, 'browser-capture');
await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
assert(finishPreview, 'Screenshot reaches asynchronous decoding');
decoding.state.url.set_value('http://localhost:4000/');
finishPreview(true); await settle();
assert.equal(decoding.state.captured, null, 'Changed input cannot publish an already-decoding screenshot');
assert.equal(decoding.displayed, null);
const inFlight = ui(); confirm(inFlight);
execute = () => new Promise(resolve => { release = resolve; });
click(inFlight, 'browser-capture'); await Promise.resolve();
const started = commands.length; click(inFlight, 'browser-capture');
assert.equal(commands.length, started, 'Repeated capture does not overlap a request');
click(inFlight, 'browser-clear'); release({ code: 0, stdout: 'iVBORw0KGgo=' }); await settle();
assert.equal(inFlight.previews.length, 0, 'Clear cancels a pending capture');

const failure = ui(); confirm(failure);
execute = () => ({ code: 1, stdout: '', stderr: 'private path and server output must not render' });
shown = await capture(failure); assert(shown.includes('Check Python 3')); assert(!shown.includes('private path'));
execute = () => { throw new Error('unreachable secret host'); };
assert((await capture(failure)).includes('selected host server'));
execute = () => ({ code: 0, stdout: 'not an image' });
assert((await capture(failure)).includes('invalid or oversized PNG'));
execute = () => ({ code: 0, stdout: 'iVBORw0KGgo' + 'A'.repeat(2796204) });
assert((await capture(failure)).includes('invalid or oversized PNG'));
execute = () => ({ code: 0, stdout: 'iVBORw0KGgo=' });
failure.preview = async () => false;
assert((await capture(failure)).includes('could not be displayed'));

const activity = ui();
activity.selected.snapshot.calls = [
  { browser: true, tool: 'eval', worker: 'BrowserWorker', start: 1000, end: 1250, state: 'ok', args: 'CODE_SECRET http://secret.invalid' },
  { tool: 'browser.click', worker: 'ClickWorker', start: 2000, end: null, state: 'running', url: 'http://never-display.invalid' },
  { tool: 'bash', worker: 'NotBrowser', start: 3000, end: 3100, state: 'ok' },
  { tool: 'mcp__playwright__browser_navigate', worker: 'http://worker-secret.invalid', start: 3500, end: 3600, state: 'error' },
];
shown = labels(browser(activity));
assert(shown.includes('BrowserWorker') && shown.includes('250 ms') && shown.includes('ok'));
assert(shown.includes('ClickWorker') && shown.includes('in progress'));
assert(!/CODE_SECRET|secret.invalid|never-display|NotBrowser/.test(shown));
assert(shown.includes('Worker unavailable'));
activity.selected.snapshot.calls = undefined;
assert(labels(browser(activity)).includes('Older feeds'));
activity.selected.snapshot.calls = Array.from({ length: 45 }, (_, n) => ({ browser: true, worker: `Worker${n}`, tool: 'eval', start: n, end: n + 1, state: 'error' }));
shown = labels(browser(activity)); assert(shown.includes('Worker44')); assert(!shown.includes('Worker0 ·'));
click(activity, 'browser-older'); shown = labels(browser(activity)); assert(shown.includes('Worker24')); assert(!shown.includes('Worker44'));

if (existsSync('/usr/bin/python3')) {
  const source = commands[0].args[2];
  const invalid = await new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/python3', ['-I', '-c', source, 'http://localhost:3000@external.invalid'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject); child.on('close', code => resolve({ code, stdout, stderr }));
  });
  assert.equal(invalid.code, 1); assert.equal(invalid.stdout, '');
  assert(invalid.stderr.includes('canonical loopback'));
}
// Exercise the shipped Python and real Chromium only against a disposable loopback page.
const candidates = process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', `${homedir()}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`]
  : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
if (existsSync('/usr/bin/python3') && candidates.some(existsSync)) {
  let requests = 0;
  const server = createServer((req, res) => { requests++; res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Browser fixture</title><style>body{background:#123456;color:white;font:48px sans-serif}</style><h1>Local screenshot fixture</h1>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    execute = (command, args, options) => new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
      child.on('error', reject); child.on('close', code => resolve({ code, stdout, stderr }));
    });
    const real = ui(); confirm(real, `http://127.0.0.1:${server.address().port}/`);
    shown = await capture(real);
    assert(shown.includes('REAL_PREVIEW_ROW'), shown);
    assert(requests > 0, 'Installed browser requested the throwaway local fixture');
    const png = Buffer.from(real.previews[0].data, 'base64');
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.readUInt32BE(16), 1100); assert.equal(png.readUInt32BE(20), 760);
    assert(png.length <= 2 * 1024 * 1024);
    console.log('PASS real localhost screenshot through the shipped Python helper');
  } finally { await new Promise(resolve => server.close(resolve)); }
} else console.log('SKIP real screenshot: installed system Python and Chrome/Chromium are required');
console.log('PASS URL validation, manual consent, remote routing, stale isolation, failures, legacy activity and metadata privacy');

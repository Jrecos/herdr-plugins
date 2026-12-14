// Run with Node 22.15+ using `node desktop/files-md/test-files-md.mjs`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';

// Chainable no-op element builder: the tests drive the view's methods, not its layout.
const el = () => { const p = new Proxy({}, { get: (_, k) => k === 'then' ? undefined : (...a) => k === 'when' && a[0] ? a[1](p) : p }); return p; };
const editors = [];
class EditorState {
  static new(opts) { const s = new EditorState(); s.opts = opts; s.text = opts.value; editors.push(s); return s; }
  value() { return this.text; }
  on(ev, fn) { this[ev] = fn; }
  type(t) { assert.equal(this.opts.readonly, false, 'editor is read-only'); this.text = t; this.change({}, cx); }
  release() {}
}
class InputState { static new() { return new InputState(); } on() {} value() { return ''; } set_value() {} focus() {} }
const host = { home: tmpdir(), watches: [], finish: null };
const exec = (cmd, args = [], opts = {}) => cmd === 'open' ? Promise.resolve({ code: 0, stdout: '', stderr: '' }) : new Promise((res, rej) => {
  const p = spawn(cmd, args, { cwd: opts.cwd }); let stdout = '', stderr = '';
  p.stdout.on('data', d => stdout += d); p.stderr.on('data', d => stderr += d);
  p.on('error', rej); p.on('close', code => res({ code, stdout, stderr }));
});
const readTextFile = async path => {
  const text = await readFile(path, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  if (host.taken) { host.taken.resolve(); await host.deliver.promise; }
  return text;
};
const writeTextFile = async (path, text, base) => {
  if (await readTextFile(path) !== base) throw new Error('stale snapshot');
  if (host.saving) { host.saving(); await host.resume; }
  await writeFile(`${path}.tmp`, text); await rename(`${path}.tmp`, path);
};
const watchFolder = dir => { let resolve; const p = new Promise(r => resolve = r); p.dir = dir; p.cancel = () => { p.cancelled = true; resolve([]); }; host.watches.push(p); return p; };
globalThis.filesTest = {
  'gpui-kit': { View: class {}, div: el, svg: el },
  'gpui-base': { v_flex: el, h_flex: el, Editor: { new: el }, Input: { new: el }, TextView: { markdown: el }, EditorState, InputState },
  herdr: { spaces: () => host.spaces, panes: () => host.panes, focused: () => host.focused, exec, hc: () => null, home: () => host.home, notify() {}, shared: () => null, run() {},
    readTextFile, writeTextFile, watchFolder, theme: () => new Proxy({}, { get: () => '#000' }), settings: () => ({ font_family: 'x' }), window: () => ({ platform: 'macos' }) },
};
registerHooks({ resolve(spec, ctx, next) {
  if (!(spec in globalThis.filesTest)) return next(spec, ctx);
  const names = Object.keys(globalThis.filesTest[spec]).join(', ');
  return { url: `data:text/javascript,${encodeURIComponent(`export const { ${names} } = globalThis.filesTest[${JSON.stringify(spec)}];`)}`, shortCircuit: true };
} });
const tasks = new Set();
const cx = { focus_handle: () => ({ focus() {} }), timer: { every() {} }, notify() {}, stop_propagation() {},
  spawn(fn) { const p = Promise.resolve().then(() => fn(cx)).finally(() => tasks.delete(p)); tasks.add(p); return p; } };
// A live folder watch keeps one task pending by design; everything else must drain.
const idle = extra => tasks.size <= extra + host.watches.filter(w => !w.cancelled).length;
const settle = async (extra = 0) => { for (let i = 0; i < 400 && !idle(extra); i++) await new Promise(r => setTimeout(r, 5)); assert(idle(extra), 'tasks still pending'); };
const browse = dir => { host.spaces = [{ id: 's1', active: true, machine: null, folder: dir }]; host.panes = [{ pane: 'p1', cwd: dir }]; host.focused = { pane: 'p1' }; };

const { default: Files } = await import('./main.js');
const fixture = mkdtempSync(`${tmpdir()}/files-md-test-`);
process.on('exit', () => rmSync(fixture, { recursive: true, force: true }));
const dir = mkdtempSync(`${fixture}/first-`);
browse(dir);
const view = new Files(); view.init({}, cx); await settle();

// A draft edited past the 400k limit stays editable and saves in full after navigating away and back.
writeFileSync(`${dir}/big.txt`, 'x'.repeat(399990));
view.show('big.txt', cx); await settle();
const grown = editors.at(-1).text + 'A'.repeat(20);
editors.at(-1).type(grown);
view.show(null); view.show('big.txt', cx); await settle();
assert.equal(editors.at(-1).text, grown);
assert.equal(view.doc.state, 'dirty');
view.save(cx); await settle();
assert.equal(readFileSync(`${dir}/big.txt`, 'utf8'), grown);
assert.equal(view.doc.state, 'clean');

// Reopening while a save is pending must not swap in a truncated preview, nor save it.
const saving = new Promise(resolve => host.saving = resolve);
host.resume = new Promise(resolve => host.finish = resolve);
const edited = grown + 'B-FINAL';
editors.at(-1).type(edited); view.save(cx);
await saving;
view.show(null); view.show('big.txt', cx); await settle(1);
assert.equal(editors.at(-1).text, edited);
assert.equal(editors.at(-1).opts.readonly, false);
host.finish(); host.saving = null; await settle();
assert.equal(readFileSync(`${dir}/big.txt`, 'utf8'), edited);
assert.equal(view.doc.state, 'clean');

const writing = Promise.withResolvers(), commit = Promise.withResolvers();
host.saving = writing.resolve; host.resume = commit.promise;
editors.at(-1).type(edited + '-2'); view.save(cx); await writing.promise;
host.taken = Promise.withResolvers(); host.deliver = Promise.withResolvers();
view.show(null); view.show('big.txt', cx); await host.taken.promise;
commit.resolve(); await settle(1);
host.deliver.resolve(); await settle();
host.saving = host.taken = null;
assert.equal(editors.at(-1).text, edited + '-2');
editors.at(-1).type(edited + '-3'); view.save(cx); await settle();
assert.equal(readFileSync(`${dir}/big.txt`, 'utf8'), edited + '-3');

// A file already over the limit without a draft opens read-only and truncated.
writeFileSync(`${dir}/huge.txt`, 'y'.repeat(400001));
view.show('huge.txt', cx); await settle();
assert.equal(editors.at(-1).opts.readonly, true);
assert(editors.at(-1).text.endsWith('(file truncated)'));

// Browsing another folder cancels the previous folder's watch.
view.show(null);
const other = mkdtempSync(`${fixture}/second-`);
assert.equal(host.watches.filter(w => !w.cancelled).length, 1);
browse(other); view.render(cx); await settle();
const live = host.watches.filter(w => !w.cancelled);
assert.deepEqual(live.map(w => w.dir), [other]);

// Downloads: a folder or a symlink to one named like the file gets a suffix instead of swallowing the file.
host.home = mkdtempSync(`${fixture}/home-`);
mkdirSync(`${host.home}/Downloads`); mkdirSync(`${host.home}/Downloads/note.txt`); mkdirSync(`${host.home}/Downloads/note (2).txt.dir`);
symlinkSync(`${host.home}/Downloads/note (2).txt.dir`, `${host.home}/Downloads/note (2).txt`);
writeFileSync(`${other}/note.txt`, 'payload');
view.show('note.txt', cx); await settle();
view.download(cx); await settle();
assert.equal(view.downloadError, null);
assert.equal(readFileSync(`${host.home}/Downloads/note (3).txt`, 'utf8'), 'payload');
assert.deepEqual(readdirSync(`${host.home}/Downloads/note.txt`), []);
assert.deepEqual(readdirSync(`${host.home}/Downloads/note (2).txt.dir`), []);
view.show(null);
host.spaces[0].machine = 'relay'; view.render(cx); await settle();
view.open(`${other}/note.txt`, 'relay', cx);
host.focused = { pane: null, terminal: 't7', cwd: other };
view.render(cx); await settle();
assert.match(view.pathError, /Focus changed/);
assert.equal(view.file, null);
view.open(`${other}/note.txt`, 'relay', cx); await settle();
assert.equal(view.file, null);
host.focused = { pane: 'p1' }; view.render(cx); await settle();
view.open(`${other}/note.txt`, 'relay', cx); await settle();
assert.equal(view.doc.on, 'relay');
assert.equal(editors.at(-1).text, 'payload');
console.log('ok');

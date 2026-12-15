import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { deflateSync, inflateSync } from 'node:zlib';

function element() {
  const node = { nodes: [] };
  const proxy = new Proxy(node, { get(target, name) {
    if (name in target) return target[name];
    return value => { if (name === 'child') target.nodes.push(value); if (name === 'children') target.nodes.push(...value); return proxy; };
  } });
  return proxy;
}
const inputs = [];
mock.module('gpui-kit', () => ({ div: element }));
mock.module('gpui-base', () => ({ h_flex: element, Input: { new: () => element() }, InputState: { new(options) {
  const input = { text: options.value ?? '', released: false, value() { return this.text; }, set_value(value) { this.text = value; }, release() { this.released = true; } };
  inputs.push(input); return input;
} } }));
let execute;
const commands = [];
mock.module('herdr', () => ({ exec: async (command, args, options) => { commands.push({ command, args, options }); return execute(command, args, options); } }));
const { initArtifacts, artifacts } = await import('./artifacts.js');
const texts = node => typeof node === 'string' ? [node] : (node?.nodes ?? []).flatMap(texts);
const labels = rows => rows.flatMap(texts).join('\n');
function find(rows, id) {
  for (const row of rows) { if (row?.id === id) return row; const child = find(row?.nodes ?? [], id); if (child) return child; }
}
const tasks = [], cx = { notify() {}, spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); } };
async function settle() { while (tasks.length) await Promise.all(tasks.splice(0)); }
const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'omp-artifacts-')));
function ui(cwd = fixture, machine = null) {
  const state = initArtifacts();
  const view = { state, selected: { omp: true, machine, address: machine ? `${machine}/t1` : 't1', cwd, feed: '/test-feed',
    snapshot: { session: 'fixture-session', project: { repo: 'repo', tree: 'tree', prefix: '' }, calls: [] } },
    t: { accent: '#0ff', muted: '#888', foreground: '#fff', working: '#ff0', dim: '#666' },
    text: label => element().child(label), button: (id, label, action) => Object.assign(element().child(label), { id, action }),
    previews: [], clearCount: 0, media: null,
    async preview(base64, kind) { this.previews.push({ data: Buffer.from(base64, 'base64'), kind }); this.media = element().child(`IMAGE ${kind}`); return true; },
    clearPreview() { this.clearCount++; this.media = null; }, previewRow() { return this.media; },
  };
  return view;
}
async function open(view, path, page = '1') {
  view.state.path.set_value(path); view.state.page.set_value(page);
  find(artifacts(view), 'artifacts-open').action(cx); await settle();
  return labels(artifacts(view));
}
function crc32(data) {
  let crc = -1;
  for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ -1) >>> 0;
}
function png(width = 2, height = 2) {
  const chunk = (type, data) => { const name = Buffer.from(type), size = Buffer.alloc(4), crc = Buffer.alloc(4); size.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data]))); return Buffer.concat([size, name, data, crc]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const pixels = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
function pdf() {
  const stream = 'BT /F1 24 Tf 30 140 Td (Artifact fixture) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  ];
  let output = '%PDF-1.4\n', offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(output)); output += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const offset = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(value => `${String(value).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return output;
}
function photoPdf(width, height, gray = false) {
  const pixels = Buffer.alloc(width * height * (gray ? 1 : 3));
  let seed = 1;
  for (let i = 0; i < pixels.length; i++) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    pixels[i] = seed >>> 24;
  }
  const image = deflateSync(pixels), stream = `q ${width} 0 0 ${height} 0 0 cm /Photo Do Q`;
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Photo 4 0 R >> >> /Contents 5 0 R >>`),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /Device${gray ? 'Gray' : 'RGB'} /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n`), image, Buffer.from('\nendstream')]),
    Buffer.from(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`),
  ];
  const parts = [Buffer.from('%PDF-1.4\n')], offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(parts.reduce((size, part) => size + part.length, 0));
    parts.push(Buffer.from(`${index + 1} 0 obj\n`), object, Buffer.from('\nendobj\n'));
  }
  const xref = parts.reduce((size, part) => size + part.length, 0);
  parts.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(parts);
}
try {
  writeFileSync(join(fixture, 'chart.png'), png());
  // A real baseline JPEG. Its embedded table segments are parsed before handing it to Herdr.
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdAB//2Q==', 'base64');
  writeFileSync(join(fixture, 'photo.jpg'), jpeg);
  writeFileSync(join(fixture, 'readme.md'), '# Generated report\n\n[Do not activate](https://example.invalid)\n![external](https://example.invalid/p.png)\n<script>not executable</script>\n');
  writeFileSync(join(fixture, 'page.html'), '<html><head><style>body{background:url(https://example.invalid)}</style><script>BAD_SCRIPT</script></head><body><h1>Safe heading</h1><p>Visible &amp; inert</p><a href="https://example.invalid">Link label only</a><img src="https://example.invalid/p.png"><iframe src="https://example.invalid">BAD_FRAME</iframe></body></html>');
  writeFileSync(join(fixture, 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect x="10" y="10" width="80" height="40"/><text x="20" y="35">Start</text><line x1="90" y1="30" x2="150" y2="30"/><script>BAD_SCRIPT</script><image href="https://example.invalid/a.png"/></svg>');
  writeFileSync(join(fixture, 'document.pdf'), pdf());
  writeFileSync(join(fixture, 'invalid.png'), 'not png');
  writeFileSync(join(fixture, 'invalid.pdf'), 'not pdf');
  writeFileSync(join(fixture, 'invalid.md'), Buffer.from([255, 0]));
  writeFileSync(join(fixture, 'oversize.md'), 'x'.repeat(131073));
  writeFileSync(join(fixture, 'oversize.png'), Buffer.alloc(2097153));
  writeFileSync(join(fixture, 'giant.png'), png(8193, 1));
  writeFileSync(join(fixture, 'offscreen.svg'), `<svg viewBox="0 0 600 400">${'<ellipse cx="-300000" cy="-300000" rx="81000" ry="81000"/>'.repeat(12)}</svg>`);
  writeFileSync(join(fixture, 'crossing.svg'), '<svg viewBox="0 0 600 400"><line x1="-3000" y1="200" x2="3000" y2="200"/></svg>');
  writeFileSync(join(fixture, 'excessive-segment.svg'), '<svg viewBox="0 0 1 1"><line x1="-1000000" y1="0" x2="1000000" y2="0"/></svg>');
  writeFileSync(join(fixture, 'entity.svg'), '<!DOCTYPE svg [<!ENTITY x "unsafe">]><svg>&x;</svg>');
  writeFileSync(join(fixture, '.env.md'), 'NEVER DISPLAY');
  mkdirSync(join(fixture, 'sub')); writeFileSync(join(fixture, 'sub', 'child.md'), '# Scoped child');
  symlinkSync(join(fixture, 'chart.png'), join(fixture, 'link.png'));
  symlinkSync(join(fixture, 'sub'), join(fixture, 'linked'));
  const real = (command, args, options) => {
    assert.equal(command, '/usr/bin/python3');
    assert.deepEqual(args.slice(0, 2), ['-I', '-c']);
    assert.equal(options.timeout, 20000);
    const result = spawnSync(command, args, { cwd: options.cwd, encoding: 'utf8', timeout: 25000, maxBuffer: 8 * 1024 * 1024 });
    assert(!result.error, result.error?.message);
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  execute = real;
  const view = ui();
  artifacts(view); assert.equal(commands.length, 0, 'Rendering does not read files');
  let shown = await open(view, 'chart.png');
  assert(shown.includes('IMAGE png')); assert.deepEqual(view.previews.at(-1).data, png());
  shown = await open(view, 'photo.jpg'); assert(shown.includes('IMAGE jpg')); assert.deepEqual(view.previews.at(-1).data, jpeg);
  for (const trailer of [Buffer.alloc(16), Buffer.from('motion photo payload\xff\xd9')]) {
    writeFileSync(join(fixture, 'padded.jpg'), Buffer.concat([jpeg, trailer]));
    shown = await open(view, 'padded.jpg');
    assert(shown.includes('IMAGE jpg'), shown);
    assert.deepEqual(view.previews.at(-1).data, jpeg, 'Only JPEG bytes through the real EOI reach the preview');
  }
  const comment = Buffer.from([0xff, 0xfe, 0, 8, 0xff, 0xd9, 0xff, 0xda, 0xff, 0xd8]);
  const commented = Buffer.concat([jpeg.subarray(0, 2), comment, jpeg.subarray(2)]);
  writeFileSync(join(fixture, 'commented.jpg'), Buffer.concat([commented, Buffer.alloc(8)]));
  shown = await open(view, 'commented.jpg'); assert(shown.includes('IMAGE jpg'), shown);
  assert.deepEqual(view.previews.at(-1).data, commented, 'Markers inside a segment body do not end the JPEG');
  const scanAt = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  const scanDataAt = scanAt + 2 + jpeg.readUInt16BE(scanAt + 2);
  for (const invalid of [
    jpeg.subarray(0, -2),
    commented.subarray(0, -2),
    jpeg.subarray(0, scanAt + 3),
    Buffer.concat([jpeg.subarray(0, scanDataAt - 1), jpeg.subarray(-2)]),
    Buffer.concat([jpeg.subarray(0, scanAt), Buffer.from([0xff, 0xfe, 0, 16, 0xff, 0xd9])]),
    Buffer.concat([jpeg.subarray(0, scanDataAt), Buffer.from([0xff])]),
  ]) {
    writeFileSync(join(fixture, 'truncated.jpg'), invalid);
    const previews = view.previews.length;
    shown = await open(view, 'truncated.jpg');
    assert(shown.includes('Invalid JPEG'), shown); assert(!view.media);
    assert.equal(view.previews.length, previews, 'Truncated JPEGs never reach the preview');
  }
  shown = await open(view, 'readme.md'); assert(shown.includes('# Generated report')); assert(shown.includes('Inert Markdown text')); assert(!view.media);
  shown = await open(view, 'page.html'); assert(shown.includes('Safe heading')); assert(shown.includes('Visible & inert')); assert(shown.includes('Link label only'));
  assert(!shown.includes('BAD_SCRIPT') && !shown.includes('BAD_FRAME') && !shown.includes('https://example.invalid'));
  find(artifacts(view), 'artifacts-source').action(cx); shown = labels(artifacts(view)); assert(shown.includes('<script>BAD_SCRIPT</script>'), 'Source is plain GPUI text');
  const hiddenHTML = '<title>BAD_TITLE</title><script>BAD_SCRIPT</script><style>BAD_STYLE</style><template><div>BAD_TEMPLATE</div></template>';
  for (const [name, html, expected] of [
    ['explicit-head', `<html><head>${hiddenHTML}</head><body><p>Visible &amp; inert</p></body></html>`, 'Visible & inert'],
    ['implicit-head-body', `<html><head><meta charset="utf-8">${hiddenHTML}<body><p>Visible body</p></body></html>`, 'Visible body'],
    ['implicit-head-paragraph', `<html><head>${hiddenHTML}<p>Visible paragraph</p></html>`, 'Visible paragraph'],
    ['implicit-head-text', `<html><head>${hiddenHTML}Visible direct text</html>`, 'Visible direct text'],
    ['fragment-title', `${hiddenHTML}<p>Visible fragment</p>`, 'Visible fragment'],
    ['hidden-head-close', '<head><template></head><body>BAD_TEMPLATE</body></template><iframe><body>BAD_FRAME</body></iframe><p>Visible after hidden content</p>', 'Visible after hidden content'],
  ]) {
    writeFileSync(join(fixture, `${name}.html`), html);
    shown = await open(view, `${name}.html`);
    assert.equal(view.state.artifact?.text.trim(), expected, `${name} preserves only visible body text`);
    assert(shown.includes(expected) && !/BAD_(TITLE|SCRIPT|STYLE|TEMPLATE|FRAME)/.test(shown), `${name} stays inert`);
    assert(!view.media, `${name} renders as plain text`);
  }
  shown = await open(view, 'diagram.svg'); assert(shown.includes('rect x=10 y=10 width=80 height=40')); assert(shown.includes('text x=20 y=35 | Start'));
  assert(shown.includes('line x1=90 y1=30 x2=150 y2=30')); assert(!shown.includes('BAD_SCRIPT') && !shown.includes('https://example.invalid'));
  assert(shown.includes('IMAGE png'), 'SVG has a real inert geometry thumbnail');
  const thumbnail = view.previews.at(-1).data;
  assert.equal(thumbnail.readUInt32BE(16), 600); assert.equal(thumbnail.readUInt32BE(20), 400);
  const idat = [];
  for (let at = 8; at < thumbnail.length;) {
    const length = thumbnail.readUInt32BE(at);
    if (thumbnail.subarray(at + 4, at + 8).toString() === 'IDAT') idat.push(thumbnail.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raster = inflateSync(Buffer.concat(idat));
  assert(raster.some((value, index) => index % 1801 !== 0 && value !== 255), 'The diagram geometry produces nonwhite pixels, not an empty image');
  shown = await open(view, 'offscreen.svg');
  assert(shown.includes('SVG geometry exceeds the safe limit.'), 'Offscreen raster steps consume the same work budget as visible steps');
  assert(!view.media, 'Excessive offscreen work does not publish a thumbnail');
  shown = await open(view, 'excessive-segment.svg');
  assert(shown.includes('SVG geometry exceeds the safe limit.'), 'A single excessive segment is rejected before raster walking');
  shown = await open(view, 'crossing.svg');
  assert(shown.includes('IMAGE png'), 'A long segment crossing the canvas remains visible');
  const crossing = view.previews.at(-1).data, crossingIdat = [];
  for (let at = 8; at < crossing.length;) {
    const length = crossing.readUInt32BE(at);
    if (crossing.subarray(at + 4, at + 8).toString() === 'IDAT') crossingIdat.push(crossing.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const crossingRaster = inflateSync(Buffer.concat(crossingIdat));
  assert.deepEqual(crossingRaster.subarray(200 * 1801 + 1 + 100 * 3, 200 * 1801 + 1 + 100 * 3 + 3), Buffer.from([0x35, 0x65, 0x95]), 'The visible part of a long segment is not silently dropped');
  shown = await open(view, 'document.pdf');
  const converter = ['/usr/bin/pdftoppm', '/opt/homebrew/bin/pdftoppm', '/usr/local/bin/pdftoppm'].some(existsSync);
  if (converter) {
    assert(shown.includes('PDF page 1') && shown.includes('IMAGE png'), shown);
    assert.equal(view.previews.at(-1).data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    find(artifacts(view), 'artifacts-page-next').action(cx); await settle(); shown = labels(artifacts(view));
    assert(shown.includes('PDF page 2') && shown.includes('IMAGE png'));
    for (const [name, width, height, gray] of [['scan.pdf', 600, 800, true], ['square-photo.pdf', 800, 800, false]]) {
      const document = photoPdf(width, height, gray);
      assert(document.length <= 2097152, `${name} fits the input limit`);
      writeFileSync(join(fixture, name), document);
      shown = await open(view, name);
      assert(shown.includes('PDF page 1') && shown.includes('IMAGE png'), `${name}: ${shown}`);
      const rendered = view.previews.at(-1).data;
      assert(rendered.length <= 2097152, `${name} fits the output limit`);
      assert(rendered.readUInt32BE(16) <= 800 && rendered.readUInt32BE(20) <= 800, `${name} uses a bounded raster`);
    }
    shown = await open(view, 'document.pdf', '999'); assert(shown.includes('Cannot render PDF page 999') && shown.includes('page exists'), shown);
    writeFileSync(join(fixture, 'damaged.pdf'), '%PDF-1.4\nbroken');
    shown = await open(view, 'damaged.pdf'); assert(shown.includes('damaged or password-protected'), shown);
  } else { assert(shown.includes('PDF preview needs pdftoppm')); console.log('SKIP: real PDF raster preview because pdftoppm is not installed; missing-tool behavior covered'); }
  for (const path of ['../chart.png', '/chart.png', 'sub/../chart.png', 'sub//child.md', 'sub\\child.md', '.env.md', 'api-token.md', 'no.txt']) {
    const before = commands.length; await open(view, path); assert.equal(commands.length, before, `Unsafe/unsupported path ${path} does not reach the host`);
  }
  for (const [path, error] of [['link.png', 'Symlinks are not allowed'], ['linked/child.md', 'Symlinks are not allowed'], ['invalid.png', 'Invalid image format'], ['invalid.pdf', 'Invalid PDF'], ['invalid.md', 'Text artifact is invalid'], ['oversize.md', '128 KiB'], ['oversize.png', '2 MiB'], ['giant.png', 'Image dimensions'], ['entity.svg', 'entities and document types']]) {
    shown = await open(view, path); assert(shown.includes(error), `${path}: ${shown}`); assert(!view.media);
  }
  mkdirSync(join(fixture, 'directory.png'));
  assert((await open(view, 'directory.png')).includes('Only regular files'));
  const fifo = spawnSync('/usr/bin/mkfifo', [join(fixture, 'device.png')], { encoding: 'utf8' });
  if (fifo.status === 0) assert((await open(view, 'device.png')).includes('Only regular files'));
  assert((await open(view, 'chart.png', '0')).includes('Choose a PDF page'));
  assert((await open(view, 'chart.png', '1; touch no')).includes('Choose a PDF page'));

  const remote = ui(fixture, 'dev'); await open(remote, 'chart.png'); assert.equal(commands.at(-1).options.on, 'dev'); assert.equal(commands.at(-1).options.cwd, fixture);
  const scoped = ui(join(fixture, 'sub'));
  scoped.selected.snapshot.project.prefix = 'sub';
  scoped.selected.snapshot.calls = [
    { tool: 'write', state: 'ok', paths: ['sub/child.md'] },
    { tool: 'edit', state: 'ok', paths: ['sub/child.md'] },
    { tool: 'write', state: 'ok', paths: ['chart.png'] },
    { tool: 'write', state: 'error', paths: ['sub/failed.md'] },
    { tool: 'read', state: 'ok', paths: ['sub/read.md'] },
    { tool: 'write', state: 'ok', file: 'legacy.md' },
    { tool: 'write', state: 'ok', paths: ['sub/isolated.md'], project: { tree: 'isolated', repo: 'repo' } },
    { tool: 'write', state: 'ok', paths: ['sub/.env.md'] },
  ];
  shown = labels(artifacts(scoped)); assert(shown.includes('child.md')); assert(!/failed\.md|isolated\.md|chart\.png|read\.md|legacy\.md|\.env\.md/.test(shown));
  assert(!find(artifacts(scoped), 'artifacts-pick-1'), 'Quick picks are deduplicated');
  find(artifacts(scoped), 'artifacts-pick-0').action(cx); await settle(); assert(labels(artifacts(scoped)).includes('# Scoped child'));
  scoped.selected.snapshot.project = undefined; assert(!find(artifacts(scoped), 'artifacts-pick-0'), 'Legacy metadata does not guess root-relative paths');

  const paged = ui(); writeFileSync(join(fixture, 'long.md'), Array.from({ length: 85 }, (_, i) => `Line ${i + 1}`).join('\n'));
  shown = await open(paged, 'long.md'); assert(shown.includes('Line 40') && !shown.includes('Line 41'));
  find(artifacts(paged), 'artifacts-next').action(cx); shown = labels(artifacts(paged)); assert(shown.includes('Line 41') && !shown.includes('Line 1\n'));

  const stale = ui(), oldButton = find(artifacts(stale), 'artifacts-open');
  stale.state.path.set_value('chart.png'); stale.selected = { ...stale.selected, machine: 'other' }; const beforeStale = commands.length;
  oldButton.action(cx); await settle(); assert.equal(commands.length, beforeStale, 'Old buttons cannot act on a new session');
  let release;
  execute = () => new Promise(resolve => { release = resolve; });
  const pendingView = ui(); pendingView.state.path.set_value('chart.png');
  find(artifacts(pendingView), 'artifacts-open').action(cx); await Promise.resolve();
  pendingView.selected = { ...pendingView.selected, snapshot: { ...pendingView.selected.snapshot, session: 'new-session' } };
  artifacts(pendingView);
  release({ code: 0, stdout: JSON.stringify({ kind: 'png', base64: png().toString('base64'), width: 2, height: 2 }) }); await settle();
  assert.equal(pendingView.previews.length, 0, 'Stale read cannot load media'); assert(!pendingView.state.artifact);
  const hidden = ui(); hidden.state.path.set_value('chart.png'); find(artifacts(hidden), 'artifacts-open').action(cx); await Promise.resolve();
  hidden.state.active = false; release({ code: 0, stdout: JSON.stringify({ kind: 'md', source: 'hidden', text: 'hidden' }) }); await settle(); assert(!hidden.state.artifact);
  execute = () => ({ code: 0, stdout: '{bad json', stderr: 'do not show' }); assert((await open(ui(), 'chart.png')).includes('Invalid artifact response'));
  execute = () => { throw new Error('machine unavailable'); }; assert((await open(ui(), 'chart.png')).includes('Artifact reader unavailable'));
  execute = () => ({ code: 0, stdout: JSON.stringify({ kind: 'png', base64: '!', width: 1, height: 1 }) }); assert((await open(ui(), 'chart.png')).includes('Invalid or oversized'));
  execute = real;
  const broken = ui(); broken.preview = async () => false; assert((await open(broken, 'chart.png')).includes('Image could not be displayed'));
  const cleared = ui(); await open(cleared, 'chart.png'); find(artifacts(cleared), 'artifacts-clear').action(cx); assert(!cleared.state.artifact && !cleared.media);
  cleared.state.active = false; cleared.state.dispose(); assert(cleared.state.path.released && cleared.state.page.released);
  console.log('PASS: real image/text/SVG/PDF fixtures, host routing, scoped quick picks, bounded safe reads, inert rendering, stale selection and input disposal');
} finally { rmSync(fixture, { recursive: true, force: true }); }

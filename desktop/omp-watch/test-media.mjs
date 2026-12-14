import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'bun:test';

const root = mkdtempSync(join(tmpdir(), 'watch media '));
let intercept;
mock.module('gpui-kit', () => ({image: path => ({path, w(w) {this.width = w; return this;}, h(h) {this.height = h; return this;}})}));
mock.module('herdr', () => ({
  appHome: () => root,
  async exec(command, args, opts) {
    const r = spawnSync(command, args, {...opts, encoding: 'utf8'});
    if (r.error) throw r.error;
    return {code: r.status, stdout: r.stdout};
  },
  async writeTextFile(path, text) {
    assert(Buffer.byteLength(text) <= 1048576);
    writeFileSync(path, text, {flag: 'wx'});
    await intercept?.();
  },
}));
const {preview, previewRow, clearPreview} = await import('./media.js');
const state = {active: true};
try {
  const image = spawnSync('python3', ['-I','-c', String.raw`
import struct,sys,zlib
chunk=lambda t,b:struct.pack('>I',len(b))+t+b+struct.pack('>I',zlib.crc32(t+b))
rgb=b'\x00'+b'\x12\x34\x56'*1000
sys.stdout.buffer.write(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>2I5B',1000,650,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(rgb*650,0))+chunk(b'IEND',b''))`], {maxBuffer: 2200000});
  assert.equal(image.status, 0);
  const data = image.stdout.toString('base64');
  assert.equal(await preview(state, data, 'png'), true);
  const row = previewRow(state, 552);
  assert.deepEqual([row.width, row.height], [500,325]);
  const file = join(root, row.path);
  assert.equal(statSync(join(file, '..')).mode & 0o077, 0);
  assert.equal(readFileSync(file).readUInt32BE(16), 1000);
  await clearPreview(state);
  assert.equal(await preview(state, data, 'jpg'), false);
  assert.equal(await preview(state, 'AAAA', 'png'), false);
  assert.equal(await preview(state, data + 'A'.repeat(300000), 'png'), false);
  for (const [w, h, accepted] of [[4096,4096,true], [4096,4097,false], [8192,1,true], [8193,1,false], [1,8192,true], [1,8193,false]]) {
    const fixture = spawnSync('python3', ['-I', '-c', String.raw`
import struct,sys,zlib
w,h=map(int,sys.argv[1:])
chunk=lambda t,b:struct.pack('>I',len(b))+t+b+struct.pack('>I',zlib.crc32(t+b))
row=b'\x00'+bytes((w+7)//8)
sys.stdout.buffer.write(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>2I5B',w,h,1,0,0,0,0))+chunk(b'IDAT',zlib.compress(row*h))+chunk(b'IEND',b''))`, String(w), String(h)]);
    assert.equal(fixture.status, 0);
    assert.equal(await preview(state, fixture.stdout.toString('base64'), 'png'), accepted, `${w}x${h} preview`);
    if (accepted) {
      assert.deepEqual([state.media.w, state.media.h], [w,h]);
      const decoded = readFileSync(join(root, state.media.path));
      assert.deepEqual([decoded.readUInt32BE(16), decoded.readUInt32BE(20)], [w,h]);
    } else {
      assert.equal(state.media, null);
    }
    await clearPreview(state);
    assert.deepEqual(readdirSync(root), []);
  }
  intercept = () => clearPreview(state);
  assert.equal(await preview(state, data, 'png'), false);
  assert.equal(previewRow(state, 500), null);
  assert.deepEqual(readdirSync(root), []);
  console.log('PASS: large raster, private files, wrong type, invalid input, byte and pixel limits, cancellation and cleanup');
} finally {
  rmSync(root, {recursive: true, force: true});
}

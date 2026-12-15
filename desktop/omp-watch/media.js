import { image } from 'gpui-kit';
import { appHome, exec, writeTextFile } from 'herdr';

// GPUI accepts paths under appHome, not bytes or paths on the selected VM.
const decode = String.raw`
import base64, os, sys, subprocess
MAX_DIMENSION = 8192
MAX_PIXELS = 16777216
os.umask(0o077)
parts = []
for i in range(int(sys.argv[2])):
    path = 'part' + str(i)
    with open(path, 'rb') as source:
        parts.append(source.read(1048576))
    os.unlink(path)
data = base64.b64decode(b''.join(parts), validate=True)
if len(data) > 2097152 or not data.startswith({'png':b'\x89PNG\r\n\x1a\n', 'jpg':b'\xff\xd8\xff'}[sys.argv[1]]):
    sys.exit(1)
with open('source', 'xb') as dest:
    dest.write(data)
if sys.platform == 'darwin':
    sips = ['/usr/bin/sips']
    info = subprocess.check_output(sips + ['-g','pixelWidth','-g','pixelHeight','source'], text=True)
    w,h = [int(line.split()[-1]) for line in info.splitlines() if line.strip().startswith(('pixelWidth:', 'pixelHeight:'))]
    if not (0 < w <= MAX_DIMENSION and 0 < h <= MAX_DIMENSION and w*h <= MAX_PIXELS): sys.exit(1)
    subprocess.run(sips + ['-s','format','png','source','--out','preview.png'], stdout=subprocess.DEVNULL, check=True)
else:
    from PIL import Image
    with Image.open('source', formats=['PNG','JPEG']) as im:
        w,h = im.size
        if not (0 < w <= MAX_DIMENSION and 0 < h <= MAX_DIMENSION and w*h <= MAX_PIXELS): sys.exit(1)
        im.convert('RGBA').save('preview.png')
os.unlink('source')
print(w,h)`;

async function discard(dir) {
  if (!dir) return;
  const files = ['part0', 'part1', 'part2', 'source', 'preview.png'];
  const result = await exec('/bin/rm', ['-f', ...files.map(name => `${dir}/${name}`)]);
  if (!result.code) await exec('/bin/rmdir', [dir]);
}

export function clearPreview(state) {
  state.requestedImage = null;
  const previous = state.media;
  state.media = null;
  return discard(previous?.dir).catch(() => {});
}

export async function preview(state, bytes, kind) {
  if (!state.active || !['png', 'jpg'].includes(kind) || typeof bytes !== 'string' || !bytes.length || bytes.length > 2796204) return false;
  const request = {};
  const current = () => state.active && state.requestedImage === request;
  const cleanup = clearPreview(state);
  state.requestedImage = request;
  await cleanup;
  if (!current()) return false;
  const root = appHome();
  const tmp = await exec('/usr/bin/mktemp', ['-d', `${root}/watch-preview.XXXXXXXXXXXX`]);
  const dir = tmp.stdout.trimEnd();
  const name = dir.slice(root.length + 1);
  if (tmp.code || !/^watch-preview\.[a-zA-Z0-9]{12}$/.test(name) || dir !== `${root}/${name}`) return false;
  let keep = false;
  try {
    const limit = 1024 * 1024;
    let parts = 0;
    for (let offset = 0; offset < bytes.length; offset += limit) {
      if (!current()) return false;
      await writeTextFile(`${dir}/part${parts++}`, bytes.slice(offset, offset + limit), null);
    }
    if (!current()) return false;
    const result = await exec('python3', ['-I', '-c', decode, kind, String(parts)], { cwd: dir, timeout: 8000 });
    if (!current() || result.code) return false;
    const [w, h] = result.stdout.trim().split(' ').map(Number);
    if (!(w > 0 && h > 0)) return false;
    state.media = { dir, path: `${name}/preview.png`, w, h };
    keep = true;
    return true;
  } finally {
    if (!keep) await discard(dir).catch(() => {});
  }
}

export function previewRow(state, width) {
  const m = state.media;
  if (!m) return null;
  const scale = Math.min(1, Math.max(1, width - 52) / m.w, 1100 / m.h);
  return image(m.path).w(Math.max(1, Math.round(m.w * scale))).h(Math.max(1, Math.round(m.h * scale)));
}

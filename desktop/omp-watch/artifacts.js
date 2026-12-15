import { div } from 'gpui-kit';
import { h_flex, Input, InputState } from 'gpui-base';
import { exec } from 'herdr';

const LIMIT = 2 * 1024 * 1024;
const identity = s => JSON.stringify([s?.machine ?? null, s?.address, s?.cwd, s?.feed, s?.snapshot?.session]);
const clean = value => String(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
const pathOK = p => typeof p === 'string' && p.length > 0 && p.length <= 1024 && !/[\\\x00-\x1f\x7f]/.test(p)
  && p.split('/').every(part => part && part !== '.' && part !== '..');
const secret = p => /(?:^|\/)(?:\.git|\.ssh|\.aws|\.gnupg|\.kube|\.docker)(?:\/|$)/i.test(p)
  || p.split('/').some(part => /(?:credential|secret|token|password|private|kubeconfig|htpasswd|service[-_]?account|^id_|^\.pgpass|^\.npmrc|^\.netrc|^\.pypirc|^\.env|\.env(?:\.|$)|\.tfstate(?:\.|$)|\.(?:pem|key|p12|pfx|keystore|jks)$)/i.test(part));
const supported = p => /\.(?:png|jpe?g|md|markdown|html?|svg|pdf)$/i.test(p);
const valid = s => s?.omp && typeof s.snapshot?.session === 'string' && s.snapshot.session.length > 0
  && typeof s.cwd === 'string' && s.cwd.startsWith('/') && !/[\x00-\x1f\x7f]/.test(s.cwd) && !s.cwd.split('/').includes('..');

// All path components are opened relative to pinned directory descriptors, never followed.
const READ = String.raw`
import os, sys, json, stat, re, base64, struct, tempfile, subprocess, resource, zlib
from html.parser import HTMLParser
import xml.etree.ElementTree as ET
LIMIT = 2097152
SECRET = re.compile(r'credential|secret|token|password|private|kubeconfig|htpasswd|service[-_]?account|^id_|^\.pgpass|^\.npmrc|^\.netrc|^\.pypirc|^\.env|\.env(?:\.|$)|\.tfstate(?:\.|$)|\.(?:pem|key|p12|pfx|keystore|jks)$', re.I)
def fail(message):
    print(json.dumps({'error': message})); sys.exit(0)
def parts(path):
    values = path.split('/')
    if not path or len(path) > 1024 or any(not v or v in ('.', '..') for v in values) or re.search(r'[\\\x00-\x1f\x7f]', path): fail('Use a project-relative path without traversal.')
    if any(SECRET.search(v) or v.lower() in ('.git', '.ssh', '.aws', '.gnupg', '.kube', '.docker') for v in values): fail('Sensitive paths cannot be previewed.')
    return values
def image(data):
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        if len(data) < 45 or data[12:16] != b'IHDR' or data[-12:] != b'\x00\x00\x00\x00IEND\xaeB\x60\x82': fail('Invalid PNG.')
        w, h = struct.unpack('>II', data[16:24]); kind = 'png'
        at = 8
        while at < len(data):
            if at + 12 > len(data): fail('Invalid PNG.')
            n = struct.unpack('>I', data[at:at+4])[0]
            if n > LIMIT or at + n + 12 > len(data): fail('Invalid PNG.')
            chunk = data[at+4:at+8+n]
            if zlib.crc32(chunk) & 0xffffffff != struct.unpack('>I', data[at+8+n:at+12+n])[0]: fail('Invalid PNG.')
            at += n + 12
    elif data.startswith(b'\xff\xd8'):
        at = 2; w = h = 0; kind = 'jpg'; scan = False; saw_scan = False
        while at < len(data):
            if scan:
                at = data.find(b'\xff', at)
                if at < 0: fail('Invalid JPEG.')
            if data[at] != 255: fail('Invalid JPEG.')
            while at < len(data) and data[at] == 255: at += 1
            if at >= len(data): fail('Invalid JPEG.')
            marker = data[at]; at += 1
            if scan and (marker == 0 or 208 <= marker <= 215): continue
            scan = False
            if marker == 217:
                if not saw_scan: fail('Invalid JPEG.')
                data = data[:at]
                break
            if marker in (0, 216) or 208 <= marker <= 215: fail('Invalid JPEG.')
            if marker == 1: continue
            if at + 2 > len(data): fail('Invalid JPEG.')
            n = int.from_bytes(data[at:at+2], 'big')
            if n < 2 or at + n > len(data): fail('Invalid JPEG.')
            if marker in (192, 193, 194):
                if n < 8: fail('Invalid JPEG.')
                h, w = struct.unpack('>HH', data[at+3:at+7])
            if marker == 218:
                if n < 6 or not data[at+2] or n != 6 + 2 * data[at+2]: fail('Invalid JPEG.')
                scan = saw_scan = True
            at += n
        else: fail('Invalid JPEG.')
    else: fail('Invalid image format.')
    if not (0 < w <= 8192 and 0 < h <= 8192 and w * h <= 16777216): fail('Image dimensions exceed the safe limit.')
    if len(data) > LIMIT: fail('Image exceeds 2 MiB.')
    return {'kind': kind, 'base64': base64.b64encode(data).decode(), 'width': w, 'height': h}
class InertHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True); self.out = []; self.hidden = []
    def handle_starttag(self, tag, attrs):
        if self.hidden == ['head'] and tag not in ('base', 'basefont', 'bgsound', 'link', 'meta', 'title', 'noscript', 'noframes', 'script', 'style', 'template', 'head', 'html'):
            self.hidden.clear()
        if tag in ('script', 'style', 'iframe', 'object', 'template', 'svg', 'head', 'title', 'noscript', 'noframes'):
            self.hidden.append(tag)
        if not self.hidden and tag in ('p', 'br', 'div', 'li', 'h1', 'h2', 'h3', 'tr', 'section'): self.out.append('\n')
    def handle_endtag(self, tag):
        if tag == 'head' and self.hidden != ['head']: return
        if tag in self.hidden:
            self.hidden = self.hidden[:len(self.hidden)-1-self.hidden[::-1].index(tag)]
        if not self.hidden and tag in ('p', 'div', 'li', 'h1', 'h2', 'h3', 'tr', 'section'): self.out.append('\n')
    def handle_data(self, value):
        if self.hidden == ['head'] and value.strip(): self.hidden.clear()
        if not self.hidden: self.out.append(value)
def diagram_preview(root, nodes):
    import math
    width, height = 600, 400
    pixels = bytearray(b'\xff' * (width * height * 3))
    def nums(value):
        return [float(v) for v in re.findall(r'[-+]?(?:\d*\.?\d+)(?:[eE][-+]?\d+)?', value or '')]
    box = nums(root.attrib.get('viewBox', ''))
    if len(box) != 4:
        box = [0, 0, *(nums(root.attrib.get('width', '600'))[:1] or [600]), *(nums(root.attrib.get('height', '400'))[:1] or [400])]
    if not all(math.isfinite(v) and abs(v) <= 1e6 for v in box) or box[2] <= 0 or box[3] <= 0: fail('Invalid SVG dimensions.')
    scale = min((width-20)/box[2], (height-20)/box[3])
    def point(x, y):
        return (round((x-box[0])*scale+10), round((y-box[1])*scale+10))
    budget = [4000000]
    def paint(x, y, color):
        if 0 <= x < width and 0 <= y < height:
            at = (y*width+x)*3; pixels[at:at+3] = color
    def line(a, b, color):
        x, y = a; tx, ty = b
        dx, dy = abs(tx-x), -abs(ty-y); sx = 1 if x < tx else -1; sy = 1 if y < ty else -1; error = dx+dy
        budget[0] -= max(dx, -dy) + 1
        if budget[0] < 0: fail('SVG geometry exceeds the safe limit.')
        while True:
            paint(x, y, color)
            if (x, y) == (tx, ty): break
            twice = 2*error
            if twice >= dy: error += dy; x += sx
            if twice <= dx: error += dx; y += sy
    for node in nodes:
        tag = node.tag.rsplit('}', 1)[-1]
        def number(name, default=0):
            value = node.attrib.get(name, str(default))
            if not re.fullmatch(r'[-+]?(?:\d*\.?\d+)(?:[eE][-+]?\d+)?', value): return default
            value = float(value)
            return value if math.isfinite(value) and abs(value) <= 1e6 else default
        # Geometry-only thumbnail deliberately ignores CSS, transforms and all references.
        color = b'\x35\x65\x95'
        if tag == 'rect':
            a = point(number('x'), number('y')); b = point(number('x')+max(0, number('width')), number('y')+max(0, number('height')))
            for first, second in ((a, (b[0],a[1])), ((b[0],a[1]), b), (b, (a[0],b[1])), ((a[0],b[1]), a)): line(first, second, color)
        elif tag in ('circle', 'ellipse'):
            cx, cy = number('cx'), number('cy'); rx = max(0, number('r') if tag == 'circle' else number('rx')); ry = rx if tag == 'circle' else max(0, number('ry'))
            previous = point(cx+rx, cy)
            for step in range(1, 129):
                angle = step*math.tau/128; following = point(cx+rx*math.cos(angle), cy+ry*math.sin(angle)); line(previous, following, color); previous = following
        elif tag == 'line':
            line(point(number('x1'), number('y1')), point(number('x2'), number('y2')), color)
        elif tag in ('polyline', 'polygon'):
            values = nums(node.attrib.get('points', ''))
            if len(values) > 1000 or len(values) % 2 or any(not math.isfinite(v) or abs(v) > 1e6 for v in values): fail('Invalid SVG points.')
            points = [point(values[i], values[i+1]) for i in range(0, len(values), 2)]
            for a, b in zip(points, points[1:]): line(a, b, color)
            if tag == 'polygon' and points: line(points[-1], points[0], color)
    def chunk(kind, data):
        return struct.pack('>I', len(data))+kind+data+struct.pack('>I', zlib.crc32(kind+data) & 0xffffffff)
    scan = b''.join(b'\x00'+pixels[y*width*3:(y+1)*width*3] for y in range(height))
    data = b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))+chunk(b'IDAT', zlib.compress(scan))+chunk(b'IEND', b'')
    return base64.b64encode(data).decode()
def main():
    cwd, path, page = sys.argv[1:]
    names = parts(path)
    if not cwd.startswith('/') or re.search(r'[\x00-\x1f\x7f]', cwd): fail('Unsupported working folder.')
    if not os.path.samefile('.', cwd): fail('The selected working directory changed.')
    fd = os.open('.', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for folder in names[:-1]:
            next_fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd); fd = next_fd
        file_fd = os.open(names[-1], os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=fd)
        before = os.fstat(file_fd)
        if not stat.S_ISREG(before.st_mode):
            os.close(file_fd)
            fail('Only regular files can be previewed.')
        with os.fdopen(file_fd, 'rb') as source:
            if before.st_size > LIMIT: fail('Artifact exceeds 2 MiB.')
            data = source.read(LIMIT + 1)
            after = os.fstat(source.fileno())
            if len(data) > LIMIT: fail('Artifact exceeds 2 MiB.')
            if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns): fail('Artifact changed while reading. Open it again.')
    finally: os.close(fd)
    extension = names[-1].rsplit('.', 1)[-1].lower()
    if extension in ('png', 'jpg', 'jpeg'):
        result = image(data)
        if (extension == 'png') != (result['kind'] == 'png'): fail('Image extension does not match its format.')
    elif extension == 'pdf':
        if not page.isdecimal() or not 1 <= int(page) <= 1000 or not data.startswith(b'%PDF-'): fail('Invalid PDF or page. Choose 1 through 1000.')
        converter = next((p for p in ('/usr/bin/pdftoppm', '/opt/homebrew/bin/pdftoppm', '/usr/local/bin/pdftoppm') if os.path.isfile(p) and os.access(p, os.X_OK)), None)
        if not converter: fail('PDF preview needs pdftoppm installed on the selected machine.')
        def limits():
            resource.setrlimit(resource.RLIMIT_CPU, (8, 8))
            if sys.platform.startswith('linux'): resource.setrlimit(resource.RLIMIT_AS, (536870912, 536870912))
            resource.setrlimit(resource.RLIMIT_FSIZE, (LIMIT, LIMIT))
            resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
        with tempfile.TemporaryDirectory(prefix='omp-artifact-') as folder:
            document = os.path.join(folder, 'input.pdf'); output = os.path.join(folder, 'page')
            with open(document, 'wb') as dest: dest.write(data)
            # 800px RGB stays below 2 MiB even when PNG cannot compress a photo page.
            try:
                run = subprocess.run([converter, '-f', page, '-l', page, '-singlefile', '-scale-to', '800', '-png', document, output], cwd=folder,
                    env={'PATH': '/usr/bin:/bin', 'HOME': folder, 'TMPDIR': folder}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=12, preexec_fn=limits)
            except subprocess.TimeoutExpired:
                fail('PDF rendering exceeded 12 seconds. Try a simpler PDF or a different page.')
            if run.returncode != 0: fail('Cannot render PDF page ' + page + '. Check that the page exists and the PDF is not damaged or password-protected.')
            try:
                with open(output + '.png', 'rb') as rendered: result = image(rendered.read(LIMIT + 1))
            except FileNotFoundError:
                fail('PDF renderer produced no image. Check that the selected page exists.')
        result['page'] = int(page)
    elif extension in ('md', 'markdown', 'html', 'htm', 'svg'):
        if len(data) > 131072 or b'\x00' in data: fail('Text artifact is invalid or exceeds 128 KiB.')
        text = data.decode('utf-8', 'strict')
        result = {'kind': extension, 'source': text}
        if extension in ('html', 'htm'):
            parser = InertHTML(); parser.feed(text); result['text'] = ''.join(parser.out)
        elif extension == 'svg':
            if re.search(r'<!\s*(?:DOCTYPE|ENTITY)', text, re.I): fail('SVG entities and document types are disabled.')
            root = ET.fromstring(text)
            if root.tag.rsplit('}', 1)[-1] != 'svg': fail('Invalid SVG document.')
            diagram = []
            nodes = list(root.iter())
            if len(nodes) > 500: fail('SVG has too many elements.')
            for node in nodes:
                tag = node.tag.rsplit('}', 1)[-1]
                if tag in ('text', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path'):
                    attrs = ' '.join(k + '=' + node.attrib[k][:120] for k in ('x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'cx', 'cy', 'r', 'rx', 'ry', 'points', 'd') if k in node.attrib)
                    label = ''.join(node.itertext())[:500] if tag == 'text' else ''
                    diagram.append(tag + ' ' + attrs + (' | ' + label if label else ''))
            result['diagram'] = diagram
            result['raster'] = diagram_preview(root, nodes)
        else: result['text'] = text
    else: fail('Supported artifacts are PNG, JPEG, Markdown, HTML, SVG and PDF.')
    print(json.dumps(result))
try: main()
except Exception: fail('Artifact unavailable, unsafe, invalid or changed. Symlinks are not allowed.')
`;

export function initArtifacts() {
  const state = { active: true, key: null, current: null, request: null, artifact: null, error: '', source: false, line: 0,
    path: InputState.new({ placeholder: 'Project-relative artifact path, e.g. output/chart.png' }),
    page: InputState.new({ placeholder: 'PDF page', value: '1' }) };
  state.dispose = () => { state.request = null; state.path.release(); state.page.release(); };
  return state;
}

function sync(ui) {
  const state = ui.state, key = identity(ui.selected);
  state.current = ui;
  if (state.key !== key) {
    state.key = key; state.request = null; state.artifact = null; state.error = ''; state.line = 0; state.source = false;
    ui.clearPreview();
  }
  return state;
}

function picks(s) {
  const project = s?.snapshot?.project;
  if (!project || typeof project.tree !== 'string' || typeof project.prefix !== 'string'
    || (project.prefix && !pathOK(project.prefix))) return [];
  const prefix = project.prefix ? project.prefix + '/' : '', seen = new Set(), result = [], calls = s.snapshot.calls ?? [];
  for (let index = calls.length - 1; index >= 0; index--) {
    const call = calls[index];
    if (call.state !== 'ok' || !['write', 'edit'].includes(call.tool) || !Array.isArray(call.paths)
      || (call.project && (call.project.tree !== project.tree || (call.project.repo && call.project.repo !== project.repo)))) continue;
    for (const path of call.paths) {
      if (!pathOK(path) || secret(path) || !supported(path) || !path.startsWith(prefix)) continue;
      const relative = path.slice(prefix.length);
      if (!pathOK(relative) || seen.has(relative)) continue;
      seen.add(relative); result.push(relative);
      if (result.length === 12) return result;
    }
  }
  return result;
}

function open(ui, path, page, cx) {
  const state = sync(ui), s = ui.selected, key = state.key;
  if (!state.active || !valid(s) || state.request) return;
  if (!pathOK(path) || secret(path)) { state.error = 'Use a non-sensitive project-relative path without traversal.'; return; }
  if (!supported(path)) { state.error = 'Supported artifacts are PNG, JPEG, Markdown, HTML, SVG and PDF.'; return; }
  if (!/^\d{1,4}$/.test(page) || +page < 1 || +page > 1000) { state.error = 'Choose a PDF page from 1 through 1000.'; return; }
  const request = {}; state.request = request; state.artifact = null; state.error = ''; state.line = 0; state.source = false;
  ui.clearPreview();
  const current = () => state.active && state.request === request && state.key === key && identity(state.current?.selected) === key;
  cx.spawn(async cx => {
    try {
      const response = await exec('/usr/bin/python3', ['-I', '-c', READ, s.cwd, path, page], { on: s.machine ?? null, cwd: s.cwd, timeout: 20000 })
        .catch(() => { throw new Error('Artifact reader unavailable on the selected machine. /usr/bin/python3 is required.'); });
      if (!current()) return;
      if (response.code !== 0 || typeof response.stdout !== 'string' || response.stdout.length > 3000000) throw new Error('Artifact reader failed on the selected machine. Python 3 is required.');
      let result;
      try { result = JSON.parse(response.stdout); } catch { throw new Error('Invalid artifact response.'); }
      if (result?.error) throw new Error(clean(result.error).slice(0, 200));
      if (result?.kind === 'png' || result?.kind === 'jpg') {
        if (typeof result.base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.base64) || result.base64.length > Math.ceil(LIMIT / 3) * 4
          || !Number.isInteger(result.width) || !Number.isInteger(result.height) || result.width <= 0 || result.height <= 0
          || result.width > 8192 || result.height > 8192 || result.width * result.height > 16777216) throw new Error('Invalid or oversized image response.');
        const shown = await ui.preview(result.base64, result.kind);
        if (!current()) return;
        if (!shown) throw new Error('Image could not be displayed.');
      } else if (!['md', 'markdown', 'html', 'htm', 'svg'].includes(result?.kind) || typeof result.source !== 'string'
        || result.source.length > 131072 || (result.kind === 'svg' ? !Array.isArray(result.diagram) || result.diagram.length > 500 || result.diagram.some(row => typeof row !== 'string' || row.length > 2500) : typeof result.text !== 'string' || result.text.length > 131072)) throw new Error('Invalid text artifact response.');
      if (result.kind === 'svg') {
        if (typeof result.raster !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.raster) || result.raster.length > Math.ceil(LIMIT / 3) * 4) throw new Error('Invalid diagram response.');
        const shown = await ui.preview(result.raster, 'png');
        if (!current()) return;
        if (!shown) throw new Error('Diagram could not be displayed.');
      }
      delete result.base64;
      delete result.raster;
      state.artifact = { ...result, path }; state.error = '';
    } catch (error) { if (current()) { state.error = clean(error.message).slice(0, 250); ui.clearPreview(); } }
    finally { if (current()) { state.request = null; cx.notify(); } }
  });
}

export function artifacts(ui) {
  const state = sync(ui), s = ui.selected, key = state.key, { text, button, t } = ui;
  const alive = () => state.active && state.key === key && identity(state.current?.selected) === key;
  const rows = [text('Artifacts', t.accent), text('Read-only previews. Scripts and external links stay inactive.', t.muted)];
  if (!valid(s)) return [...rows, text('Select an OMP session with an absolute working folder.', t.working)];
  rows.push(text(`${s.machine ?? 'Local'} · ${clean(s.cwd)}`, t.muted), Input.new(state.path).w_full().h(32).px(8).bg(t.raised),
    h_flex().items_center().gap(8).children([text('PDF page', t.muted), Input.new(state.page).w(80).h(32).px(6).bg(t.raised),
      button('artifacts-open', state.request ? 'Loading…' : 'Open preview', cx => { if (alive()) open(state.current, state.path.value(), state.page.value(), cx); }),
      button('artifacts-clear', 'Clear preview', () => { if (!alive()) return; state.request = null; state.artifact = null; state.error = ''; ui.clearPreview(); })]));
  const recent = picks(s);
  if (!state.artifact) rows.push(text(recent.length ? 'Recently written in this checkout' : 'Enter a relative path to a PNG, JPEG, Markdown, HTML, SVG or PDF file.', t.dim));
  for (const [i, path] of recent.entries()) rows.push(button(`artifacts-pick-${i}`, clean(path), cx => {
    if (!alive()) return;
    state.path.set_value(path); state.page.set_value('1'); open(state.current, path, '1', cx);
  }));
  if (state.error) rows.push(text(state.error, t.working));
  const artifact = state.artifact;
  if (!artifact) return rows;
  rows.push(text(`${clean(artifact.path)}${artifact.page ? ` · PDF page ${artifact.page}` : ''} · snapshot, reopen to refresh`, t.accent));
  const image = ui.previewRow();
  if (image) rows.push(image);
  if (artifact.kind === 'png' || artifact.kind === 'jpg') {
    if (artifact.page) rows.push(h_flex().gap(8).children([
      button('artifacts-page-prev', 'Previous PDF page', cx => { if (alive()) { const page = String(Math.max(1, artifact.page - 1)); state.page.set_value(page); open(state.current, artifact.path, page, cx); } }),
      button('artifacts-page-next', 'Next PDF page', cx => { if (alive()) { const page = String(Math.min(1000, artifact.page + 1)); state.page.set_value(page); open(state.current, artifact.path, page, cx); } }),
    ]));
    return rows;
  }
  if (artifact.kind === 'svg') rows.push(text('Inert geometry thumbnail and element listing. Rectangles, ellipses, circles, lines and polygons are drawn. Text and paths are listed below. CSS, transforms, scripts and references are ignored.', t.muted));
  else if (artifact.kind === 'html' || artifact.kind === 'htm') rows.push(text('Inert HTML text. Styles, scripts, embedded content, images and link targets are omitted.', t.muted));
  else rows.push(text('Inert Markdown text. Links and images are not activated.', t.muted));
  rows.push(button('artifacts-source', state.source ? 'Show inert preview' : 'Show source text', () => { if (alive()) { state.source = !state.source; state.line = 0; } }));
  const content = clean(state.source ? artifact.source : artifact.kind === 'svg' ? artifact.diagram.join('\n') : artifact.text);
  const lines = content.split(/\r?\n/), pages = Math.max(1, Math.ceil(lines.length / 40));
  state.line = Math.min(state.line, pages - 1);
  rows.push(h_flex().gap(8).children([
    button('artifacts-prev', 'Previous lines', () => { if (alive()) state.line = Math.max(0, state.line - 1); }),
    text(`Text page ${state.line + 1}/${pages} · 40 lines, 1000 characters per line`, t.dim),
    button('artifacts-next', 'Next lines', () => { if (alive()) state.line = Math.min(pages - 1, state.line + 1); }),
  ]));
  for (const line of lines.slice(state.line * 40, (state.line + 1) * 40)) {
    const heading = !state.source && ['md', 'markdown'].includes(artifact.kind) && /^#{1,6} /.test(line);
    rows.push(div().w_full().whitespace_normal().text_size(heading ? 16 : 12).text_color(heading ? t.accent : t.foreground ?? t.muted).child(line.slice(0, 1000) || ' '));
  }
  return rows;
}

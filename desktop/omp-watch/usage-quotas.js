import { exec } from 'herdr';

const script = String.raw`
import json, math, os, re, shutil, signal, subprocess, threading

MAX_BYTES = 4 * 1024 * 1024
PROVIDERS = {'anthropic', 'openai', 'openai-codex', 'google', 'google-antigravity', 'google-gemini-cli', 'google-ai-ultra', 'github-copilot', 'cursor', 'zai', 'z-ai', 'kimi', 'minimax', 'mistral', 'groq', 'deepseek', 'xai', 'openrouter', 'ollama', 'amazon-bedrock'}
WORDS = set('quota allowance session weekly monthly daily hourly usage limit requests tokens credits spend balance premium standard pro plus max all models model opus sonnet haiku fable claude codex chat spark gpt gemini flash thinking fast slow rolling primary secondary short long term rate five hour seven day hours days week month minute minutes window total extra ai ultra plan free paid'.split())
def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and 0 <= value <= 9007199254740991

def name(value):
    if not isinstance(value, str) or not 0 < len(value) <= 80:
        return 'Quota'
    tokens = re.findall(r'[A-Za-z]+|[0-9]+(?:\.[0-9]+)*|[^A-Za-z0-9\s]', value)
    if any(t.lower() in WORDS or re.fullmatch(r'[hdmw]', t) for t in tokens) and all(t.lower() in WORDS or re.fullmatch(r'[0-9]{1,4}(?:\.[0-9]{1,2})*', t) or t in '-()./' or re.fullmatch(r'[hdmw]', t) for t in tokens):
        return value.strip() or 'Quota'
    return 'Quota'

def fraction(limit):
    a = limit.get('amount') or {}
    if number(a.get('usedFraction')): return a['usedFraction']
    cap = a.get('limit')
    if number(cap) and cap > 0 and number(a.get('used')): return a['used'] / cap
    if a.get('unit') == 'percent' and number(a.get('used')): return a['used'] / 100
    if number(a.get('remainingFraction')): return max(0, 1 - a['remainingFraction'])
    return None

def run():
    home = os.path.expanduser('~')
    binary = os.path.join(home, '.local', 'bin', 'omp')
    if not os.path.isfile(binary) or not os.access(binary, os.X_OK): binary = shutil.which('omp')
    if not binary: raise ValueError()
    process = subprocess.Popen([binary, 'usage', '--json', '--redact', '--no-extensions'], cwd=home, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    def stop():
        try: os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError: pass
    timer = threading.Timer(22, stop)
    timer.start()
    try:
        raw = process.stdout.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES: stop()
        code = process.wait()
    finally:
        timer.cancel()
        process.stdout.close()
    if code or len(raw) > MAX_BYTES: raise ValueError()
    data = json.loads(raw)
    if not isinstance(data, dict): raise ValueError()
    reports = data.get('reports', [])
    missing = data.get('accountsWithoutUsage', [])
    if not isinstance(reports, list) or not isinstance(missing, list) or len(reports) + len(missing) > 1000: raise ValueError()
    providers = {}
    for report in reports:
        provider = report['provider']
        limits = report['limits']
        if not isinstance(provider, str) or not isinstance(limits, list) or len(limits) > 256: raise ValueError()
        card = providers.setdefault(provider, {'accounts': 0, 'buckets': {}, 'fetchedAt': None})
        card['accounts'] += 1
        fetched = report.get('fetchedAt')
        if number(fetched): card['fetchedAt'] = max(card['fetchedAt'] or 0, fetched)
        unique, groups = [], set()
        for limit in limits:
            scope = limit.get('scope') or {}
            group = scope.get('sharedGroup')
            if group is not None:
                if group in groups: continue
                groups.add(group)
            unique.append(limit)
        for limit in unique:
            scope, window = limit.get('scope') or {}, limit.get('window') or {}
            used, reset = fraction(limit), window.get('resetsAt')
            binding = None
            if not (limit.get('status') == 'exhausted' or (used is not None and used >= 1)):
                for other in unique:
                    if other is limit or not (other.get('status') == 'exhausted' or (fraction(other) or 0) >= 1): continue
                    s, w = other.get('scope') or {}, other.get('window') or {}
                    if any(s.get(k) is not None and s.get(k) != scope.get(k) for k in ('modelId', 'tier')): continue
                    if not window or not w: continue
                    spans = number(w.get('durationMs')) and number(window.get('durationMs'))
                    same_or_shorter = w['durationMs'] <= window['durationMs'] if spans else w.get('id') == window.get('id')
                    if same_or_shorter: continue
                    if number(w.get('resetsAt')) and number(reset):
                        stranded = w['resetsAt'] >= reset
                    else: stranded = spans
                    if stranded and (binding is None or (w.get('resetsAt') or 0) > (binding.get('resetsAt') or 0)): binding = w
            if binding is not None:
                used, reset = 1, binding.get('resetsAt', reset)
            label = limit.get('label', '')
            tier = scope.get('tier')
            if isinstance(tier, str) and tier.lower() not in label.lower(): label += ' (' + tier + ')'
            key = ('shared', scope['sharedGroup']) if 'sharedGroup' in scope else ('bucket', label, window.get('id', scope.get('windowId', 'default')), limit.get('id'))
            if provider == 'google-ai-ultra': key = ('account', card['accounts'], key)
            tag = name(window.get('id', ''))
            if limit.get('id') in ('openai-codex:primary', 'openai-codex:secondary'):
                tag = limit['id'].split(':')[1]
            bucket = card['buckets'].setdefault(key, {'label': name(label), 'tag': tag, 'fractions': [], 'fullest': -1, 'resetsAt': None})
            if used is not None: bucket['fractions'].append(used)
            if (used if used is not None else -1) > bucket['fullest'] or bucket.get('seen') is None:
                bucket['seen'] = True
                bucket['fullest'] = used if used is not None else -1
                bucket['resetsAt'] = reset if number(reset) else None
    for account in missing:
        provider = account['provider']
        if not isinstance(provider, str): raise ValueError()
        providers.setdefault(provider, {'accounts': 0, 'buckets': {}, 'fetchedAt': None})['accounts'] += 1
    if len(providers) > 64: raise ValueError()
    output = []
    for provider, card in providers.items():
        if len(card['buckets']) > 64: raise ValueError()
        windows = []
        for bucket in card['buckets'].values():
            values = bucket['fractions']
            label = bucket['label']
            if bucket['tag'] != 'Quota' and any(b is not bucket and b['label'] == label for b in card['buckets'].values()):
                label = (label + ' (' + bucket['tag'] + ')')[:80]
            windows.append({'label': label, 'fraction': sum(values) / len(values) if values else None, 'resetsAt': bucket['resetsAt']})
        output.append({'provider': provider if provider in PROVIDERS else 'Other provider', 'accounts': card['accounts'], 'windows': windows, 'fetchedAt': card['fetchedAt']})
    return sorted(output, key=lambda c: (-max([w['fraction'] if w['fraction'] is not None else -1 for w in c['windows']] + [-1]), c['provider']))

try:
    print(json.dumps(run(), allow_nan=False, separators=(',', ':')))
except Exception:
    print('null')
`;

export async function readQuotas(machine) {
  try {
    const result = await exec('/usr/bin/python3', ['-I', '-c', script], { on: machine, timeout: 30000 });
    if (result.code !== 0 || typeof result.stdout !== 'string' || result.stdout.length > 600000) throw new Error();
    const cards = JSON.parse(result.stdout);
    const numeric = value => value === null || Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
    if (!Array.isArray(cards) || cards.length > 64 || cards.some(card =>
      !card || typeof card.provider !== 'string' || !/^[a-z-]{1,40}$|^Other provider$/.test(card.provider) ||
      !Number.isInteger(card.accounts) || card.accounts < 0 || card.accounts > 1000 || !numeric(card.fetchedAt) ||
      !Array.isArray(card.windows) || card.windows.length > 64 || card.windows.some(window =>
        !window || typeof window.label !== 'string' || window.label.length > 80 || /[\x00-\x1f\x7f]/.test(window.label) ||
        !numeric(window.fraction) || !numeric(window.resetsAt)))) throw new Error();
    return cards.map(card => ({
      provider: card.provider, accounts: card.accounts, fetchedAt: card.fetchedAt,
      windows: card.windows.map(window => ({ label: window.label, fraction: window.fraction, resetsAt: window.resetsAt })),
    }));
  } catch {
    throw new Error('Provider quotas unavailable');
  }
}

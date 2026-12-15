import { exec } from 'herdr';

const READ = String.raw`
import datetime, json, os, re, shutil, sqlite3, subprocess, sys, time
from pathlib import Path

def profile_name(value):
    value = (value or '').strip()
    if not value or value == 'default':
        return None
    if (not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}', value) or value in ('.', '..')
        or value.endswith('.') or re.match(r'^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$', value, re.I)):
        raise ValueError()
    return value

# Node path.join keeps an absolute second component beneath the first.
def node_join(base, *parts):
    return os.path.normpath(os.path.join(base, *(part.lstrip('/') for part in parts)))

def read():
    home = os.environ.get('HOME')
    if not home or not os.path.isabs(home):
        raise ValueError()
    os.chdir(home)
    profile = profile_name(os.environ.get('OMP_PROFILE', os.environ.get('PI_PROFILE')))
    base = node_join(home, os.environ.get('PI_CONFIG_DIR') or '.omp')
    root = node_join(base, 'profiles', profile) if profile else base
    agent = os.environ.get('PI_CODING_AGENT_DIR')
    try:
        legacy_profile = profile_name(os.environ.get('PI_PROFILE'))
    except ValueError:
        legacy_profile = None
    if legacy_profile and agent == node_join(base, 'profiles', legacy_profile, 'agent'):
        agent = None
    default_agent = not agent or os.path.abspath(agent) == node_join(root, 'agent')
    # Do not guess Bun's dotenv grammar or read a different root after the CLI loads it.
    agent_root = os.path.abspath(agent) if agent and not profile else node_join(root, 'agent')
    mode = '.env.' + (os.environ.get('NODE_ENV') or 'development')
    env_files = [node_join(home, name) for name in ('.env', '.env.local', mode, mode + '.local')]
    env_files += [node_join(root, '.env'), node_join(agent_root, '.env')]
    path_key = re.compile(r'^\s*(?:export\s+)?(?:HOME|TZ|(?:OMP|PI)_(?:PROFILE|CONFIG_DIR|CODING_AGENT_DIR)|XDG_(?:DATA|STATE|CACHE)_HOME)\s*=', re.M)
    for env_file in set(env_files):
        try:
            with open(env_file, 'r', encoding='utf-8') as source:
                content = source.read(65537)
        except FileNotFoundError:
            continue
        if len(content) > 65536 or path_key.search(content):
            raise ValueError()
    data_home = os.environ.get('XDG_DATA_HOME')
    if sys.platform in ('linux', 'darwin') and (profile or default_agent) and data_home:
        xdg = node_join(data_home, 'omp')
        if profile:
            xdg = node_join(xdg, 'profiles', profile)
        if os.path.exists(xdg):
            root = xdg

    binary = os.path.join(home, '.local', 'bin', 'omp')
    if not (os.path.isfile(binary) and os.access(binary, os.X_OK)):
        binary = shutil.which('omp')
    cached = True
    if binary:
        try:
            cached = subprocess.run([binary, 'stats', '--summary'], cwd=home,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                timeout=20).returncode != 0
        except (OSError, subprocess.TimeoutExpired):
            pass

    path = Path(os.path.abspath(os.path.join(root, 'stats.db')))
    with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2) as db:
        db.execute('PRAGMA query_only = ON')
        db.execute('PRAGMA temp_store = MEMORY')
        deadline = time.monotonic() + 5
        db.set_progress_handler(lambda: int(time.monotonic() > deadline), 10000)
        now = time.time()
        rows = db.execute("""
            SELECT date(timestamp / 1000, 'unixepoch', 'localtime') AS day,
                COALESCE(SUM(cost_total), 0), COUNT(*)
            FROM messages WHERE timestamp >= ?
            GROUP BY day ORDER BY day ASC LIMIT 374
        """, (now * 1000 - 371 * 24 * 60 * 60 * 1000,)).fetchall()
    return {'today': datetime.date.fromtimestamp(now).isoformat(),
        'days': [{'day': day, 'cost': cost, 'requests': requests} for day, cost, requests in rows],
        'cached': cached}

try:
    print(json.dumps(read(), allow_nan=False, separators=(',', ':')))
except Exception:
    sys.exit(1)
`;

const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

export async function readActivity(machine) {
  const unavailable = () => new Error('Native OMP activity unavailable on this host.');
  let result;
  try {
    result = await exec('/usr/bin/python3', ['-I', '-c', READ], { on: machine, timeout: 30000 });
  } catch {
    throw unavailable();
  }
  if (!result || result.code !== 0 || typeof result.stdout !== 'string' || result.stdout.length > 65536) throw unavailable();
  let data;
  try { data = JSON.parse(result.stdout); } catch { throw unavailable(); }
  if (!data || !date(data.today) || typeof data.cached !== 'boolean' || !Array.isArray(data.days)
    || data.days.length > 373) throw unavailable();
  let previous = '';
  const days = data.days.map(row => {
    if (!row || !date(row.day) || row.day <= previous || !Number.isFinite(row.cost) || row.cost < 0
      || !Number.isSafeInteger(row.requests) || row.requests < 0) throw unavailable();
    previous = row.day;
    return { day: row.day, cost: row.cost, requests: row.requests };
  });
  return { today: data.today, days, cached: data.cached };
}

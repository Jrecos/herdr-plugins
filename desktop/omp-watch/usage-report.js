import { exec } from 'herdr';

const maxBytes = 65536;
const script = `exec 2>/dev/null
cd "$HOME" || exit 1
export NO_COLOR=1 FORCE_COLOR=0 TERM=dumb LC_ALL=C
bin="$HOME/.local/bin/omp"
if [ ! -x "$bin" ]; then bin=$(command -v omp) || exit 1; fi
case "$1" in
  usage) set -- usage --redact --no-extensions ;;
  stats) set -- stats --summary ;;
  *) exit 1 ;;
esac
mode="$1"
("$bin" "$@"; printf '\\n\\036%d\\n' "$?") | head -c 65537 | awk -v mode="$mode" '
BEGIN { active = 0; status = -1; bytes = 0 }
{
  bytes += length($0) + 1
  if (bytes > 65536) { overflow = 1; next }
  if ($0 ~ /^\\036[0-9]+$/) { status = substr($0, 2) + 0; next }
  line = $0
  gsub(/\\033\\[[0-?]*[ -\\/]*[@-~]/, "", line)
  if (mode == "stats") {
    if (line == "Overall:" || line == "By Model (API-equivalent estimates):") active = 1
    else if (line ~ /^[^[:space:]]/) active = 0
    if (!active) next
  }
  report = report line "\\n"
}
END {
  if (overflow || status != 0 || report !~ /[^[:space:]]/) exit 1
  printf "%s", report
}'`;

export async function readUsage(machine, mode) {
  if ((machine !== null && (typeof machine !== 'string' || !machine.trim())) || !['usage', 'stats'].includes(mode)) {
    throw new Error('OMP report unavailable');
  }
  try {
    const { code, stdout } = await exec('sh', ['-c', script, 'omp-watch-report', mode], { on: machine, timeout: 15000 });
    if (code !== 0 || typeof stdout !== 'string' || stdout.length > maxBytes) throw new Error();
    const report = stdout
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b[P^_][\s\S]*?\x1b\\/g, '')
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/\x1b[ -/]*[@-~]/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
      .trimEnd();
    if (!report.trim()) throw new Error();
    return report;
  } catch {
    throw new Error('OMP report unavailable');
  }
}

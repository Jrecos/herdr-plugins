#!/usr/bin/env bash
# Tests herdr-core-bigput against a throwaway terminal on an explicitly named machine.
# Usage: tools/bigput/test-bigput.sh <machine> [wrapper]
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || -z $1 || $1 == -* ]]; then
  printf 'Usage: %s <machine> [wrapper]\n' "$0" >&2
  exit 2
fi
machine=$1
wrapper=${2:-$(cd "$(dirname "$0")" && pwd)/herdr-core-bigput}
core=${HERDR_CORE_REAL:-$HOME/.local/bin/herdr-core}
tmp=$(mktemp -d)
term=
pass=0 failed=0

finish() {
  [[ -z $term ]] || { "$core" kill "$term" >/dev/null 2>&1 || true; "$core" rm "$term" >/dev/null 2>&1 || true; }
  rm -rf "$tmp"
  echo "passed $pass, failed $failed"
}
trap finish EXIT

check() {
  if "${@:2}"; then pass=$((pass + 1)); echo "ok   $1"; else failed=$((failed + 1)); echo "FAIL $1"; fi
}
remote() { "$core" exec --on "$machine" -- "$@"; }
files() { remote sh -c 'ls "$1" 2>/dev/null' sh "$dir"; }
same() { [[ $(shasum -a 256 <"$1" | cut -d' ' -f1) == $(remote sha256sum "$2" | cut -d' ' -f1) ]]; }

term=$("$core" run --bg --json --on "$machine" -- sleep 900 | plutil -extract address raw -o - -)
head -c $((8 << 20)) /dev/urandom >"$tmp/edge.mov"
out=$("$wrapper" put --json "$term" "$tmp/edge.mov")
path=$(plutil -extract path raw -o - - <<<"$out")
dir=$(dirname "$path")
check "8 MiB passes through to put" same "$tmp/edge.mov" "$path"

head -c $((20 << 20 | 12345)) /dev/urandom >"$tmp/clip test.mp4"
out=$("$wrapper" put --json "$term" "$tmp/clip test.mp4")
path=$(plutil -extract path raw -o - - <<<"$out")
check "20 MiB + 12345 B arrives byte-identical" same "$tmp/clip test.mp4" "$path"
check "reply bytes is the full size" test "$(plutil -extract bytes raw -o - - <<<"$out")" -eq $((20 << 20 | 12345))

printf '#!/usr/bin/env bash\n[[ " $* " == *" --stdin "* ]] && exit 7\nexec %q "$@"\n' "$core" >"$tmp/failing-core"
chmod +x "$tmp/failing-core"
before=$(files)
status=0
out=$(HERDR_CORE_REAL=$tmp/failing-core "$wrapper" put --json "$term" "$tmp/clip test.mp4" 2>/dev/null) || status=$?
check "failed append exits 5 with empty stdout" test "$status:$out" = "5:"
check "failed append leaves no partial file" test "$(files)" = "$before"

head -c $((60 << 20)) /dev/urandom >"$tmp/long.mov"
"$wrapper" put --json "$term" "$tmp/long.mov" >/dev/null 2>&1 &
copy=$!
for _ in $(seq 50); do files | grep -q '^long.mov$' && break; sleep 0.2; done
kill -TERM "$copy"
wait "$copy" || true
check "TERM mid-copy leaves no partial file" test "$(files)" = "$before"

out=$("$wrapper" --version)
check "other calls reach the real core" test "${out%% *}" = hc

((failed == 0))

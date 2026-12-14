[~/herdr](../../README.md) / `tools` / `bigput`

# Bigput

Wrap `herdr-core` on macOS to transfer files larger than its 8 MiB inline `put` limit. This is a core-command wrapper, not a desktop mod or a server plugin.

```mermaid
flowchart LR
  A[Core command] --> B{Remote file over 8 MiB?}
  B -->|No| C[Run the original core]
  B -->|Matching put| D[Put first 6 MiB]
  D --> E[Append remaining chunks]
  E --> F{Byte count matches?}
  F -->|Yes| G[Return full size]
  F -->|No| H[Attempt partial file cleanup]
```

## Before you install

Use macOS with Bash, `plutil`, BSD `stat`, `head`, `dd`, and `cp`. The real `herdr-core` defaults to `$HOME/.local/bin/herdr-core`. Set `HERDR_CORE_REAL` to its absolute path if yours is elsewhere. Never point that variable at this wrapper.

The remote machine needs a working Herdr connection and `sh`, `cat`, `wc`, and `rm`. No remote installation is required. This wrapper depends on the core's current `put --json`, `exec --stdin`, and JSON reply contracts. Recheck compatibility after Herdr updates.

## Install from the repository root

The subshell refuses to replace any existing destination, including a symlink.

```sh
(
	set -eu
	dest="$HOME/.local/bin/herdr-core-bigput"
	mkdir -p "$(dirname "$dest")"
	if [ -e "$dest" ] || [ -L "$dest" ]; then
		printf 'Destination already exists: %s\n' "$dest" >&2
		exit 1
	fi
	cp tools/bigput/herdr-core-bigput "$dest"
	chmod +x "$dest"
)
```

Back up `~/.config/herdr-app/settings.json`. Set its `core` field to the absolute path of the installed wrapper. Preserve other settings. Quit and reopen Herdr.app. Do not replace or rename the real core.

For command-line use, no app configuration is needed:

```sh
"$HOME/.local/bin/herdr-core-bigput" put --json relay/sample ./sample.mov
```

Replace `relay/sample` with an existing remote terminal address. This command transfers a real file.

## Transfer behavior

The wrapper intercepts only four arguments matching `put --json <machine>/<terminal> <existing-file>`, and only when the file exceeds 8 MiB. All other calls execute the real core unchanged.

For a large file, the wrapper attempts a local copy-on-write clone. If cloning fails, it reads the original. The clone and the first chunk use separate temporary directories, so filenames such as `src` cannot overwrite the clone. It preserves the original basename when it puts the first 6 MiB, appends chunks of up to 6 MiB with `exec --stdin`, then compares the remote byte count with the original size. On success, it emits the first put's JSON reply with `bytes` updated to the full size.

On failure or a handled signal, it attempts to remove the remote partial file and removes its local temporary directory. A failed append exits 5. Interrupt exits 130. TERM and HUP exit 143. A failure in the initial core call retains that call's exit status. Cleanup cannot guarantee removal if the remote machine is unreachable or the process is killed without a handled signal.

There is no progress display or checksum in the wrapper. The byte-count check does not detect same-size corruption. If cloning fails, keep the original file unchanged throughout the transfer. Each append has a 600-second timeout. The wrapper does not retry or resume.

## Run the local regression test

On macOS with Python 3, run this from the repository root:

```sh
python3 tools/bigput/test-local.py
```

The test uses a local core substitute and temporary files. It requires a filesystem that supports `cp -c`. It checks cloned uploads named `src`, `SRC`, `sRc`, and other basenames for byte identity, basename preservation, and cleanup after success or append failure. It does not connect to Herdr.

## Run the optional remote test

The test requires an explicit machine argument. It creates a temporary remote terminal, transfers random files, injects an append failure, and interrupts a transfer. It attempts to kill and remove that terminal on exit. It does not explicitly delete successful uploads. Allow about 28 MiB for those two files and additional space for the interrupted transfer. Use a disposable machine and connection.

Bash can defer TERM or HUP handling until the current foreground chunk finishes. An append can wait up to 600 seconds.

The local test needs `shasum`, `plutil`, and the wrapper's prerequisites. The remote machine additionally needs `sha256sum`, `ls`, and `sleep`. `HERDR_CORE_REAL` selects the real core for both scripts. The test derives the remote file directory from the first `put` reply instead of assuming a profile or state path.

From the repository root, with `relay` replaced by your chosen registered machine:

```sh
bash tools/bigput/test-bigput.sh relay
# Optional second argument selects another wrapper executable.
```

The test compares hashes for an 8 MiB file and a 20 MiB plus 12,345-byte file with a space in its name. It also checks the full-size reply, cleanup after append failure and TERM, and `--version` pass-through. A successful run ends with `failed 0` and exits zero. Early command failures also exit nonzero.

For a local syntax check without any connection:

```sh
bash -n tools/bigput/herdr-core-bigput
bash -n tools/bigput/test-bigput.sh
```

## Remove

Restore the previous `core` setting and restart Herdr.app first. Then delete only the wrapper path installed by this guide. The real core and remote installations are unchanged. Review any leftover partial files after failed transfers before removing them.

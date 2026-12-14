[~/herdr](../../README.md) / `tools` / `files-pane`

# Files Pane

Open a file viewer or editor beside an OMP conversation in classic terminal Herdr. These are OMP slash commands, not Herdr.app mods.
They run local commands without a model turn.

## Requirements

Run OMP inside the target Herdr pane on macOS or Linux. Install dependencies on that same machine.

- Classic Herdr. The command contracts were checked against [v0.9.0](https://github.com/herdrdev/herdr/tree/v0.9.0).
- OMP with the `@oh-my-pi/pi-coding-agent` extension API and support for `~/.omp/agent/extensions/*.ts`.
- Bash, `sh`, and the executables for the commands you use on `PATH`.
- `/files` requires [herdr-file-viewer](https://github.com/smarzban/herdr-file-viewer), its built viewer binary, and this package's `hfiles` launcher.
- `/editor` requires [herdr-fresh](https://github.com/rvalledorjr/herdr-fresh), Fresh, and the launchers' `jq` dependency.
- `/nvim` requires Neovim on OMP's `PATH`. It does not require a Neovim Herdr plugin.

Only install the upstream plugins for commands you intend to use. Their source is not bundled here.
The upstream contracts checked for this package are file-viewer `1.16.0` at `647f0323` and Fresh `0.1.1` at `458e8240`.
Consult those projects for build dependencies and installation. Their installers can download or build software.

## Install

From this repository root, copy the extension and launcher without replacing existing files.
The subshell stops if either destination exists, including a symlink.

```sh
(
	set -eu
	bin="$HOME/.local/bin/hfiles"
	ext="$HOME/.omp/agent/extensions/files-pane.ts"
	for path in "$bin" "$ext"; do
		if [ -e "$path" ] || [ -L "$path" ]; then
			printf 'Already exists: %s\n' "$path" >&2
			exit 1
		fi
	done
	mkdir -p "$(dirname "$bin")" "$(dirname "$ext")"
	cp -n tools/files-pane/hfiles "$bin"
	chmod +x "$bin"
	cp -n tools/files-pane/files-pane.ts "$ext"
)
```

Ensure `$HOME/.local/bin` is on OMP's `PATH`, then restart OMP to load the extension.
`HERDR_BIN_PATH` can select a different Herdr executable. Otherwise both files use `herdr` from `PATH`.
Do not copy the extension into Herdr's plugin directory. It is not a Herdr manifest plugin.

## Use

Inside OMP in the target workspace:

```text
/files
/files src/sample.ts
/files src/sample.ts:12-20
/editor
/editor src/sample.ts:12
/nvim
/nvim src/sample.ts:12
```

- `/files` without a target invokes the upstream viewer toggle. It opens, focuses, or closes the viewer according to upstream state.
- `/files` with a target opens a new right-hand split. It passes the whole target through `HERDR_FILE_VIEWER_OPEN`, not a shell command.
- `/editor` finds `herdr-fresh` through `herdr plugin list --json`, then runs the installed `open-fresh.sh` or `open-file-in-fresh.sh` launcher. Fresh reuses its per-workspace editor session.
- `/nvim` resolves `nvim` through `PATH`, opens a focused right-hand split in OMP's working directory, and runs Neovim there. Every call opens a new pane.

You can also run `hfiles src/sample.ts:12` directly from a Herdr pane.
Pass the entire target as one argument when you use the shell. In OMP, the extension treats the whole text after the command as the target.

## Limits

`/files` is read-only. Fresh and Neovim can edit files.
Fresh owns its target syntax. Neovim accepts `file:line` here. A range suffix is accepted but only its starting line is used.
Neovim targets and executable paths are shell-quoted before `pane run`. No target text is evaluated as shell syntax.
These commands depend on Herdr pane context. They do not select a remote host or transfer files.
The viewer launcher deliberately omits `--cwd` because classic Herdr resolves relative plugin commands against that directory.
The Fresh command calls installed launcher scripts because the classic action CLI does not forward target arguments.
Future upstream releases can change those script names or behavior.
If an editor fails after splitting, the new pane can remain open. Close it through Herdr's normal controls.

## Remove

Remove only the copies you installed:

```sh
rm "$HOME/.local/bin/hfiles" "$HOME/.omp/agent/extensions/files-pane.ts"
```

Restart OMP. Existing editor and viewer panes remain open. Close them through Herdr.
Upstream plugins and their data remain installed. Use their own removal instructions if you no longer need them.

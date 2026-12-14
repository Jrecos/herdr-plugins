[~/herdr](../../README.md) / `desktop` / `omp-watch`

# OMP Watch

Watch OMP sessions and their in-process workers in a Herdr.app dialog. The desktop mod reads version 1 JSON snapshots from the companion OMP extension. It does not send answers, edit plans, or approve work.

![Example of a parent waiting for input after both workers finished](../../assets/inspector.png)

## Prerequisites

- Herdr.app with desktop mods, `mod.open`, terminal labels, and host-aware `readTextFile` support.
- OMP with `ctx.agent`, session lifecycle events, usage statistics, and the approval and plan-review events used by `extension/herdr-watch.js`. Other agents do not publish this feed.
- `hc` on each machine that runs OMP. The extension prefers `~/.local/bin/hc`, then uses `hc` on the OMP process's `PATH` if that file is absent.
- Herdr-managed terminals with `HC_TERMINAL_ID` set. The extension stays inactive outside those terminals.
- Bun to run the included tests. Herdr.app supplies `gpui-kit`, `gpui-base`, and `herdr` at runtime. Do not install those as npm dependencies.

## Install from the repository root

These commands refuse to replace an existing mod directory or extension. Move an existing installation aside before you continue.

```sh
(
	set -eu
	mod="$HOME/.config/herdr-app/mods/omp-watch"
	ext="$HOME/.omp/agent/extensions/herdr-watch.js"
	if [ -e "$mod" ] || [ -L "$mod" ]; then
		printf 'Already installed: %s\n' "$mod" >&2
		exit 1
	fi
	if [ -e "$ext" ] || [ -L "$ext" ]; then
		printf 'Already installed: %s\n' "$ext" >&2
		exit 1
	fi
	mkdir -p "$(dirname "$mod")" "$(dirname "$ext")"
	mkdir "$mod"
	cp -n desktop/omp-watch/mod.json desktop/omp-watch/*.js "$mod/"
	cp -n desktop/omp-watch/extension/herdr-watch.js "$ext"
)
```

Install the extension on **each machine that runs OMP**, not just the desktop. On a remote machine with this repository checked out, run this block from its repository root.

```sh
(
	set -eu
	ext="$HOME/.omp/agent/extensions/herdr-watch.js"
	if [ -e "$ext" ] || [ -L "$ext" ]; then
		printf 'Already installed: %s\n' "$ext" >&2
		exit 1
	fi
	mkdir -p "$(dirname "$ext")"
	cp -n desktop/omp-watch/extension/herdr-watch.js "$ext"
)
```

Start a new OMP process inside a Herdr terminal after installation. Restart existing processes when you're ready to load the extension. Earlier turns are not reconstructed.

## Open and use

Open the mod directly. No layout or sidebar mod is required.

```sh
herdr-app do mod.open --name omp-watch
```

If your Herdr CLI is not on `PATH`, use your installation's Herdr executable instead. The optional `agents-plus` mod can provide a sidebar entry point. Install it separately only if you want that integration.

- **Progress** shows session status, the latest activity, worker counts, and reported todo progress.
- **Inbox** groups blocked workers by terminal, longest wait first. A plan review and an outstanding approval can appear together. If OMP restores a review without its original timestamp, the panel uses Herdr's status time when available. Open the terminal to answer there.
- **Inspector** shows worker ancestry, current tools, intent, usage, and recent activity. Internal workers share their owning OMP terminal.
- **Timeline** filters retained events by worker. Bars show the latest turn, not CPU time.
- **Usage** sorts estimated own-worker costs or peak context use. Amounts are estimates, not billing records.
- **Plans** lists reported pending plan reviews and explains terminal annotation controls. **Open review terminal** opens the actual session. Review and confirm actions there.

Use the session selector to switch feeds. A local terminal such as `t1` and a remote terminal such as `relay/t1` are separate sources. If the chosen terminal closes, the selection falls back to a live feed. **Close** dismisses the dialog.

### Rehearse a handoff

In a disposable workspace, ask OMP to run two short checks and then ask you to choose between **Preview** and **Stable**. Open **Inbox** while the question is pending. Select **Open to answer**, read the current question and choose your answer there. If the question has already closed, nothing gets submitted.

For a pending plan, use **Plans → Open review terminal**. In OMP's [plan review](https://omp.sh/docs/plan), press `Tab` to focus the contents or document, move to a section or line, then press `a` to annotate or `e` to edit. Look for **Refine plan** before confirming. An approval action can start implementation.

![Worker bars aligned by time for the Orbit rehearsal](../../assets/timeline.png)

## Feed boundaries and privacy

The extension writes snapshots to `~/.cache/herdr-omp/` on the machine that runs OMP. Each OMP process uses one snapshot file for its lifetime. Switching sessions replaces the file's content with the new session's state and publishes the same path again, so a slow `hc` cannot leave the label pointing at an obsolete file. It publishes the path in the terminal's `omp.watch` label through `hc label`. Writes use a temporary file and rename. New files use mode `0600`, and newly created cache directories use mode `0700`.

The reader accepts local paths only under the desktop user's home. Remote paths must be under `/home/<user>/.cache/herdr-omp/` or `/Users/<user>/.cache/herdr-omp/`. A remote username starts with an ASCII letter, digit, or underscore, followed by those characters, dots, or hyphens. Other home layouts, nested paths, mismatched terminal IDs, and malformed UUID filenames are rejected. Path checks do not resolve symlinks. Use trusted hosts and user-owned cache directories.

Snapshots retain at most 128 worker summaries and 300 events. Completed child summaries can be evicted. At capacity, a new worker is omitted if no completed child can be removed. The `truncated` flag marks omitted history. The extension refreshes idle snapshots every 30 seconds and batches event writes for 300 milliseconds. A new turn clears the calls left over from an interrupted one.

The visible dialog polls every two seconds. It checks idle or completed terminals every six seconds if the last snapshot shows no active workers or pending review. A change in Herdr status or snapshot path triggers a read on the next tick. Feeds with more than 90 seconds of clock skew or age are discarded. Keep host clocks synchronized.

Intent, todo text, event labels, model names, session identifiers, and plan titles can contain project details. Text summaries are limited to 120 characters. The extension does not copy the plan body. Do not publish cache files. Normal shutdown removes the current snapshot but leaves the terminal label. A crash can leave the file too.

## Troubleshoot and check

Run the isolated behavior tests from the repository root.

```sh
bun desktop/omp-watch/test-watch.mjs
bun desktop/omp-watch/test-refresh.mjs
```

With Herdr.app installed, check the installed mod.

```sh
herdr-app check "$HOME/.config/herdr-app/mods/omp-watch"
```

For **No OMP feed**, inspect the target terminal's labels with `hc get t1 --json`. Replace `t1` with its actual address. Check `HC_TERMINAL_ID`, extension loading, and `hc` availability in the OMP process environment. A present but non-executable `~/.local/bin/hc` reports an error rather than falling back to `PATH`.

For **Snapshot missing** or **Cannot read OMP snapshot**, first check whether OMP exited back to a shell. The old label can still point to a deleted file. A new OMP process with the extension replaces it. A worker first seen through a tool call can appear before usage is available. If OMP is running, check file permissions and the remote host connection. For **Stale OMP feed**, check the OMP process and both clocks. Terminals without compatible snapshots retain basic Herdr status but lack worker details.

## Remove

Close the panel. Move `~/.omp/agent/extensions/herdr-watch.js` and `~/.config/herdr-app/mods/omp-watch/` outside their discovery folders. Check the folder for personal changes before deleting it. This does not remove cached snapshots.

Remove the extension on each remote machine too. Close or restart OMP sessions that already loaded it. Inspect `~/.cache/herdr-omp/` on each host and remove obsolete snapshots separately if needed.

## License

OMP watch is original work distributed under the repository's Apache-2.0 license. It integrates with Herdr.app but is not derived from a Herdr.app mod.

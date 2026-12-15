[~/herdr](../../README.md) / `desktop` / `omp-watch`

# OMP Watch

Track OMP sessions and workers, launch independent agents and prepare handoffs in a Herdr.app dialog. The desktop mod reads version 1 JSON snapshots from the companion OMP extension. Only **Spawn** starts new agents. Watch never approves plans or answers prompts for you.

![Example of a parent waiting for input after both workers finished](../../assets/inspector.png)

## Prerequisites

- Herdr.app with desktop mods, `mod.open`, terminal labels, `machines`, and host-aware `readTextFile` and `exec` support.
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
- **Usage** opens an overview modeled on OMP `/usage`. Pick a machine to see its provider limits and recorded activity, even without a running agent. **Refresh** checks that machine again. A shared subscription can appear on several machines, so Watch never adds their quotas together.
  - **Overview** shows the tightest reported quota, provider windows and resets. The 53-week calendar uses the machine’s local dates and OMP’s `stats.db`. Fuller blocks mean more estimated cost, or more requests if no activity is priced. The busiest day uses the same measure. **Stored totals only** means OMP could not sync new activity.
  - **Details** displays `omp usage --redact --no-extensions`, including account and capacity details OMP reports. Redaction can leave recognizable prefixes. Check before sharing.
  - **Stats** shows the overall and model sections of `omp stats --summary`, not folder names. API-equivalent costs are estimates, not invoices.
  - **Sessions** returns to live worker details across the visible sessions. Only this view needs the Watch feed.
  - Install OMP on the selected machine. Watch prefers `~/.local/bin/omp`, then tries `PATH`. Overview also requires `/usr/bin/python3` with SQLite. OMP can contact providers and update its own stats when a report opens. Watch reads the host command environment, not the running terminal’s profile. Extension-only providers and session-only credits may differ from interactive `/usage`.
- **Plans** lists reported pending plan reviews and explains terminal annotation controls. **Open review terminal** opens the actual session. Review and confirm actions there.

Use the session selector to switch feeds. A local terminal such as `t1` and a remote terminal such as `relay/t1` are separate sources. If the chosen terminal closes, the selection falls back to a live feed. **Close** dismisses the dialog.

### Coordinate work across sessions

**Board** groups workers into Waiting, Working, Review and Done. Switch between all sessions and the selected session. Board reads OMP's committed todo updates, not a separate task file. It does not move tasks or mark them complete. Watch 1.2.0 retains up to 32 task titles per worker, with active tasks before pending and completed tasks. Progress counts cover the full list. A session that hasn't reported a todo update has no task list to reconstruct.

**Spawn** starts independent OMP agents on the selected terminal's machine. Use a trusted Git repository with an existing commit. Git needs permission to create branches and sibling directories. The target OMP must support `--goal` and `--thinking`. The Watch extension uses `hc` on that machine to label each new terminal.

1. Select a source session and choose **Set up group**. Pick **Build + review** for implementation and an independent review of the baseline, or **Investigate** for three separate analyses.
2. Enter a goal. Leave the model blank for the target's default or enter `provider/model`. Choose the reasoning effort.
3. Choose **Preview group**. Check the machine, project, commit, model, roles and worktree paths. Only the committed tree is shared. The reviewer does **not** see the builder's uncommitted changes.
4. Launch only if the preview matches your intent. Each role starts working immediately in its own branch and worktree. Model charges can apply. Instructions to a role do not enforce read-only access.

You can switch to Board while the group starts. Switching tabs does not cancel the launch or redirect the remaining agents to another project.

Keep secrets out of goals. They travel in command arguments and can appear in process listings. If a launch stops partway, check the listed worktrees and `hc ls --all` before trying again. Watch does not merge, push, delete worktrees or automatically retry a failed launch. Use `git worktree list` to locate the checkouts.

**Handoff** prepares a brief for a different OMP session. Select **Start clean handoff** to discard the previous draft and choose a receiver. Enter a summary and next action. Add decisions and paths as needed. Review the exact text, including unfinished tasks, before copying. File basenames are opt-in hints, not verified paths. Cross-machine handoffs do not copy files or grant access to a repository.

**Copy & open target** checks both sessions again before replacing the system clipboard and opening the receiving terminal. If either session has changed, review a new preview. Check the destination and its current prompt before you paste. You decide whether to submit. Other apps may read the clipboard.

### Investigate a running session

| View | What to look for |
| --- | --- |
| Radar | Three failures of the same tool in ten minutes without a successful retry, a tool running for two minutes, or three minutes of silence in a working turn. These are clues, not proof of a hang. Read the evidence before interrupting anything. |
| Cards | Open a session to see tool names, workers, durations and outcomes. Expand a call to inspect its details. The extension keeps up to 100 calls. |
| Resources | Sort by CPU or resident memory. One fully used core is 100%. The first sample has no CPU interval. Internal workers share the OMP process. External commands and child processes are excluded. |
| Fleet | Compare the versions loaded by each session with the default installation. Check feed age and availability before trusting the other tabs. Older feeds can count toward coverage without reporting versions, resources or tool durations. |

Fleet covers terminals visible to Herdr.app, not a separate Classic server. While you view Fleet, Watch checks each ready machine at most once a minute per open dialog under normal operation. It runs `omp --version` with `~/.local/bin/omp` preferred over `PATH` and reads the version marker from `~/.omp/agent/extensions/herdr-watch.js`. Custom installations can differ. Unknown is not evidence of a mismatch. After updating an extension, save your work and restart OMP when convenient. `/reload-plugins` does not replace running extension hooks.

Radar shows at most one signal per worker. A snapshot heartbeat does not count as work. A long model response or a slow test suite can look quiet. For user approvals check **Inbox** instead.

### Rehearse a handoff

In a disposable workspace, ask OMP to run two short checks and then ask you to choose between **Preview** and **Stable**. Open **Inbox** while the question is pending. Select **Open to answer**, read the current question and choose your answer there. If the question has already closed, nothing gets submitted.

For a pending plan, use **Plans → Open review terminal**. In OMP's [plan review](https://omp.sh/docs/plan), press `Tab` to focus the contents or document, move to a section or line, then press `a` to annotate or `e` to edit. Look for **Refine plan** before confirming. An approval action can start implementation.

![Worker bars aligned by time for the Orbit rehearsal](../../assets/timeline.png)

## Preview work and draft feedback

Select the session first. Opening the session picker, changing tabs, or closing the dialog clears the current draft and preview. Copy anything you want to keep first. Use the 1.4.0 companion for browser activity from OMP's `eval` tool.

### Inspect an artifact

Open **Artifacts**. Enter a file path relative to the selected terminal's working folder, such as `output/chart.png`. Choose **Open preview**. You can also choose a recent successful OMP write or edit from the same checkout. These are file paths, not copies of earlier versions. Reopen the file to see changes.

The selected machine needs `/usr/bin/python3`. Use regular files in trusted folders. Watch rejects traversal, symlinks below the working folder, and some sensitive filenames. These checks cannot detect every secret.

| File | Preview |
| --- | --- |
| PNG or JPEG | Raster image up to 2 MiB. |
| PDF | One page at a time. Install `pdftoppm` from Poppler on the selected machine. Watch scales the longer edge to 800 pixels so photo previews fit the 2 MiB limit. |
| Markdown or HTML | Inert text or source up to 128 KiB. For a rendered web page, use Browser with a trusted development server. |
| SVG | Basic shapes and an element list, up to 128 KiB and 500 elements. The thumbnail skips CSS, transforms, and references. |

### Capture a development page

1. Start the development server on the machine running OMP. Install Google Chrome in Applications on macOS or Chromium on Linux. Capture uses `/usr/bin/python3` on that machine.
2. Open **Browser**. Check the host and enter a trusted address such as `http://127.0.0.1:3000/`. Use `http` or `https`, an explicit port, and `localhost`, `127.0.0.1`, or `[::1]`. Keep secrets out of the URL. It appears in process arguments.
3. Choose **Confirm trusted URL on this host**, then **Capture screenshot**. Each capture runs scripts in a new browser profile. Pages can make network requests and redirect. Inspect the screenshot for browser errors.
4. Choose **Refresh screenshot** to see changes. For a local session, **Open confirmed URL in desktop browser** opens the interactive page in your usual browser. Remote sessions omit that action because your desktop's loopback address points to a different machine.

Herdr mods cannot embed a web view. The screenshot does not mirror an agent's browser or share its login. The activity list uses retained tool names and a flag for `eval` code that mentions `browser.`. This can miss calls through aliases or count mentions in strings. The flag adds no code or URL to the snapshot.

### Dictate on your Mac

1. Enable Dictation under **System Settings > Keyboard**. Check the privacy settings for your language. macOS handles the microphone, even when you select a VM.
2. Open **Voice**, choose **Focus dictation draft**, and use your Dictation shortcut. Stop Dictation and edit the draft. To read terminal output instead, select **Replace draft with latest visible terminal output**. This requires an attached terminal view and can include prompts and tool output.
3. Remove private information. Choose **Review current text**. The limit is 1,200 characters. Each edit cancels the review.
4. Choose **Copy reviewed text & peek selected OMP**. Check the destination and paste manually. Watch never presses Enter. Other apps can read the clipboard.

If Watch temporarily loses the feed for the same live terminal, the draft stays in the open Voice tab. Review it again after the feed recovers. A different session, machine, working folder, or feed clears the draft.

**Speak reviewed text locally** uses `/usr/bin/python3` and `/usr/bin/say` on your Mac. The clip stops after 12 seconds. Use **Stop local playback** to end it sooner. Voice uses a private temporary folder for playback. A crash can leave a copy of the text in `omp-watch-voice-*` in the system temporary directory.

### Image storage

Watch transfers up to 2 MiB per raster preview. Decoding uses `python3` on the desktop with `sips` on macOS or Pillow on Linux. Watch accepts up to 8,192 pixels on either side and 16,777,216 pixels in total. A 4,096 × 4,096 image fits both limits. Watch discards any bytes after the JPEG end marker before transfer. It stages files in private `watch-preview.*` directories under the Herdr app folder. Cleanup is best effort. A crash or interrupted transfer can leave files there.

## Review parallel work

Use Watch 1.3.0 or later on each OMP host. Start a fresh session inside the Git checkout. Older snapshots still drive the original views, but they lack the file evidence and preview flag.

**Diffs** reads Git on the selected terminal's machine. In a trusted checkout, click **Enable checkout status**. Watch polls the selected folder, excluding submodules. Choose **Staged diff** or **Working diff** on a tracked file. Reopen the patch to refresh its contents. Untracked files and renames show metadata only. **Stop and clear** ends polling.

Diffs skips system and global Git configuration files, including global filter definitions. Results can differ from your shell. Repository-defined content filters disable inspection. A worker listed beside a file means Watch saw a successful `edit` or `write` for that path. It cannot tell which lines belong to that worker. Shell edits, external editors and earlier changes may also appear in Git.

**Conflicts** compares recent tool activity. For example, two workers writing `src/routes.js` in one checkout can overwrite each other. In linked worktrees, the same path is a reason to compare patches before merging. Neither signal proves a merge conflict. Separate clones and machines do not share an identity. Git activity covers recognized direct commands such as `git rebase`, not aliases or arbitrary shell scripts.

**Review** shows the original plan that OMP requested for review. To enable it for one session, start OMP in a Herdr terminal on the target host:

```sh
OMP_WATCH_PLAN_PREVIEW=1 omp
```

Open **Review** when OMP asks for feedback. Load the plan, select a line, write a note and save it. Preview the feedback before copying. Check the original terminal for edits before pasting. Watch does not submit your comments or approve the plan. To annotate directly in OMP without writing a preview file, use **Plans** instead.

With previews enabled, the extension writes the plan body to a separate `0600` file next to the snapshot (`*.json.plan`). Empty plans and plans over 65,536 UTF-16 code units have no preview. Resolution, session changes and normal shutdown remove this file. A crash can leave it on disk. Use a trusted host and avoid secrets in plans or clipboard text.

## Feed boundaries and privacy

The extension writes snapshots to `~/.cache/herdr-omp/` on the machine that runs OMP. Each OMP process uses one snapshot file for its lifetime. Switching sessions replaces the file's content with the new session's state and publishes the same path again, so a slow `hc` cannot leave the label pointing at an obsolete file. It publishes the path in the terminal's `omp.watch` label through `hc label`. Writes use a temporary file and rename. New files use mode `0600`, and newly created cache directories use mode `0700`.

The reader accepts local paths only under the desktop user's home. Remote paths must be under `/home/<user>/.cache/herdr-omp/` or `/Users/<user>/.cache/herdr-omp/`. A remote username starts with an ASCII letter, digit, or underscore, followed by those characters, dots, or hyphens. Other home layouts, nested paths, mismatched terminal IDs, and malformed UUID filenames are rejected. Path checks do not resolve symlinks. Use trusted hosts and user-owned cache directories.

Snapshots retain at most 128 worker summaries and 300 events. Completed child summaries can be evicted. At capacity, a new worker is omitted if no completed child can be removed. The `truncated` flag marks omitted history. The extension batches event writes for 300 milliseconds. It refreshes working processes every five seconds and idle ones about every 30 seconds. Snapshots can include the process ID, CPU and memory measurements, versions and file basenames.

The visible dialog polls every two seconds. It checks idle or completed terminals every six seconds if the last snapshot shows no active workers or pending review. A change in Herdr status or snapshot path triggers a read on the next tick. Feeds with more than 90 seconds of clock skew or age are discarded. Keep host clocks synchronized.

Snapshots can include hashed repository and checkout identifiers, the working directory relative to the checkout, up to 16 filtered repository-relative paths per edit or write, and Git operation names. They exclude patch text and plan bodies. File filters do not guarantee secrecy. Intents, todo text, event labels, model names, session identifiers and plan titles can contain project details. Do not publish cache files. Normal shutdown removes the current snapshot but leaves the terminal label. A crash can leave the file too.

## Troubleshoot and check

Run the isolated behavior tests from the repository root.

```sh
bun desktop/omp-watch/test-watch.mjs
bun desktop/omp-watch/test-refresh.mjs
bun desktop/omp-watch/test-cards.mjs
bun desktop/omp-watch/test-radar.mjs
bun desktop/omp-watch/test-fleet.mjs
bun desktop/omp-watch/test-resources.mjs
bun desktop/omp-watch/test-usage.mjs
bun desktop/omp-watch/test-usage-report.mjs
bun desktop/omp-watch/test-usage-activity.mjs
bun desktop/omp-watch/test-usage-quotas.mjs
bun desktop/omp-watch/test-board.mjs
bun desktop/omp-watch/test-spawn.mjs
bun desktop/omp-watch/test-handoff.mjs
bun desktop/omp-watch/test-quality.mjs
bun desktop/omp-watch/test-diffs.mjs
bun desktop/omp-watch/test-conflicts.mjs
bun desktop/omp-watch/test-review.mjs
bun desktop/omp-watch/test-media.mjs
bun desktop/omp-watch/test-artifacts.mjs
bun desktop/omp-watch/test-browser.mjs
bun desktop/omp-watch/test-voice.mjs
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

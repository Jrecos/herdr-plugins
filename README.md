![HERDR plugins — community toolkit for desktop and terminal](assets/console.svg)

# Herdr Plugins

**Orbit is waiting for a release decision. Ember finished its API check.** You can see both from the same window, inspect the workers behind Orbit, and answer the prompt without switching workspaces.

[**Install OMP Watch**](desktop/omp-watch/README.md#install-from-the-repository-root) · [Browse all eight packages](#package-index) · [How it works](#signal-path) · [Report a problem](https://github.com/Jrecos/herdr-plugins/issues)

![Herdr.app showing Orbit blocked on a release channel after two of three tasks and Ember done with its check](assets/progress.png)

<sub>Actual Herdr.app captures from an isolated demo. Orbit and Ember are fictional. Screenshots are cropped to the relevant panels.</sub>

## Quick start

```sh
git clone https://github.com/Jrecos/herdr-plugins.git
cd herdr-plugins
```

**On [Herdr.app](https://github.com/herdrdev/herdr-app) with [OMP](https://omp.sh/)?** Start with [OMP Watch](desktop/omp-watch/README.md). Copy its desktop mod and OMP extension using the install block, start a new OMP session inside Herdr, then open the panel:

```sh
herdr-app do mod.open --name omp-watch
```

**On [classic Herdr](https://github.com/herdrdev/herdr) in a terminal?** Start with [Agent Rollup](terminal/agent-rollup/README.md). It adds a count to each workspace row. Try its counting logic before linking a plugin:

```sh
python3 terminal/agent-rollup/scripts/rollup.py --demo
```

The two apps load extensions differently. `herdr plugin link` is for **classic** plugins. Desktop mods live in `~/.config/herdr-app/mods/`. Nothing here requires replacing your whole layout.

## Package index

| Package | Runs in | Reach for it when… |
| :--- | :--- | :--- |
| [**OMP Watch**](desktop/omp-watch/README.md) | Desktop + OMP | One terminal is running several workers and you want individual status, cost and context. |
| [**Agents Plus**](desktop/agents-plus/README.md) | Desktop | You want blocked sessions first, pinned rows, and a shortcut to Watch. |
| [**Files MD**](desktop/files-md/README.md) | Desktop | You need to preview Markdown, edit text or download a remote file. |
| [**Files Menu**](desktop/files-menu/README.md) | Desktop + Files MD | An agent printed a file path and you want to right-click it. |
| [**Agent Rollup**](terminal/agent-rollup/README.md) | Classic | You want blocked, working and idle counts per workspace. |
| [**Pane Tool**](terminal/pane-tool/README.md) | Classic | The pane title doesn't tell you which command is running. |
| [**Files Pane**](tools/files-pane/README.md) | Classic + OMP | You want `/files`, `/editor` or `/nvim` beside the conversation. |
| [**Bigput**](tools/bigput/README.md) | macOS + Herdr Core | A remote file drop exceeds the core's 8 MiB inline limit. |

## Follow a blocked release

### `01` Find the wait

The **Inbox** groups requests by terminal. Here the release worker is asking a question. **Open to answer** brings the owning terminal over the active tab. You see the current prompt before you type anything.

![Inbox with one waiting terminal and an Open to answer button](assets/inbox.png)

### `02` Identify the worker

**Inspector** separates workers that share one terminal. Changelog and Compatibility have both finished. The parent is waiting for the release channel, so rerunning either check would solve the wrong problem.

![Inspector showing the blocked parent and its two completed children](assets/inspector.png)

### `03` Reconstruct the overlap

**Timeline** aligns the latest turn of each worker on one UTC axis. The green segments overlap. Select a worker to filter the retained events. A long bar can include waiting for you, not just model execution.

![Timeline showing overlapping Changelog and Compatibility turns](assets/timeline.png)

<details>
<summary><strong>Check OMP quotas, reset times and activity</strong></summary>

Open **Usage** beside **$ watch** and pick a machine. See which provider quota is closest to its limit, when it resets and how much OMP activity the machine recorded over the past year. **Details** shows the redacted OMP account report. **Stats** shows overall token counts and estimated costs by model.

Prefer to keep the sidebar collapsed? [Add Usage to the toolbar](desktop/agents-plus/README.md#optional-usage-button-in-the-toolbar).

![Usage overview with example provider limits and a 53-week activity calendar](assets/usage.png)

</details>

## Signal path

```mermaid
flowchart LR
  subgraph Host[Machine running OMP]
    A[Worker events] --> B[OMP extension]
    B --> C[(Private snapshot)]
    B -->|hc label| D[Terminal address]
  end
  D --> E[OMP Watch]
  C -->|Read on originating machine| E
  E -->|You choose Open| F[Herdr terminal peek]
  F --> G[Answer or annotate in OMP]
```

The extension keeps a bounded summary on the machine running OMP. The desktop reads it through Herdr. There is no extra web service. **Plans** opens OMP's own review screen for section and line comments. The panel never approves a plan for you.

### Review parallel work

[**Diffs, Conflicts and Review**](desktop/omp-watch/README.md#review-parallel-work) help you answer three questions before a merge.

| Question | Open | Check |
|---|---|---|
| What changed? | Diffs | Compare the Git patch with the workers that touched the path. |
| Who else is editing it? | Conflicts | Distinguish two writers in one checkout from parallel work in linked worktrees. |
| What needs another pass? | Review | Add notes beside a plan and copy feedback for OMP. The plan stays in OMP unless you enable previews. |

![Edit a note on a heading in Orbit’s example release plan](assets/review.png)

### Inspect a preview and draft feedback

[**Artifacts, Browser, and Voice**](desktop/omp-watch/README.md#preview-work-and-draft-feedback) work with the session you select. Inspect an output file, capture a development page on the host that runs it, or dictate a draft on your Mac. You decide what to paste into OMP.

![Browser showing a Chrome screenshot of the fictional Orbit release page on the selected desktop](assets/browser.png)

### Run a group without sharing a checkout

Use [Board, Spawn and Handoff](desktop/omp-watch/README.md#coordinate-work-across-sessions) to track workers, launch a group from a single Git commit and pass a reviewed brief to another session.

![Board with a fictional release checklist and QA tasks](assets/board.png)

### Find the session that needs you

Start with [Radar](desktop/omp-watch/README.md#investigate-a-running-session) to spot repeated failures and quiet workers across machines. Open **Cards** to inspect the tool calls. **Resources** ranks OMP processes by CPU or memory. **Fleet** compares loaded versions with the default installation on each machine.

> [!IMPORTANT]
> Tool intents, task names, file paths, terminal labels and plan titles can reveal project details. Opt-in previews write the plan to a separate file on the OMP host. Pane Tool can show command arguments. Use trusted hosts, keep secrets out of command lines and share only disposable examples. Never attach your session cache to an issue.

## Build your setup

| Triage from the sidebar | Work with files |
| :--- | :--- |
| ![Agents Plus with a waiting release and a finished API check](assets/agents-plus.png) | ![Files MD browsing the sample API directory](assets/files-md.png) |
| [Agents Plus](desktop/agents-plus/README.md) → **$ watch** → [OMP Watch](desktop/omp-watch/README.md) | [Files Menu](desktop/files-menu/README.md) → **View** → [Files MD](desktop/files-md/README.md) |

## Contribute

Each folder owns its source and install guide. For a fix, include the host OS, Herdr flavor and version, a small fictional reproduction, and the check you ran. For a performance change, report the workload and before/after measurements. A screenshot should show only the example workspace.

Run the desktop and terminal checks locally with Bun, Node 22.15 or later, and Python 3. They do not need a running Herdr server.

```sh
bun desktop/omp-watch/test-watch.mjs
bun desktop/omp-watch/test-refresh.mjs
bun desktop/omp-watch/test-cards.mjs
bun desktop/omp-watch/test-radar.mjs
bun desktop/omp-watch/test-fleet.mjs
bun desktop/omp-watch/test-resources.mjs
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
node desktop/agents-plus/test-agents.mjs
node desktop/files-md/test-files-md.mjs
node desktop/files-menu/test-paths.mjs
python3 terminal/agent-rollup/scripts/rollup.py --demo
python3 terminal/pane-tool/scripts/tool.py --demo
python3 terminal/agent-rollup/test-rollup.py
python3 terminal/pane-tool/test-tool.py
```

For desktop changes, run `herdr-app check` on a **copy** of the mod and open it in a test layout. The checker can generate local editor files. Bigput's [remote test](tools/bigput/README.md#run-the-optional-remote-test) transfers real data and requires an explicit machine.

Independent community project. See the [Apache-2.0 license](LICENSE), [upstream credits](NOTICE) and [icon license](LICENSE-Lucide.txt).

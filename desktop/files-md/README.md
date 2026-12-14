[~/herdr](../../README.md) / `desktop` / `files-md`

# Files MD

Browse local or remote folders, preview Markdown, edit text, and download files to your Mac in a Herdr.app panel.

Modified from Herdr.app's `files` mod, version `0.1.13`, under Apache-2.0. The source header records the changes. Cloned mods do not receive upstream updates.

![A fictional API project open in the Files panel](../../assets/files-md.png)

## Before you install

Use Herdr.app with its desktop mod API. This is not a terminal plugin. The download workflow requires macOS, `scp`, and `open`. Remote machines need a working Herdr connection and an SSH target in `hc machine ls --json`.

Folder navigation needs `sh` and standard Unix utilities. Remote saves additionally need GNU-compatible `readlink -f`, `chmod --reference`, `mktemp`, and `mv`. Windows directory listing has a PowerShell fallback, but navigation, remote editing, and downloads are not a complete Windows workflow.

## Install from the repository root

These commands refuse an existing destination. Back up an older installation separately before replacing it.

```sh
(
	set -eu
	mods="$HOME/.config/herdr-app/mods"
	mkdir -p "$mods"
	mkdir "$mods/files-md"
	cp desktop/files-md/main.js desktop/files-md/mod.json desktop/files-md/*.svg "$mods/files-md/"
)
```

The manifest has `"place": "none"`. Copying the folder does not add a panel. In your active layout, assign `files-md` as the mod of the Files child. Keep its layout child ID as `files` if you also use [files-menu](../files-menu/README.md).

The menu integration requires an ancestor panel ID `panel` and a stack ID `panel-body` that contains the child ID `files`. These are layout node IDs, not the mod's internal view ID. Keep the package folder named `files-md`. Its four bundled SVGs resolve through `mods/files-md/`.

Back up your personal layout first. If you only have shipped layouts, `herdr-app do layout.clone --name main --as lab` creates and selects an editable copy. Choose an unused name. In `~/.config/herdr-app/layouts/lab.json`, find the **block** with `"id": "files"` and change only its `content.mod` from `files` to `files-md`. Keep any existing `props`. Reuse the same layout if you've already set up [Agents Plus](../agents-plus/README.md).

## Use

- Open the Files panel. It follows the focused pane's folder by default.
- Click a folder to expand it. Click its `↗` button to make it the browse root.
- Click the path to enter an absolute path or a `~/` path on the current machine. Press Enter to open it. Escape cancels.
- Use `↑` for the parent folder and `⌂` to follow the pane again. Pinned roots are separate for each space and machine. If focus changes while a path is opening, select the intended machine and open the path again.
- Click a text file to edit it. Markdown opens as a preview. Choose **Source** to edit Markdown. YAML front matter is hidden in the preview.
- Choose **Save** or press Cmd+S. On a disk conflict, **Reload** discards the draft and **Overwrite** replaces the disk contents.
- Choose **Download** to copy a file into your Mac's `~/Downloads` and reveal it in Finder. Existing names, including folders and symlinks, get a numeric suffix instead of being overwritten.

## Limits and safety

The tree shows at most 500 entries per folder and 5,000 entries total. It stops descending past depth 40, counting the root as zero. It hides `.git`. Git status markers require `git` on the browsed machine.

Files over 400,000 JavaScript string units open read-only with a truncated source view. A draft that grows past that limit while you edit it stays editable and saves in full, including after you navigate away and back. Binary files have no text preview. Herdr's file-read limit still applies.

Drafts survive navigation and space changes within the running mod. They are not persisted across reloads or app restarts. Save before either action. Local folders use a watcher, released when you browse elsewhere. All folders also refresh every ten seconds.

Local saves use Herdr's snapshot check. Remote saves compare the disk text before replacing a temporary file over the resolved target. Another writer can still change the remote file between comparison and replacement. Remote replacement preserves the mode, not all filesystem metadata or hard-link relationships. Do not use this editor for files that concurrent tools rewrite.

Remote downloads use the machine's SSH target. Local downloads use `cp`. Copies run detached and the panel polls for completion. A mod reload during a download can leave a staging folder under `~/Downloads/.herdr-download-*` without publishing the result. Check for an active copy before removing that staging folder.

## Test locally

With Node 22.15 or later, run this from the repository root. The test uses temporary folders only and does not connect to Herdr.app or touch `~/Downloads`.

```sh
node desktop/files-md/test-files-md.mjs
```

It checks that drafts grown past the 400,000-unit limit survive navigation and save in full, that a pending save is never replaced by a truncated view, that browsing another folder releases the previous watch, and that a download never lands inside a folder or symlinked folder that shares its name.

## Remove

Save drafts and finish downloads first. Restore your layout's previous Files mod assignment. If you use files-menu, remove that integration first. Delete only `~/.config/herdr-app/mods/files-md` after you confirm that it is the copy installed by this guide. Downloaded files remain in `~/Downloads`.

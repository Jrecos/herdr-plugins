[~/herdr](../../README.md) / `desktop` / `files-menu`

# Files Menu

Add **View**, **Download**, and **Open** actions for file paths printed in a Herdr.app terminal. The menu checks paths on that terminal's machine, then hands the selection to [files-md](../files-md/README.md).

Modified from Herdr.app's `menu` mod under Apache-2.0. The source header records the changes. Standard pane, tab, space, theme, and worktree menu actions remain in the clone. Upstream menu changes do not update this copy.

```mermaid
flowchart LR
  T[Terminal paths] --> C{Exists on that host?}
  C -->|File| V[View or download]
  C -->|Directory| O[Open folder]
  V --> P[Files MD]
  O --> P
```

## Before you install

Install files-md and connect the machine through Herdr.app. Path checks require `sh` on the terminal's machine. Worktree actions use Herdr.app's `worktree` overlay and require `git`.

The integration calls these exact layout targets:

| Target | Required layout node |
| --- | --- |
| `layout.show` | Panel ID `panel` |
| `layout.select` stack | Stack ID `panel-body` |
| `layout.select` child | Child ID `files`, assigned to mod `files-md` |

The IDs refer to layout nodes. The `files-md` view's internal ID alone does not create this structure. Adapt your active layout before enabling the menu. This package does not supply a layout or assume a layout filename.

## Install from the repository root

These commands refuse an existing destination.

```sh
(
	set -eu
	mods="$HOME/.config/herdr-app/mods"
	mkdir -p "$mods"
	mkdir "$mods/files-menu"
	cp desktop/files-menu/main.js desktop/files-menu/mod.json desktop/files-menu/*.svg "$mods/files-menu/"
)
```

Back up your active layout. Set its root `terminal_menu` value to `files-menu`. Preserve the rest of the layout. The overlay manifest does not activate the menu by itself.

Keep the installed folder named `files-menu`. File and folder icons are bundled and resolve through `mods/files-menu/`. Other menu entries use text, so the package does not depend on a separate icon mod.

## Use

1. Print an absolute path or a `~/` path in a terminal. For example, run `printf '%s\n' "$HOME/sample.md"` for a file that exists there.
2. Right-click that terminal. If right-clicks are routed to the program, use Shift+right-click.
3. Choose **View** or **Download** for a file, or **Open** for a folder.

The menu reveals the Files panel and sends `files-md.open` through Herdr's shared state. The request contains `path`, `on`, `at`, and `action`. A space on the selected machine must exist before files-md can open the path.

## Limits

The menu requests 300 lines through `hc read --json`. It recognizes only absolute and `~/` paths without whitespace, including paths wrapped in backticks. It strips common trailing punctuation, checks at most the last 30 unique candidates, and shows up to six existing paths in reverse discovery order. If a candidate does not exist, it removes a trailing `:line`, `:line:column`, or `:line:text` suffix and checks again in the same host call. Existing paths that contain colons take priority. Relative paths, Windows drive paths, and paths with spaces are not supported.

Path discovery reads terminal output and checks file existence. It does not execute text printed by the terminal. Choosing **Download** uses files-md's macOS download workflow. Choosing **View** opens its editor, where Save and Overwrite can change files.

The layout IDs and shared-state key are fixed in this package. A custom layout with other IDs needs a source edit or matching layout nodes. Herdr.app API changes can break cloned menu actions.

## Test locally

With Node 22.15 or later, run this from the repository root. The test uses temporary local files and does not connect to Herdr.app.

```sh
node desktop/files-menu/test-paths.mjs
```

It checks backticks, grep and compiler locations, literal colon paths, and one host check per menu.

## Remove

Restore the previous root `terminal_menu` value in your layout before deleting `~/.config/herdr-app/mods/files-menu`. Delete only the folder installed by this guide. files-md can remain installed without this menu.

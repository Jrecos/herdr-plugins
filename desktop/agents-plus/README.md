[~/herdr](../../README.md) / `desktop` / `agents-plus`

# Agents Plus

Keep a session pinned while you move between spaces. Sort the rest by urgency, or group them by space. **$ watch** opens [OMP Watch](../omp-watch/README.md) on Progress. Choose **Usage** beside it to check OMP quotas, resets and recorded activity on a machine.

![Example sidebar with a blocked Orbit release and a completed Ember check](../../assets/agents-plus.png)

## Install

Use Herdr.app, not the classic terminal client. This mod uses the app's bundled `workspace-chrome` icons and agent status API. Install the matching OMP Watch mod for both shortcuts.

From the repository root, copy the mod into the standard app home. `mkdir` stops the install if that name already exists.

```sh
(
  set -eu
  mods="$HOME/.config/herdr-app/mods"
  mkdir -p "$mods"
  mkdir "$mods/agents-plus"
  cp desktop/agents-plus/main.js desktop/agents-plus/mod.json "$mods/agents-plus/"
)
```

Check the mod, then clone the shipped `main` layout to make an editable copy. This command switches to the copy. Choose another name if `lab` is taken.

```sh
herdr-app check "$HOME/.config/herdr-app/mods/agents-plus"
herdr-app do layout.clone --name main --as lab
```

In `~/.config/herdr-app/layouts/lab.json`, find the **block** with `"id": "agents"`. Set that block's `content.mod` to `"agents-plus"`. Leave existing `props`, sizing and the surrounding sidebar intact.

`herdr-app status` should show `lab` with an empty `errors` list. If the sidebar is a narrow rail, expand it to see the full header. Start a supported agent directly inside a Herdr pane. A program that doesn't report status may be absent.

## Optional Usage button in the toolbar

Open OMP Watch directly on **Usage** even when the sidebar is collapsed. Install [OMP Watch](../omp-watch/README.md#install-from-the-repository-root) first. The **Tasks** button in this example belongs to a separate mod and isn't required.

![Usage to the right of Tasks in a custom Herdr toolbar](../../assets/usage-toolbar.png)

Edit your cloned layout, not the shipped `main` layout. If your tabs already sit in a toolbar row, append just the `usage-toolbar` block below to that row's `children`.

If `tabs` is a direct child of the `work` column, replace that single block with this row. Keep your original tabs `content` and `window_drag` values. Move the original height to the row so the tabs can fill the remaining width.

```json
{
  "id": "work-toolbar",
  "type": "row",
  "size": { "px": 46 },
  "resizable": false,
  "children": [
    {
      "id": "tabs",
      "type": "block",
      "window_drag": true,
      "content": { "mod": "sheet-tabs" }
    },
    {
      "id": "usage-toolbar",
      "type": "block",
      "content": { "mod": "agents-plus", "props": { "view": "usage-toolbar" } },
      "size": { "px": 64 }
    }
  ]
}
```

Save the layout and click **Usage**. The same panel opens as when you click **Usage** beside **$ watch**. To undo the change, remove the extra block or restore your original `tabs` block.

## Read the rail

- **Priority** puts blocked rows ahead of done, running and idle rows. Use the sort icon to switch to **Grouped by space**.
- Click a group heading to fold it. Hover a session to reveal the pin and close controls. A pinned row stays above the sorted groups.
- The narrow rail, folded sessions, and folded group headings keep the most urgent status of their live descendants. This includes **Pinned** in either sort mode.
- Click a session to focus it. **$ watch** opens the worker panel instead. In-process OMP workers don't have their own terminal panes.

> [!WARNING]
> Clicking the close control twice closes the session. On the last pane it closes the entire space. Moving away disarms the control. Save work before closing.

## Remove

Switch back to your original layout, or restore the sidebar's previous `content` object and remove the optional toolbar shortcut. Remove only the `agents-plus` folder you installed. The upstream `agents` mod is untouched.

Derived from Herdr.app's `agents` mod at 0.1.13. This copy has its own phosphor palette, close confirmation and Watch shortcut. Upstream changes do not propagate automatically. See [NOTICE](../../NOTICE).

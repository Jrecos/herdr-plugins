[~/herdr](../../README.md) / `terminal` / `pane-tool`

# Pane Tool

Label each classic Herdr pane with its detected agent or foreground command.
A command such as `node /usr/local/bin/relay config` produces `relay config` without a tool-specific roster.

## Requirements

- Classic terminal Herdr 0.7.4 or later for custom metadata tokens. This plugin does not run in Herdr.app or herdr-core.
- Python 3 on the Herdr server's `PATH`.
- `herdr` on the hook process's `PATH`, or `HERDR_BIN_PATH` set to its executable.
- Foreground process information must be available to that server. This plugin does not query remote machines itself.

## Install

Run from this repository root on the machine that runs the Herdr server. Keep the checkout in place after linking.

```sh
herdr plugin list
herdr plugin link "$PWD/terminal/pane-tool"
```

If `pane-tool` is already registered, stop and inspect its source before linking. Linking registers this directory without copying its files.
Merge the following table into your Herdr configuration. Preserve existing settings rather than replacing the file or duplicating the table.

```toml
[ui.sidebar.agents]
rows = [["state_icon", "$tool", "terminal_title_stripped"], ["workspace"]]
```

```sh
herdr config check
herdr server reload-config
```

## Use

Focus a pane after installation. Pane creation, agent detection, and agent status changes also refresh labels.
A sweep reads `herdr api snapshot`. A detected `agent` wins. Otherwise, the sweep calls `herdr pane process-info` and reads the last foreground process.
It reports the `tool` metadata token with source `user:pane-tool` for each pane whose token in the snapshot differs from the label. Matching panes are not written. Reference the token as `$tool` in sidebar rows.

Only one refresh runs at a time per server. Events that arrive during a refresh request one more pass over the latest snapshot. Separate Herdr sessions refresh independently, even when both sockets are named `herdr.sock`.

The fallback strips option-looking words and leading runtime or launcher names. It keeps the command basename and its next non-absolute argument, truncated to 24 characters.
An empty label clears the token. `herdr` and a bare login shell such as `-zsh` are hidden.

## Check without a server

```sh
python3 terminal/pane-tool/scripts/tool.py --demo
```

The self-check covers interpreter stripping, subcommands, empty commands, shell suppression, and detected-agent precedence. It does not invoke Herdr.

```sh
python3 terminal/pane-tool/test-tool.py
```

The test replaces `herdr` with a script that holds the first sweep on an old snapshot, starts three hooks on a newer one, and checks that they exit at once, that the held sweep runs exactly once more, that unchanged panes are not written, and that the final writes come from the newer snapshot.

## Limits

**Command arguments can appear in the sidebar.** Do not put secrets in the first displayed argument.
The fallback splits text on whitespace, not shell syntax. Quoted paths, interpreter flags with values, and launcher chains can produce incomplete labels.
A plain shell without a command is hidden, but shell command strings can become labels.
A sweep refreshes every pane, with a process-info call for each pane without a detected agent, even when its label is unchanged. It does not watch process changes continuously.
Herdr does not time out hook processes, but it refuses new plugin commands while 32 are in flight across all plugins. Each CLI call here gives up after 10 seconds and counts as empty: an empty snapshot ends the sweep without writes, an empty process-info clears that pane's token, and a failed report leaves the old token visible until the next event.
The hook keeps its lock files under `HERDR_PLUGIN_STATE_DIR`. Without that variable it uses `~/.local/state/herdr/plugins/pane-tool`.

## Remove

Run this while the target Herdr server is running.

```sh
herdr plugin unlink pane-tool
```

Remove `$tool` from your sidebar rows and reload the configuration. Unlinking stops hooks but does not explicitly clear existing metadata.
To clear a pane token, use its ID from `herdr pane list`.

```sh
herdr pane report-metadata PANE_ID --source user:pane-tool --clear-token tool
```

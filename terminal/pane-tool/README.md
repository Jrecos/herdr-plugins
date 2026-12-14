[~/herdr](../../README.md) / `terminal` / `pane-tool`

# Pane Tool

Label each classic Herdr pane with its detected agent or foreground command.
A command such as `node /usr/local/bin/relay config` produces `relay config` without a tool-specific roster.

## Requirements

- Classic terminal Herdr, not Herdr.app or herdr-core. The manifest requires 0.7.0 or later. The CLI and sidebar contracts were checked against [v0.9.0](https://github.com/herdrdev/herdr/tree/v0.9.0).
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
Each hook reads `herdr api snapshot`. A detected `agent` wins. Otherwise, the hook calls `herdr pane process-info` and reads the last foreground process.
It reports the `tool` metadata token with source `user:pane-tool`. Reference it as `$tool` in sidebar rows.

The fallback strips option-looking words and leading runtime or launcher names. It keeps the command basename and its next non-absolute argument, truncated to 24 characters.
An empty label clears the token. `herdr` and a bare login shell such as `-zsh` are hidden.

## Check without a server

```sh
python3 terminal/pane-tool/scripts/tool.py --demo
```

The self-check covers interpreter stripping, subcommands, empty commands, shell suppression, and detected-agent precedence. It does not invoke Herdr.

## Limits

**Command arguments can appear in the sidebar.** Do not put secrets in the first displayed argument.
The fallback splits text on whitespace, not shell syntax. Quoted paths, interpreter flags with values, and launcher chains can produce incomplete labels.
A plain shell without a command is hidden, but shell command strings can become labels.
The hook refreshes every pane, with extra process-info calls for undetected agents. It does not watch process changes continuously.
A failed CLI call can leave old metadata visible. Concurrent hooks do not use sequence numbers.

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

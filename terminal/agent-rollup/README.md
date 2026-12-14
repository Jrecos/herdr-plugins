[~/herdr](../../README.md) / `terminal` / `agent-rollup`

# Agent Rollup

Show blocked, working, and idle agent counts in each classic Herdr workspace row.
A workspace with one blocked and two working agents shows `⏸1 ▶2`.

```text
Orbit     ⏸1 ▶2 ✓1    one decision, two workers, one idle agent
Ember     ▶1          one worker
```

## Requirements

- Classic terminal Herdr, not Herdr.app or herdr-core. The manifest requires 0.7.0 or later. The CLI and sidebar contracts were checked against [v0.9.0](https://github.com/herdrdev/herdr/tree/v0.9.0).
- Python 3 on the Herdr server's `PATH`.
- `herdr` on the hook process's `PATH`, or `HERDR_BIN_PATH` set to its executable.
- Herdr must detect or receive each agent's status. This plugin does not detect agents itself.

## Install

Run from this repository root on the machine that runs the Herdr server. Keep the checkout in place after linking.

```sh
herdr plugin list
herdr plugin link "$PWD/terminal/agent-rollup"
```

If `agent-rollup` is already registered, stop and inspect its source before linking. The command registers this directory. It does not copy the files.

Merge this table into your Herdr configuration. Do not replace an existing table or overwrite the configuration file.

```toml
[ui.sidebar.spaces]
rows = [["state_icon", "workspace"], ["$agents", "git_status"]]
```

```sh
herdr config check
herdr server reload-config
```

## Use

Focus a pane to refresh the counts. Agent detection, status changes, pane exit, pane close, and workspace creation also refresh them.
Each event reads one `herdr api snapshot`, then reports the `agents` metadata token with source `user:agent-rollup` for every workspace.
The sidebar references that token as `$agents`. The dollar sign belongs in the sidebar configuration, not the metadata name.

Blocked agents appear first, then working agents, then idle agents. Zero counts are omitted.
Shell panes, `done` and `unknown` do not count. A workspace with only finished agents has its token cleared. The check mark counts `idle` only.
Remote agents count only when the server snapshot includes their reported state.

## Check without a server

```sh
python3 terminal/agent-rollup/scripts/rollup.py --demo
```

The self-check covers ordering, repeated statuses, and shell-only workspaces. It does not invoke Herdr.

## Limits

Hooks refresh all workspaces, not just the event's workspace. Large sessions therefore produce one metadata write per workspace per event.
There is no periodic refresh or startup hook. Focus a pane after installation.
A failed CLI call can leave old metadata visible. Concurrent hooks do not use sequence numbers.
The plugin changes metadata only. It does not start, stop, or focus agents.

## Remove

Run this while the target Herdr server is running.

```sh
herdr plugin unlink agent-rollup
```

Remove `$agents` from your sidebar rows and reload the configuration. Unlinking stops hooks but does not explicitly clear existing metadata.
To clear a workspace token, use its ID from `herdr workspace list`.

```sh
herdr workspace report-metadata WORKSPACE_ID --source user:agent-rollup --clear-token agents
```

#!/usr/bin/env python3
"""Publish `$tool` per pane: the CLI actually running in it.

Herdr's `agent` field covers detected agent kinds. For other CLIs, read the
pane's foreground process instead of maintaining another roster.

The name is the executable basename plus its first argument ("relay config",
"gh pr"). Skip interpreter names so a script labels itself, not its runtime.

Hooks fire per event and Herdr runs them concurrently, so a burst used to let an
older snapshot overwrite a newer one. `coalesce` keeps one sweep per plugin and
server and re-runs it once for everything that arrived meanwhile.
"""
import fcntl
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

SOURCE = "user:pane-tool"
TOKEN = "tool"
# argv0s that are never the interesting name — the script they run is.
WRAPPERS = {"node", "python", "python3", "bun", "deno", "ruby", "perl", "sh", "bash",
            "zsh", "fish", "env", "sudo", "nohup", "npx", "uv", "uvx", "pnpm", "npm"}
HIDE = {"herdr"}


def herdr(*args):
    try:
        r = subprocess.run([os.environ.get("HERDR_BIN_PATH") or "herdr", *args],
                           capture_output=True, text=True, timeout=10)
    except subprocess.TimeoutExpired:
        return {}
    return json.loads(r.stdout)["result"] if r.returncode == 0 and r.stdout else {}


def tool_name(cmdline):
    """'node /usr/local/bin/relay config' becomes 'relay config'; '-zsh' is empty."""
    parts = [p for p in (cmdline or "").split() if not p.startswith("-")]
    while parts and os.path.basename(parts[0]) in WRAPPERS:
        parts.pop(0)  # the wrapper is not the tool; what it runs is
    if not parts:
        return ""
    name = os.path.basename(parts[0])
    if name in HIDE:
        return ""
    sub = parts[1] if len(parts) > 1 and not parts[1].startswith("/") else ""
    return f"{name} {sub}".strip()[:24]


def label(pane):
    """Use the detected agent or fall back to the real foreground process."""
    agent = pane.get("agent") or ""
    if agent:
        return agent
    info = herdr("pane", "process-info", "--pane", pane["pane_id"])
    fg = info.get("process_info", {}).get("foreground_processes") or []
    return tool_name(fg[-1].get("cmdline") if fg else "")


def sweep():
    for pane in herdr("api", "snapshot").get("snapshot", {}).get("panes", []):
        text = label(pane)
        if (pane.get("tokens") or {}).get(TOKEN, "") == text:
            continue  # the snapshot already shows it; nothing to write
        arg = ["--token", f"{TOKEN}={text}"] if text else ["--clear-token", TOKEN]
        herdr("pane", "report-metadata", pane["pane_id"], "--source", SOURCE, *arg)


def coalesce(sweep):
    # Named sessions all use herdr.sock, in different directories.
    socket = os.environ.get("HERDR_SOCKET_PATH", "")
    root = os.environ.get("HERDR_PLUGIN_STATE_DIR") or Path.home() / ".local/state/herdr/plugins/pane-tool"
    directory = Path(root) / hashlib.sha256(os.fsencode(socket)).hexdigest()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    pending = directory / "pending"
    with (directory / "mark.lock").open("a") as mark, (directory / "run.lock").open("a") as run:
        fcntl.flock(mark, fcntl.LOCK_EX)
        try:
            fcntl.flock(run, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pending.touch()
            return
        while True:
            if pending.exists():
                pending.unlink()
            fcntl.flock(mark, fcntl.LOCK_UN)
            sweep()
            fcntl.flock(mark, fcntl.LOCK_EX)
            if not pending.exists():
                # Close run before mark so a new event cannot fall between check and unlock.
                return


def main():
    coalesce(sweep)


def demo():
    assert tool_name("node /usr/local/bin/relay config") == "relay config"
    assert tool_name("/usr/local/bin/gh pr list") == "gh pr"
    assert tool_name("python3 /sample/rollup.py") == "rollup.py"  # wrapper skipped
    assert tool_name("-zsh") == ""  # a plain shell is not a tool
    assert tool_name("") == ""
    assert tool_name("nvim") == "nvim"
    local = {"pane_id": "w7:p1", "agent": "claude",
             "terminal_title_stripped": "Configure herdr"}
    assert label(local) == "claude"
    print("ok")


if __name__ == "__main__":
    demo() if sys.argv[1:2] == ["--demo"] else main()

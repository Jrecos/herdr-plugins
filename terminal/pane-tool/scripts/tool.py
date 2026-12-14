#!/usr/bin/env python3
"""Publish `$tool` per pane: the CLI actually running in it.

Herdr's `agent` field covers detected agent kinds. For other CLIs, read the
pane's foreground process instead of maintaining another roster.

The name is the executable basename plus its first argument ("relay config",
"gh pr"). Skip interpreter names so a script labels itself, not its runtime.
"""
import json
import os
import subprocess
import sys

SOURCE = "user:pane-tool"
# argv0s that are never the interesting name — the script they run is.
WRAPPERS = {"node", "python", "python3", "bun", "deno", "ruby", "perl", "sh", "bash",
            "zsh", "fish", "env", "sudo", "nohup", "npx", "uv", "uvx", "pnpm", "npm"}
HIDE = {"herdr"}


def herdr(*args):
    r = subprocess.run([os.environ.get("HERDR_BIN_PATH") or "herdr", *args],
                       capture_output=True, text=True, timeout=10)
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


def main():
    for pane in herdr("api", "snapshot").get("snapshot", {}).get("panes", []):
        text = label(pane)
        arg = ["--token", f"tool={text}"] if text else ["--clear-token", "tool"]
        herdr("pane", "report-metadata", pane["pane_id"], "--source", SOURCE, *arg)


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

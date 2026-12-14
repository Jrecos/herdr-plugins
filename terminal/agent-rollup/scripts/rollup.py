#!/usr/bin/env python3
"""Publish `$agents` per workspace: "<blocked> <working> <idle>", nonzero parts only.

Recomputes every workspace from ONE `api snapshot` (it carries agents and
workspaces together) rather than tracking deltas — a single round-trip is cheaper
than getting incremental state wrong, and cheap enough to also hang off
`pane.focused` so a missed event self-heals on your next keystroke.

Counts real agents only (a plain shell pane has no `agent`), so mirror panes count
too: their status is daemon-pushed, which the built-in `branch` token never showed.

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

ICON = [("blocked", "⏸"), ("working", "▶"), ("idle", "✓")]
SOURCE = "user:agent-rollup"
TOKEN = "agents"


def herdr(*args):
    try:
        r = subprocess.run([os.environ.get("HERDR_BIN_PATH") or "herdr", *args],
                           capture_output=True, text=True, timeout=10)
    except subprocess.TimeoutExpired:
        return {}
    return json.loads(r.stdout)["result"] if r.returncode == 0 and r.stdout else {}


def rollup(snapshot):
    """{workspace_id: token_text} for workspaces whose published token must change.

    '' means clear. A workspace already showing the right text is omitted, so a
    sweep only writes what the snapshot proves is stale.
    """
    counts = {}
    for a in snapshot.get("agents", []):
        if not a.get("agent"):
            continue  # plain shell pane, not an agent
        st = (a.get("agent_status") or "unknown").lower()
        counts.setdefault(a["workspace_id"], {})
        counts[a["workspace_id"]][st] = counts[a["workspace_id"]].get(st, 0) + 1
    out = {}
    for ws in snapshot.get("workspaces", []):
        c = counts.get(ws["workspace_id"], {})
        text = " ".join(f"{i}{c[s]}" for s, i in ICON if c.get(s))
        if (ws.get("tokens") or {}).get(TOKEN, "") != text:
            out[ws["workspace_id"]] = text
    return out


def sweep():
    for wid, text in rollup(herdr("api", "snapshot").get("snapshot", {})).items():
        arg = ["--token", f"{TOKEN}={text}"] if text else ["--clear-token", TOKEN]
        herdr("workspace", "report-metadata", wid, "--source", SOURCE, *arg)


def coalesce(sweep):
    # Named sessions all use herdr.sock, in different directories.
    socket = os.environ.get("HERDR_SOCKET_PATH", "")
    root = os.environ.get("HERDR_PLUGIN_STATE_DIR") or Path.home() / ".local/state/herdr/plugins/agent-rollup"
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
    """Self-check on the only real logic here: the counting + ordering rule."""
    snap = {
        "workspaces": [{"workspace_id": "w1"}, {"workspace_id": "w2"},
                       {"workspace_id": "w3", "tokens": {"agents": "▶1"}},
                       {"workspace_id": "w4", "tokens": {"agents": "✓1"}}],
        "agents": [
            {"agent": "claude", "agent_status": "idle", "workspace_id": "w1"},
            {"agent": "claude", "agent_status": "blocked", "workspace_id": "w1"},
            {"agent": "omp", "agent_status": "working", "workspace_id": "w1"},
            {"agent": "omp", "agent_status": "working", "workspace_id": "w1"},
            {"agent": None, "agent_status": "unknown", "workspace_id": "w2"},
            {"agent": "omp", "agent_status": "working", "workspace_id": "w3"},
        ],
    }
    got = rollup(snap)
    assert got["w1"] == "⏸1 ▶2 ✓1", got["w1"]  # blocked first, then working, then idle
    assert "w2" not in got, got  # shell-only pane, nothing published -> no write
    assert "w3" not in got, got  # already published -> no write
    assert got["w4"] == "", got  # stale token with no agents left -> cleared, not "unknown1"
    print("ok:", got)


if __name__ == "__main__":
    demo() if sys.argv[1:2] == ["--demo"] else main()

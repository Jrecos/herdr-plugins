#!/usr/bin/env python3
"""Publish `$agents` per workspace: "<blocked> <working> <idle>", nonzero parts only.

Recomputes every workspace from ONE `api snapshot` (it carries agents and
workspaces together) rather than tracking deltas — a single round-trip is cheaper
than getting incremental state wrong, and cheap enough to also hang off
`pane.focused` so a missed event self-heals on your next keystroke.

Counts real agents only (a plain shell pane has no `agent`), so mirror panes count
too: their status is daemon-pushed, which the built-in `branch` token never showed.
"""
import json
import os
import subprocess
import sys

ICON = [("blocked", "⏸"), ("working", "▶"), ("idle", "✓")]
SOURCE = "user:agent-rollup"


def herdr(*args):
    r = subprocess.run([os.environ.get("HERDR_BIN_PATH") or "herdr", *args],
                       capture_output=True, text=True, timeout=10)
    return json.loads(r.stdout)["result"] if r.returncode == 0 and r.stdout else {}


def rollup(snapshot):
    """{workspace_id: token_text} — '' for a workspace with no live agents."""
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
        out[ws["workspace_id"]] = " ".join(f"{i}{c[s]}" for s, i in ICON if c.get(s))
    return out


def main():
    for wid, text in rollup(herdr("api", "snapshot").get("snapshot", {})).items():
        arg = ["--token", f"agents={text}"] if text else ["--clear-token", "agents"]
        herdr("workspace", "report-metadata", wid, "--source", SOURCE, *arg)


def demo():
    """Self-check on the only real logic here: the counting + ordering rule."""
    snap = {
        "workspaces": [{"workspace_id": "w1"}, {"workspace_id": "w2"}],
        "agents": [
            {"agent": "claude", "agent_status": "idle", "workspace_id": "w1"},
            {"agent": "claude", "agent_status": "blocked", "workspace_id": "w1"},
            {"agent": "omp", "agent_status": "working", "workspace_id": "w1"},
            {"agent": "omp", "agent_status": "working", "workspace_id": "w1"},
            {"agent": None, "agent_status": "unknown", "workspace_id": "w2"},
        ],
    }
    got = rollup(snap)
    assert got["w1"] == "⏸1 ▶2 ✓1", got["w1"]  # blocked first, then working, then idle
    assert got["w2"] == "", got["w2"]  # shell-only pane -> cleared, not "unknown1"
    print("ok:", got)


if __name__ == "__main__":
    demo() if sys.argv[1:2] == ["--demo"] else main()

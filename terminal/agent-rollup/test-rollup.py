#!/usr/bin/env python3
"""Overlapping hooks must end on the newest snapshot and never rewrite what is shown.

Fakes the Herdr CLI with a script that reads the snapshot, then holds the first
sweep until the test releases it. Hooks started meanwhile must exit at once and
leave a pending mark; the held sweep must publish its old view, then sweep again.
"""
import json
import os
import subprocess
import sys
import tempfile
import time

here = os.path.dirname(os.path.abspath(__file__))
fixture = tempfile.TemporaryDirectory()
tmp = fixture.name
fake = os.path.join(tmp, "herdr")
with open(fake, "w") as f:
    f.write(r'''#!/usr/bin/env python3
import json, os, sys, time
d = os.environ["FAKE_DIR"]
with open(d + "/calls", "a") as log:
    log.write(json.dumps(sys.argv[1:]) + "\n")
if sys.argv[2] == "snapshot":
    snap = json.load(open(d + "/snapshot.json"))
    open(d + "/reading", "w").close()
    while not os.path.exists(d + "/release"):
        time.sleep(0.01)
    print(json.dumps({"result": {"snapshot": snap}}))
else:
    print(json.dumps({"result": {}}))
''')
os.chmod(fake, 0o755)
env = {**os.environ, "HERDR_BIN_PATH": fake, "FAKE_DIR": tmp,
       "HERDR_PLUGIN_STATE_DIR": os.path.join(tmp, "state"),
       "HERDR_SOCKET_PATH": os.path.join(tmp, "herdr.sock")}


def hook():
    return subprocess.Popen([sys.executable, os.path.join(here, "scripts", "rollup.py")], env=env)


def wait_for(path):
    for _ in range(500):
        if os.path.exists(path):
            return
        time.sleep(0.01)
    raise AssertionError(f"timed out waiting for {path}")


def write_snapshot(workspaces, agents):
    with open(os.path.join(tmp, "snapshot.json"), "w") as f:
        json.dump({"workspaces": workspaces, "agents": agents}, f)


write_snapshot(
    [{"workspace_id": "w1", "tokens": {"agents": "▶1"}}, {"workspace_id": "w2"},
     {"workspace_id": "w3", "tokens": {"agents": "✓1"}}],
    [{"agent": "omp", "agent_status": "working", "workspace_id": "w1"},
     {"agent": "omp", "agent_status": "working", "workspace_id": "w2"},
     {"agent": "omp", "agent_status": "idle", "workspace_id": "w3"}])
first = hook()
wait_for(os.path.join(tmp, "reading"))  # first sweep holds the old snapshot

write_snapshot(
    [{"workspace_id": "w1", "tokens": {"agents": "▶1"}}, {"workspace_id": "w2", "tokens": {"agents": "▶1"}},
     {"workspace_id": "w3", "tokens": {"agents": "✓1"}}],
    [{"agent": "omp", "agent_status": "blocked", "workspace_id": "w1"},
     {"agent": "omp", "agent_status": "working", "workspace_id": "w2"}])
burst = [hook(), hook(), hook()]
for p in burst:
    assert p.wait(timeout=5) == 0  # coalesced hooks exit without sweeping

open(os.path.join(tmp, "release"), "w").close()
assert first.wait(timeout=10) == 0

calls = [json.loads(line) for line in open(os.path.join(tmp, "calls"))]
report = ["workspace", "report-metadata"]
assert calls == [
    ["api", "snapshot"],
    report + ["w2", "--source", "user:agent-rollup", "--token", "agents=▶1"],  # old view: only w2 was stale
    ["api", "snapshot"],  # exactly one trailing sweep for three queued hooks
    report + ["w1", "--source", "user:agent-rollup", "--token", "agents=⏸1"],
    report + ["w3", "--source", "user:agent-rollup", "--clear-token", "agents"],
], calls
print("ok")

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
elif sys.argv[2] == "process-info":
    cmd = json.load(open(d + "/procs.json"))[sys.argv[4]]
    print(json.dumps({"result": {"process_info": {"foreground_processes": [{"cmdline": cmd}]}}}))
else:
    print(json.dumps({"result": {}}))
''')
os.chmod(fake, 0o755)
env = {**os.environ, "HERDR_BIN_PATH": fake, "FAKE_DIR": tmp,
       "HERDR_PLUGIN_STATE_DIR": os.path.join(tmp, "state"),
       "HERDR_SOCKET_PATH": os.path.join(tmp, "herdr.sock")}


def hook():
    return subprocess.Popen([sys.executable, os.path.join(here, "scripts", "tool.py")], env=env)


def wait_for(path):
    for _ in range(500):
        if os.path.exists(path):
            return
        time.sleep(0.01)
    raise AssertionError(f"timed out waiting for {path}")


def write_state(panes, procs):
    with open(os.path.join(tmp, "snapshot.json"), "w") as f:
        json.dump({"panes": panes}, f)
    with open(os.path.join(tmp, "procs.json"), "w") as f:
        json.dump(procs, f)


write_state(
    [{"pane_id": "p1", "agent": "claude", "tokens": {"tool": "claude"}},
     {"pane_id": "p2"},
     {"pane_id": "p3", "tokens": {"tool": "nvim"}}],
    {"p1": "-zsh", "p2": "/usr/local/bin/gh pr list", "p3": "nvim"})
first = hook()
wait_for(os.path.join(tmp, "reading"))  # first sweep holds the old snapshot

write_state(
    [{"pane_id": "p1", "tokens": {"tool": "claude"}},
     {"pane_id": "p2", "agent": "omp", "tokens": {"tool": "gh pr"}},
     {"pane_id": "p3", "tokens": {"tool": "nvim"}}],
    {"p1": "-zsh", "p2": "/usr/local/bin/gh pr list", "p3": "nvim"})
burst = [hook(), hook(), hook()]
for p in burst:
    assert p.wait(timeout=5) == 0  # coalesced hooks exit without sweeping

open(os.path.join(tmp, "release"), "w").close()
assert first.wait(timeout=10) == 0

calls = [json.loads(line) for line in open(os.path.join(tmp, "calls"))]
report = ["pane", "report-metadata"]
assert calls == [
    ["api", "snapshot"],  # old view: p1 is published, p2 needs a label, p3 is unchanged
    ["pane", "process-info", "--pane", "p2"],
    report + ["p2", "--source", "user:pane-tool", "--token", "tool=gh pr"],
    ["pane", "process-info", "--pane", "p3"],
    ["api", "snapshot"],  # exactly one trailing sweep for three queued hooks
    ["pane", "process-info", "--pane", "p1"],  # agent gone, shell left: clear
    report + ["p1", "--source", "user:pane-tool", "--clear-token", "tool"],
    report + ["p2", "--source", "user:pane-tool", "--token", "tool=omp"],
    ["pane", "process-info", "--pane", "p3"],
], calls
print("ok")

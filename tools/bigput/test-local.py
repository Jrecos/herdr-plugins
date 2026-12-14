#!/usr/bin/env python3
"""Run on macOS with `python3 tools/bigput/test-local.py`. No connection needed."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

WRAPPER = Path(__file__).with_name('herdr-core-bigput')
FAKE_CORE = '''#!/usr/bin/env python3
import json, os, pathlib, shutil, subprocess, sys
args = sys.argv[1:]
if args[:2] == ['put', '--json']:
    source = pathlib.Path(args[3])
    dest = pathlib.Path(os.environ['TEST_REMOTE']) / source.name
    shutil.copyfile(source, dest)
    print(json.dumps({'path': str(dest), 'bytes': dest.stat().st_size}))
elif args[0] == 'exec':
    if '--stdin' in args and os.environ.get('TEST_FAIL_APPEND'):
        sys.exit(7)
    sys.exit(subprocess.run(args[args.index('--') + 1:]).returncode)
'''


def digest(path):
    return hashlib.sha256(path.read_bytes()).digest()


with tempfile.TemporaryDirectory(prefix='bigput-test-') as directory:
    root = Path(directory)
    remote = root / 'remote'
    remote.mkdir()
    scratch = root / 'scratch'
    scratch.mkdir()
    core = root / 'core'
    core.write_text(FAKE_CORE)
    core.chmod(0o755)
    env = dict(os.environ, HERDR_CORE_REAL=str(core), TEST_REMOTE=str(remote),
               TMPDIR=str(scratch) + '/')
    # Verify the fixture exercises the successful clone path, not its fallback.
    probe = root / 'probe'
    probe.write_bytes(b'clone probe')
    subprocess.run(['cp', '-c', probe, root / 'clone'], check=True)
    data = bytes(range(251)) * ((9 << 20) // 251 + 1)
    expected = hashlib.sha256(data).digest()
    for name in ['src', 'SRC', 'sRc', 'chunks', 'alias', 'trailing\n', 'clip with space.mov']:
        source = root / name
        if name == 'alias':
            source.symlink_to(root / 'src')
        else:
            source.write_bytes(data)
        result = subprocess.run(['bash', WRAPPER, 'put', '--json', 'host/terminal', source],
                                env=env, capture_output=True, text=True)
        assert result.returncode == 0, result.stderr
        reply = json.loads(result.stdout)
        assert Path(reply['path']).name == name
        assert reply['bytes'] == len(data)
        assert digest(remote / name) == expected
        assert digest(source) == expected
        assert not list(scratch.iterdir()), 'temporary files remain after success'
        (remote / name).unlink()
    result = subprocess.run(['bash', WRAPPER, 'put', '--json', 'host/terminal', source],
                            env=dict(env, TEST_FAIL_APPEND='1'), capture_output=True, text=True)
    assert result.returncode == 5, result.stderr
    assert not result.stdout
    assert not list(remote.iterdir()), 'partial upload remains after failure'
    assert not list(scratch.iterdir()), 'temporary files remain after failure'
    assert digest(source) == expected
    print('PASS cloned uploads preserve basename and bytes; success and failure clean up')

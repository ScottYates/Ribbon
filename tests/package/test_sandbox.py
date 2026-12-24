"""Starts the service the way the systemd unit does: same command, unprivileged
user, no capabilities, and the unit's real system call filter.

Needs root, systemd-analyze and pyseccomp. Run it with each gunicorn version
that a supported Debian ships (12: gunicorn 20.1, 13: gunicorn 23).
"""
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import pytest

seccomp = pytest.importorskip("pyseccomp")
ROOT = Path(__file__).resolve().parents[2]
UNIT = (ROOT / "conf/systemd.service").read_text()
if os.geteuid() or not shutil.which("systemd-analyze"):
    pytest.skip("needs root and systemd-analyze", allow_module_level=True)


def setting(name):
    return re.findall(rf"^{name}=(.*)$", UNIT, re.M)


def expand(name, seen):
    """Names of the system calls in a systemd group such as @mount."""
    if not name.startswith("@"):
        return {name}
    if name in seen:
        return set()
    seen.add(name)
    text = subprocess.run(["systemd-analyze", "syscall-filter", name], capture_output=True, text=True, check=True).stdout
    words = [x.strip() for x in text.splitlines()[1:] if x.strip() and not x.strip().startswith("#")]
    return set().union(*(expand(w, seen) for w in words))


def blocked():
    out = set()
    for line in setting("SystemCallFilter"):
        assert line.startswith("~"), "this test expects a deny list"
        for group in line[1:].split():
            out |= expand(group, set())
    return out


def test_service_starts_inside_its_sandbox():
    calls = blocked()
    assert "mount" in calls, "the filter should still block something"
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    with tempfile.TemporaryDirectory() as tmp:
        os.chmod(tmp, 0o755)
        shutil.copytree(ROOT / "server", f"{tmp}/app")
        os.mkdir(f"{tmp}/data")
        os.chown(f"{tmp}/data", 65534, 65534)
        env = {"PATH": os.environ["PATH"], "RIBBON_DB": f"{tmp}/data/ribbon.db", "RIBBON_ADMIN": "a",
               "RIBBON_EXTENSIONS": f"{tmp}/app/extensions", "PYTHONDONTWRITEBYTECODE": "1"}

        def confine():
            os.setgroups([])
            os.setgid(65534)
            os.setuid(65534)
            f = seccomp.SyscallFilter(seccomp.ALLOW)
            for c in calls:
                try:
                    f.add_rule(seccomp.ERRNO(1), c)
                except (ValueError, OSError, RuntimeError):
                    pass    # does not exist on this machine
            f.load()

        command = setting("ExecStart")[0].replace("/usr/bin/python3", sys.executable).replace("__PORT__", str(port)).replace('"', "")
        log = open(f"{tmp}/log", "w+")
        p = subprocess.Popen(command.split(), cwd=f"{tmp}/app", env=env, preexec_fn=confine, stdout=log, stderr=log)
        try:
            for _ in range(50):
                try:
                    assert urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz").status == 200
                    break
                except OSError:
                    if p.poll() is not None:
                        break
                    time.sleep(.2)
            log.seek(0)
            assert p.poll() is None, log.read()
            assert urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz").status == 200
        finally:
            if p.poll() is None:
                p.send_signal(signal.SIGTERM)
                p.wait(10)

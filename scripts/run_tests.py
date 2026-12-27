#!/usr/bin/env python3
"""Runs the Python tests in a few processes at once and checks that every test ran."""
import os, re, subprocess, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "tests"), str(ROOT)]

def ids(suite):
    for t in suite:
        if isinstance(t, unittest.TestSuite): yield from ids(t)
        else: yield t.id()

names = sorted(ids(unittest.defaultTestLoader.discover(str(ROOT / "tests"), top_level_dir=str(ROOT))))
n = min(6, os.cpu_count() or 2)
env = {**os.environ, "PYTHONPATH": str(ROOT / "tests")}
jobs = [subprocess.Popen([sys.executable, "-m", "unittest", *names[i::n]], cwd=ROOT, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) for i in range(n) if names[i::n]]
ran, bad = 0, False
for job in jobs:
    out = job.communicate()[0]
    ran += sum(int(x) for x in re.findall(r"^Ran (\d+) test", out, re.M))
    if job.returncode: bad = True; print(out)
print(f"{ran} of {len(names)} Python tests ran")
sys.exit(bad or ran != len(names) or not names)

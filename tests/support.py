"""A small git repo with one wave, for planting faults in."""
import json, os, subprocess, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SYMPHONY = ROOT / "scripts" / "symphony.py"
sys.path.insert(0, str(ROOT / "scripts"))
GUARD = ROOT / "hooks" / "guard.py"
PY = sys.executable
ENV = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
       "GIT_COMMITTER_EMAIL": "t@t", "GIT_CONFIG_GLOBAL": "/dev/null", "PYTHONDONTWRITEBYTECODE": "1"}

def task(**over):
    base = {"id": "A", "issue": 1, "title": "Add doubles", "branch": "feat/1-double", "kind": "feature",
            "criteria": ["Given 2, double returns 4"], "owned": ["src/double.py"], "tests": ["tests/test_double.py"],
            "co_touched": [], "test_cmd": f"{PY} -m unittest tests.test_double", "gate": "unit tests in CI",
            "tier": "mid", "why": "pattern work behind a gate", "risk": [], "approve_tests": False}
    return {**base, **over}

TEST = "import unittest\nfrom src.double import double\nclass T(unittest.TestCase):\n    def test_two(self):\n        self.assertEqual(double(2), 4)\n"
CODE = "def double(n):\n    return n * 2\n"

class Repo(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo = Path(self._tmp.name).resolve() / "repo"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        self.write("src/__init__.py", ""); self.write("tests/__init__.py", "")
        self.write("src/seam.py", "LIMIT = 10\n")
        self.write("src/old.py", "def allowed(n):\n    return n < 3\n")
        self.write(".gitignore", ".claude/worktrees/\n__pycache__/\n")
        self.manifest = {"wave": "W1", "goal": "doubles", "base": "main", "seams": ["src/seam.py"],
                         "gate": f"{PY} -m unittest discover -s tests -t .", "setup": "", "ci_checks": ["ci"], "tasks": [task()]}
        self.git("add", "src", "tests", ".gitignore"); self.git("commit", "-qm", "init")

    def git(self, *args, cwd=None):
        return subprocess.run(["git", *args], cwd=cwd or self.repo, env=ENV, check=True, capture_output=True, text=True).stdout.strip()

    def write(self, path, text, root=None):
        p = (root or self.repo) / path
        p.parent.mkdir(parents=True, exist_ok=True); p.write_text(text)

    def run_cli(self, *args, env=None):
        self.write("docs/waves/W1.json", json.dumps(self.manifest))
        return subprocess.run([PY, str(SYMPHONY), *args], cwd=self.repo, env={**ENV, **(env or {})}, capture_output=True, text=True)

    def start(self):
        r = self.run_cli("worktrees", "docs/waves/W1.json")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.wt = self.repo / ".claude/worktrees/1-double"

    def commit(self, message, files, root=None):
        for path, text in files.items():
            self.write(path, text, root or self.wt)
        self.git("add", *files, cwd=root or self.wt); self.git("commit", "-qm", message, cwd=root or self.wt)

    def good(self):
        self.start()
        self.commit("test: doubles (#1)", {"tests/test_double.py": TEST})
        self.commit("feat: double (#1)", {"src/double.py": CODE})

    def check(self, *extra):
        r = self.run_cli("check", "docs/waves/W1.json", "--task", "A", "--json", *extra)
        self.assertTrue(r.stdout.strip(), r.stderr)
        out = json.loads(r.stdout)["tasks"]["A"]
        return r.returncode, {n for n, v in out["checks"].items() if v["status"] == "fail"}, out

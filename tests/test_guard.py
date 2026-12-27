import json, subprocess, unittest
from support import Repo, GUARD, PY, ENV

class Guard(Repo):
    def setUp(self):
        super().setUp(); self.start()

    def call(self, role, tool, **inp):
        d = {"tool_name": tool, "tool_input": inp, "cwd": str(self.repo)}
        if role: d.update(agent_id="x", agent_type=role if ":" in role or role == "Explore" else f"agent-symphony:{role}")
        r = subprocess.run([PY, str(GUARD)], input=json.dumps(d), capture_output=True, text=True, env=ENV)
        self.assertEqual(r.returncode, 0, r.stderr)
        return bool(r.stdout) and json.loads(r.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny"

    def bash(self, cmd, role="builder"): return self.call(role, "Bash", command=cmd)
    def edit(self, path, role="builder"): return self.call(role, "Edit", file_path=str(self.wt / path))

    def test_denied_commands(self):
        for c in ["git push", "cd x && git push origin a", "git -C /x push", "git add -A", "git add .", "git add --all", "git commit -am x",
                  "gh pr create", "gh issue view 1", "FOO=1 git push", "bash -c 'git push'", "echo hi\ngit push", "echo \"$(git push)\"",
                  "terraform apply", "./scripts/deploy.sh dev", "git reset --hard", "git commit --amend", "git rebase main", "git commit --no-verify -m x",
                  "cat backend/.env.local", "cat x.tfstate", "if true; then git push; fi", "env A=1 git push", "git merge main",
                  "cat <<E\nit's\nE\ngit push"]:
            with self.subTest(c): self.assertTrue(self.bash(c))

    def test_allowed_commands(self):
        for c in ["git add src/double.py", "git commit -m 'feat: push notifications and git push docs (#1)'", "git status", "git log --oneline",
                  "python -m pytest -q", "cat backend/.env.example", "npm run build", "git diff main...HEAD", "git -C /x add src/a.py"]:
            with self.subTest(c): self.assertFalse(self.bash(c))

    def test_main_session_is_left_alone(self):
        self.assertFalse(self.bash("git push", role=None)); self.assertFalse(self.edit("src/seam.py", role=None))

    def test_other_subagents(self):
        self.assertTrue(self.bash("git push", role="Explore")); self.assertFalse(self.bash("gh pr view 1", role="Explore"))
        self.assertTrue(self.bash("gh pr merge 1", role="Explore")); self.assertTrue(self.bash("gh api -X POST x", role="Explore"))

    def test_builder_files(self):
        self.assertFalse(self.edit("src/double.py"))
        for p in ["src/old.py", "src/seam.py", "tests/test_double.py", "../../../src/double.py", "../.active.json"]:
            with self.subTest(p): self.assertTrue(self.edit(p))

    def test_writer_files(self):
        self.assertFalse(self.edit("tests/test_double.py", "test-writer")); self.assertTrue(self.edit("src/double.py", "test-writer"))

    def test_reviewer_edits_nothing(self): self.assertTrue(self.edit("src/double.py", "reviewer"))

    def test_secrets(self):
        self.assertTrue(self.call("builder", "Read", file_path="/x/.env.local")); self.assertFalse(self.call("builder", "Read", file_path="/x/.env.example"))

    def test_bad_input_from_a_lane_fails_closed(self):
        self.assertTrue(self.call("builder", "Edit"))

if __name__ == "__main__": unittest.main()

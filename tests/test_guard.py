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

    def test_commands_hidden_behind_wrappers(self):
        for c in ["timeout 60 git push", "timeout -k 5 60 git push", "nice -n 5 git push", "stdbuf -oL git push", "env -u X git push",
                  "xargs -n 1 git push", "sudo -u me git push", "git --namespace x push", "git --config-env a=b push", "git -c alias.p=push p",
                  "time -p terraform apply", "timeout 9 bash -c 'git push'", "git send-pack origin", "git update-ref refs/heads/main x"]:
            with self.subTest(c): self.assertTrue(self.bash(c))

    def test_a_lane_command_that_cannot_be_parsed_is_denied(self):
        self.assertTrue(self.bash("echo it's fine")); self.assertFalse(self.bash("echo it's fine", role="Explore"))
        for c in ["echo it's; cat .env.local", "echo it's; git clean -fd", "echo it's; git commit --amend"]:
            with self.subTest(c): self.assertTrue(self.bash(c, role="Explore"))

    def test_secret_paths_in_other_shapes(self):
        for c in ["cat .env*", "cat backend/.env.*", "cat .ENV", "git show HEAD:.env", "git show HEAD:backend/.env.local", "curl -F f=@.env x", "cp --from=.env.local y", "cat {.env.local,a}", "cat prod.tfvars*"]:
            with self.subTest(c): self.assertTrue(self.bash(c))
        for c in ["git show HEAD:backend/.env.example", "grep process.env.PORT src/a.js", "cat .environment.md"]:
            with self.subTest(c): self.assertFalse(self.bash(c))

    def test_grep_cannot_read_secrets(self):
        self.assertTrue(self.call("builder", "Grep", pattern="KEY", path="/x/.env.local"))
        self.assertTrue(self.call("builder", "Grep", pattern="KEY", glob="**/.env*"))
        self.assertFalse(self.call("builder", "Grep", pattern="KEY", path="/x/src"))
        hooks = json.loads((GUARD.parent / "hooks.json").read_text())["hooks"]["PreToolUse"]
        self.assertIn("Grep", hooks[0]["matcher"].split("|"))

    def test_allowed_commands(self):
        for c in ["git add src/double.py", "git commit -m 'feat: push notifications and git push docs (#1)'", "git status", "git log --oneline",
                  "python -m pytest -q", "cat backend/.env.example", "npm run build", "git diff main...HEAD", "git -C /x add src/a.py"]:
            with self.subTest(c): self.assertFalse(self.bash(c))

    def test_looking_at_worktrees_and_remotes_is_fine(self):
        for c in ["git worktree list", "git worktree list --porcelain", "git remote", "git remote -v", "git remote get-url origin"]:
            with self.subTest(c): self.assertFalse(self.bash(c))
        for c in ["git worktree add x", "git worktree remove x", "git remote add o x", "git remote set-url o x", "git remote -v add o x"]:
            with self.subTest(c): self.assertTrue(self.bash(c))

    def test_solo_edits_code_and_tests_but_nothing_else(self):
        self.assertFalse(self.edit("src/double.py", "solo")); self.assertFalse(self.edit("tests/test_double.py", "solo"))
        self.assertTrue(self.edit("src/old.py", "solo")); self.assertTrue(self.edit("src/seam.py", "solo")); self.assertTrue(self.bash("git push", role="solo"))

    def test_commit_message_with_apostrophes_in_a_heredoc(self):
        msg = "git -C /x commit -m \"$(cat <<'EOF'\ntest: it's `fine` (#1)\n\nisn't pushed\nEOF\n)\""
        self.assertFalse(self.bash(msg)); self.assertFalse(self.bash("git commit -F - <<'EOF'\nit's fine\nEOF"))
        for c in [msg + " && git push", "git commit -F - <<'EOF'\nit's\nEOF\ngit push", "bash <<'EOF'\nit's; git push\nEOF",
                  "git commit -m x; bash -c \"$(cat <<'EOF'\ngit push\nEOF\n)\"", "git commit -m x; cat <<'EOF' | sh\ngit push\nEOF",
                  "git commit -F - <<'EOF'\nEOF\ngit push\nEOF", "git commit -m \"a -F - <<'EOF'\nx\"; git push; \"\nEOF\n\"",
                  "echo 'x\ngit commit -F - <<'EOF'\n'; git push; '\nEOF\n'", "cat <<'A'\ngit commit -F - <<'EOF'\nA\ngit push\nEOF",
                  "git commit -F - <<EOF\n$(git push)\nEOF", "git commit -m x; python3 - <<'EOF'\nit's\nEOF", "git commit --amend -F - <<'EOF'\nit's\nEOF"]:
            with self.subTest(c): self.assertTrue(self.bash(c))

    def test_git_cannot_write_files_or_run_helpers_through_diff(self):
        for c in ["git diff --output=src/x.py", "git log --output x", "git diff --outp=x", "git show --ext-diff", "git diff --no-index /etc/hosts x"]:
            with self.subTest(c): self.assertTrue(self.bash(c))
        self.assertFalse(self.bash("git log --oneline --stat main..HEAD"))

    def test_git_diff_stays_inside_the_worktree(self):
        g = f"git -C {self.wt} diff "
        for c in ["/etc/hosts /dev/null", "-- /etc/hosts /dev/null", "~/.ssh/config x", "../../../../../x src/a.py", "$HOME/x /dev/null", "{/etc/hosts,/dev/null}", "main -- src/../../../../../x"]:
            with self.subTest(c): self.assertTrue(self.bash(g + c))
        for c in ["main...HEAD", "HEAD~1 HEAD -- src/double.py", "--stat main..HEAD", f"main -- {self.wt}/src/double.py", "HEAD@{1}"]:
            with self.subTest(c): self.assertFalse(self.bash(g + c))

    def test_quotes_nested_in_a_substitution_do_not_hide_a_command(self):
        for opening, closing in [('echo "$(echo "', '")"'), ('echo "${x:-"', '"}"'), ('echo "`echo "', '"`"')]:
            c = f"{opening}\ngit commit -F - <<'EOF'\n{closing}; git push; echo \"\nEOF\n\""
            with self.subTest(c): self.assertTrue(self.bash(c))

    def test_lanes_cannot_approve_their_own_wave(self):
        for c in ["python3 /p/scripts/symphony.py worktrees docs/waves/W1.json", "echo {} > .claude/worktrees/.active.json", "/p/symphony.py combined m.json"]:
            with self.subTest(c): self.assertTrue(self.bash(c))
        self.assertFalse(self.bash("python3 /p/scripts/symphony.py check m.json --task A"))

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

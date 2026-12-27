import json, subprocess, unittest
from support import Repo, task, TEST, CODE, PY, ENV

class Validate(Repo):
    def problems(self):
        r = self.run_cli("validate", "docs/waves/W1.json")
        return r.returncode, r.stdout + r.stderr

    def expect(self, text):
        code, out = self.problems()
        self.assertEqual(code, 1, out); self.assertIn(text, out)

    def test_good_manifest_passes(self):
        code, out = self.problems(); self.assertEqual(code, 0, out)

    def test_mid_tier_needs_a_gate(self):
        self.manifest["tasks"][0]["gate"] = ""; self.expect("names no gate")

    def test_owned_overlap_is_refused_until_declared(self):
        b = task(id="B", issue=2, branch="feat/2-b", owned=["src/**"], tests=["tests/test_b.py"])
        self.manifest["tasks"].append(b); self.expect("both own")
        for t in self.manifest["tasks"]: t["co_touched"] = ["src/double.py"]
        b["owned"] = ["src/b.py"]; self.manifest["tasks"][0]["owned"] = ["src/a.py"]
        self.assertEqual(self.problems()[0], 0)

    def test_owning_a_seam_is_refused(self):
        self.manifest["tasks"][0]["owned"] = ["src/*.py"]; self.expect("seam")

    def test_seam_must_be_on_base(self):
        self.manifest["seams"] = ["src/missing.py"]; self.expect("not on main")

    def test_risk_needs_test_approval(self):
        self.manifest["tasks"][0]["risk"] = ["auth"]; self.expect("approve_tests")

    def test_characterize_needs_mutations(self):
        self.manifest["tasks"][0]["kind"] = "characterize"; self.expect("mutations")

    def test_one_issue_one_branch(self):
        self.manifest["tasks"].append(task(id="B", branch="feat/1-other", owned=["src/b.py"], tests=["tests/test_b.py"]))
        self.expect("same issue")

    def test_four_tasks_are_too_many(self):
        self.manifest["tasks"] = [task(id=c, issue=i, branch=f"feat/{i}-x", owned=[f"src/{c}.py"], tests=[f"tests/test_{c}.py"]) for i, c in enumerate("ABCD", 1)]
        self.expect("at most 3")

    def test_branch_must_carry_the_issue(self):
        self.manifest["tasks"][0]["branch"] = "feat/9-double"; self.expect("branch")

class Check(Repo):
    def test_clean_branch_passes(self):
        self.good(); code, failed, out = self.check()
        self.assertEqual((code, failed), (0, set()), out)

    def test_branch_is_restored_after_the_red_run(self):
        self.good(); self.check()
        self.assertEqual(self.git("branch", "--show-current", cwd=self.wt), "feat/1-double")

    def test_edit_outside_owned_files(self):
        self.good(); self.commit("feat: more (#1)", {"src/old.py": "x = 1\n"})
        self.assertIn("scope", self.check()[1])

    def test_seam_edit(self):
        self.good(); self.commit("feat: seam (#1)", {"src/seam.py": "LIMIT = 11\n"})
        self.assertIn("seams", self.check()[1])

    def test_builder_weakening_a_test(self):
        self.good(); self.commit("fix: t (#1)", {"tests/test_double.py": TEST.replace("double(2), 4", "1, 1")})
        self.assertIn("tests_unchanged", self.check()[1])

    def test_new_skip(self):
        self.start()
        self.commit("test: d (#1)", {"tests/test_double.py": TEST.replace("    def test_two", "    @unittest.skip('x')\n    def test_no(self): pass\n    def test_two")})
        self.commit("feat: d (#1)", {"src/double.py": CODE})
        self.assertIn("skips", self.check()[1])

    def test_single_commit(self):
        self.start(); self.commit("feat: all at once (#1)", {"tests/test_double.py": TEST, "src/double.py": CODE})
        self.assertIn("commits", self.check()[1])

    def test_never_red(self):
        self.start()
        self.commit("test: d (#1)", {"tests/test_double.py": "import unittest\nclass T(unittest.TestCase):\n    def test_x(self): self.assertTrue(True)\n"})
        self.commit("feat: d (#1)", {"src/double.py": CODE})
        self.assertIn("red", self.check()[1])

    def test_missing_command_is_not_red(self):
        self.manifest["tasks"][0]["test_cmd"] = "no-such-runner"; self.good()
        self.assertTrue({"red", "green"} <= self.check()[1])

    def test_rewritten_red_commit(self):
        self.start(); self.commit("test: d (#1)", {"tests/test_double.py": TEST})
        sha = self.git("rev-parse", "HEAD", cwd=self.wt)
        self.git("commit", "-q", "--amend", "-m", "test: d again (#1)", cwd=self.wt)
        self.commit("feat: d (#1)", {"src/double.py": CODE})
        self.assertIn("red", self.check("--red-sha", f"A={sha}")[1])

    def test_approved_tests_must_be_named(self):
        self.manifest["tasks"][0].update(risk=["auth"], approve_tests=True); self.good()
        self.assertIn("red", self.check()[1])
        sha = self.git("rev-parse", "HEAD~1", cwd=self.wt)
        code, failed, out = self.check("--red-sha", f"A={sha}"); self.assertEqual((code, failed), (0, set()), out)

    def test_check_takes_only_the_active_manifest(self):
        self.good(); self.write("other.json", json.dumps({**self.manifest, "gate": "true"}))
        r = self.run_cli("check", "other.json"); self.assertEqual(r.returncode, 1); self.assertIn("active", r.stderr)

    def test_check_refuses_a_manifest_edited_after_approval(self):
        self.good(); self.manifest["tasks"][0]["test_cmd"] = "true"
        r = self.run_cli("check", "docs/waves/W1.json"); self.assertEqual(r.returncode, 1); self.assertIn("changed", r.stderr)
        self.start(); self.assertNotIn("changed", self.run_cli("check", "docs/waves/W1.json").stderr)

    def test_check_needs_an_approved_wave(self):
        self.good(); (self.repo / ".claude/worktrees/.active.json").unlink()
        r = self.run_cli("check", "docs/waves/W1.json"); self.assertEqual(r.returncode, 1); self.assertIn("worktrees", r.stderr)

    def test_unknown_task_in_red_sha(self):
        self.good()
        self.assertNotEqual(self.run_cli("check", "docs/waves/W1.json", "--red-sha", "Z=abc").returncode, 0)

    def test_builder_adding_a_test_commit(self):
        self.start(); self.commit("test: d (#1)", {"tests/test_double.py": TEST})
        sha = self.git("rev-parse", "HEAD", cwd=self.wt)
        self.commit("test: weaker (#1)", {"tests/test_double.py": TEST.replace("4", "double(2)")})
        self.commit("feat: d (#1)", {"src/double.py": CODE})
        self.assertIn("red", self.check("--red-sha", f"A={sha}")[1])

    def test_red_commit_taken_from_the_branch_is_flagged(self):
        self.good(); self.assertEqual(self.check()[2]["checks"]["red_source"]["status"], "warn")

    def test_failures_stay_in_the_history(self):
        self.start(); self.commit("test: d (#1)", {"tests/test_double.py": TEST}); self.check()
        self.commit("feat: d (#1)", {"src/double.py": CODE}); self.check()
        rows = [json.loads(l) for l in (self.repo / ".claude/worktrees/.history.jsonl").read_text().splitlines()]
        self.assertEqual([r["passed"] for r in rows], [False, True]); self.assertIn("green", rows[0]["failed"]); self.assertEqual((rows[1]["level"], rows[1]["code_lines"]), ("standard", 2))

    def test_mutations_do_not_count_if_the_suite_breaks_meanwhile(self):
        self.characterize("self.assertTrue(allowed(2)); self.assertFalse(allowed(3))")
        flag = self.repo / "used"  # passes once, then fails whatever the code does, like a database that went away
        t = self.manifest["tasks"][0]; t["test_cmd"] = f"test ! -e {flag} && touch {flag} && {t['test_cmd']}"; self.start()
        self.assertIn("mutations", self.check()[1])

    def warned(self, name): return self.check()[2]["checks"].get(name, {}).get("status") == "warn"

    def test_far_more_test_than_code_is_flagged(self):
        self.start(); self.commit("test: d (#1)", {"tests/test_double.py": TEST + "".join(f"    # case {n}\n" for n in range(150))})
        self.commit("feat: d (#1)", {"src/double.py": CODE}); self.assertTrue(self.warned("test_size"))

    def test_tests_that_read_docs_are_flagged(self):
        self.start(); self.commit("test: d (#1)", {"tests/test_double.py": TEST + "    def test_doc(self): open('README.md')\n"})
        self.commit("feat: d (#1)", {"src/double.py": CODE}); self.assertTrue(self.warned("prose_tests"))

    def test_ordinary_tests_are_not_flagged(self):
        self.good(); self.assertFalse(self.warned("test_size") or self.warned("prose_tests"))

    def test_light_task_that_outgrew_its_level(self):
        self.manifest["tasks"][0]["level"] = "light"; self.start(); self.commit("test: d (#1)", {"tests/test_double.py": TEST})
        self.commit("feat: d (#1)", {"src/double.py": CODE + "".join(f"X{n} = {n}\n" for n in range(160))})
        self.assertIn("level", self.check()[1])

    def test_uncommitted_work(self):
        self.good(); self.write("src/double.py", "oops", self.wt)
        self.assertIn("clean", self.check()[1])

    def test_gate_weakened_in_workflow(self):
        self.manifest["tasks"][0]["owned"].append(".github/workflows/ci.yml"); self.good()
        self.commit("ci: x (#1)", {".github/workflows/ci.yml": "steps:\n  - run: x\n    continue-on-error: true\n"})
        self.assertIn("skips", self.check()[1])

    def test_added_tests_before_the_code_are_still_red(self):
        self.start(); self.commit("test: d (#1)", {"tests/test_double.py": TEST})
        self.commit("test: d zero (#1)", {"tests/test_double.py": TEST + "    def test_zero(self): self.assertEqual(double(0), 0)\n"})
        self.commit("feat: d (#1)", {"src/double.py": CODE})
        code, failed, out = self.check(); self.assertEqual((code, failed), (0, set()), out)

    def test_red_stage_alone(self):
        self.start(); self.commit("test: d (#1)", {"tests/test_double.py": TEST})
        code, failed, out = self.check("--stage", "red"); self.assertEqual((code, failed), (0, set()), out)

    def test_large_diff_warns_only(self):
        self.good(); self.commit("feat: big (#1)", {"src/double.py": CODE + "# x\n" * 500})
        code, failed, out = self.check()
        self.assertEqual(code, 0); self.assertEqual(out["checks"]["size"]["status"], "warn")

    def test_suite_that_did_not_run(self):
        self.manifest["tasks"][0]["ran_pattern"] = "Ran [5-9] tests"; self.good()
        self.assertIn("ran", self.check()[1])

    def characterize(self, body):
        self.manifest["tasks"] = [task(kind="characterize", owned=[], test_cmd=f"{PY} -m unittest tests.test_double",
            mutations=[{"file": "src/old.py", "find": "n < 3", "replace": "True"}])]
        self.start()
        self.commit("test: limit (#1)", {"tests/test_double.py": f"import unittest\nfrom src.old import allowed\nclass T(unittest.TestCase):\n    def test_l(self): {body}\n"})

    def test_characterize_catches_mutation(self):
        self.characterize("self.assertFalse(allowed(3))")
        code, failed, out = self.check(); self.assertEqual((code, failed), (0, set()), out)
        self.assertEqual(self.git("status", "--porcelain", cwd=self.wt), "")

    def test_characterize_that_proves_nothing(self):
        self.characterize("self.assertTrue(allowed(1))")
        self.assertIn("mutations", self.check()[1])

class Combined(Repo):
    def test_green_alone_broken_together(self):
        b = task(id="B", issue=2, branch="feat/2-b", owned=["src/b.py"], tests=["tests/test_b.py"], test_cmd=f"{PY} -m unittest tests.test_b")
        self.manifest["tasks"].append(b); self.good()
        wtb = self.repo / ".claude/worktrees/2-b"
        self.commit("test: b (#2)", {"tests/test_b.py": "import unittest, os\nclass T(unittest.TestCase):\n    def test_b(self): self.assertFalse(os.path.exists('src/double.py'))\n"}, wtb)
        self.assertEqual(self.run_cli("combined", "docs/waves/W1.json", "--tasks", "A").returncode, 0)
        self.assertEqual(self.run_cli("combined", "docs/waves/W1.json", "--tasks", "A,B").returncode, 1)
        self.assertNotIn("_combined", self.git("worktree", "list"))

class Ci(Repo):
    def ci(self, checks, head=None, prs=None, **pr):
        self.good(); bin_ = self.repo.parent / "bin"; bin_.mkdir(exist_ok=True)
        head = head or self.git("rev-parse", "feat/1-double")
        view = {"headRefOid": head, "headRefName": "feat/1-double", "baseRefName": "main", "body": "Closes #1", "isDraft": False, **pr}
        prs = prs if prs is not None else [{"number": 7, "state": "OPEN", "headRefName": "feat/1-double"}]
        (bin_ / "gh").write_text(f"#!/bin/sh\ncase \"$*\" in *checks*) echo '{json.dumps(checks)}';; *list*'state all'*) echo '{json.dumps(prs)}';; *list*) echo '[]';; *view*) echo '{json.dumps(view)}';; esac\n")
        (bin_ / "gh").chmod(0o755)
        return self.run_cli("ci", "docs/waves/W1.json", "--task", "A", "--pr", "7", env={"PATH": f"{bin_}:{ENV['PATH']}"}).returncode

    def test_explicit_pass(self): self.assertEqual(self.ci([{"name": "ci", "bucket": "pass"}]), 0)
    def test_failing_check_hidden_by_a_passing_one_of_the_same_name(self):
        self.assertEqual(self.ci([{"name": "ci", "bucket": "fail"}, {"name": "ci", "bucket": "pass"}]), 1)
    def test_pr_must_close_its_issue(self):
        ok = [{"name": "ci", "bucket": "pass"}]
        self.assertEqual(self.ci(ok, body="Closes #12"), 1)
    def test_pr_targets_the_base(self): self.assertEqual(self.ci([{"name": "ci", "bucket": "pass"}], baseRefName="feat/2-b"), 1)
    def test_one_pr_per_branch(self):
        self.assertEqual(self.ci([{"name": "ci", "bucket": "pass"}], prs=[{"number": n, "state": s, "headRefName": "feat/1-double"} for n, s in ((7, "OPEN"), (5, "MERGED"))]), 1)
    def test_one_open_pr_at_a_time(self):
        self.manifest["tasks"].append(task(id="B", issue=2, branch="feat/2-b", owned=["src/b.py"], tests=["tests/test_b.py"]))
        self.assertEqual(self.ci([{"name": "ci", "bucket": "pass"}], prs=[{"number": 7, "state": "OPEN", "headRefName": "feat/1-double"}, {"number": 8, "state": "OPEN", "headRefName": "feat/2-b"}]), 1)
    def test_pending(self): self.assertEqual(self.ci([{"name": "ci", "bucket": "pending"}]), 1)
    def test_no_checks(self): self.assertEqual(self.ci([]), 1)
    def test_required_check_missing(self): self.assertEqual(self.ci([{"name": "other", "bucket": "pass"}]), 1)
    def test_next_merge_waits_for_the_gate(self):
        b = task(id="B", issue=2, branch="feat/2-b", owned=["src/b.py"], tests=["tests/test_b.py"])
        self.manifest["tasks"].append(b); passing = [{"name": "ci", "bucket": "pass"}]
        self.assertEqual(self.ci(passing), 0)
        self.commit("test: b (#2)", {"tests/test_b.py": "import unittest\nclass T(unittest.TestCase):\n    def test_b(self): self.assertTrue(True)\n"}, self.repo / ".claude/worktrees/2-b")
        self.git("merge", "-q", "--no-ff", "-m", "b", "feat/2-b")
        env = {"PATH": f"{self.repo.parent / 'bin'}:{ENV['PATH']}"}
        again = lambda: self.run_cli("ci", "docs/waves/W1.json", "--task", "A", "--pr", "7", env=env)
        self.assertIn("combined gate", again().stdout)
        self.assertEqual(self.run_cli("combined", "docs/waves/W1.json").returncode, 0)
        self.assertEqual(again().returncode, 0)

    def test_other_sha(self): self.assertEqual(self.ci([{"name": "ci", "bucket": "pass"}], "f" * 40), 1)

class Status(Repo):
    def next(self):
        return self.run_cli("status", "docs/waves/W1.json", "--offline").stdout
    def test_each_step(self):
        self.assertIn("worktrees", self.next())
        self.start(); self.assertIn("build", self.next())
        self.write("tests/test_double.py", TEST, self.wt); self.assertIn("uncommitted", self.next())
        self.commit("test: d (#1)", {"tests/test_double.py": TEST}); self.assertIn("green", self.next())
        self.commit("feat: d (#1)", {"src/double.py": CODE}); self.assertIn("check", self.next())
        self.check(); self.assertIn("rule", self.next())
        self.git("merge", "-q", "--no-ff", "-m", "m", "feat/1-double"); self.assertIn("retro", self.next())

    def test_worktrees_must_be_ignored(self):
        self.write(".gitignore", "nothing\n")
        self.assertEqual(self.run_cli("worktrees", "docs/waves/W1.json").returncode, 1)

class Args(Repo):
    def test_args_carry_the_lane(self):
        self.start(); r = self.run_cli("args", "docs/waves/W1.json", "--stage", "all")
        t = json.loads(r.stdout)["tasks"][0]
        self.assertEqual((t["worktree"], t["model"]), (str(self.wt), "sonnet"))

    def test_green_on_an_approved_task_needs_the_sha(self):
        self.manifest["tasks"][0].update(risk=["auth"], approve_tests=True); self.start()
        go = lambda *x: self.run_cli("args", "docs/waves/W1.json", "--stage", "green", *x)
        self.assertNotEqual(go().returncode, 0)
        self.assertEqual(json.loads(go("--red-sha", "A=abc").stdout)["tasks"][0]["red_sha"], "abc")

if __name__ == "__main__": unittest.main()

import json, subprocess, unittest
from support import Repo, ROOT, PY, task
import levels

def facts(**over):
    return {"issue": 1, "title": "t", "files": ["src/a.py"], "code_lines": 10, "risk": [], "unknowns": [], "owner_questions": [], "changes": [], "gate": "unit tests", **over}

class Levels(unittest.TestCase):
    def level(self, **over): return levels.classify(facts(**over))[0]

    def test_one_small_file_is_direct(self): self.assertEqual(self.level(), "direct")
    def test_a_few_files_are_light(self): self.assertEqual(self.level(files=["a.py", "b.py", "c.py"], code_lines=30), "light")
    def test_more_code_in_one_file_is_light(self): self.assertEqual(self.level(code_lines=60), "light")
    def test_wide_or_long_work_is_standard(self):
        self.assertEqual(self.level(files=[f"src/{n}.py" for n in "abcdef"]), "standard")
        self.assertEqual(self.level(code_lines=200), "standard")
    def test_declared_risk_is_standard_however_small(self): self.assertEqual(self.level(code_lines=1, risk=["auth"]), "standard")
    def test_missing_gate_is_standard(self): self.assertEqual(self.level(gate=""), "standard")
    def test_contract_change_is_standard(self): self.assertEqual(self.level(changes=["dependency"]), "standard")
    def test_open_question_needs_a_spike(self): self.assertEqual(self.level(unknowns=["is the new model accurate?"]), "spike")
    def test_a_question_the_owner_can_answer_now_is_not_a_spike(self): self.assertEqual(self.level(owner_questions=["keep the year?"]), "direct")

    def test_sensitive_paths_count_even_if_the_agent_does_not_say_so(self):
        for path in ["backend/app/auth.py", "src/login/form.tsx", "db/migrations/004.sql", "backend/schema.sql", ".github/workflows/ci.yml", "terraform/main.tf", "lib/payments.ts", "src/session_token.py", "Dockerfile"]:
            with self.subTest(path):
                level, why = levels.classify(facts(files=[path])); self.assertEqual(level, "standard"); self.assertIn(path, " ".join(why))
    def test_ordinary_paths_are_not_sensitive(self):
        for path in ["src/author.py", "docs/tokens-of-thanks.md", "components/Table.tsx", "lib/authority.ts"]:
            with self.subTest(path): self.assertEqual(self.level(files=[path]), "direct")

    def test_missing_facts_never_make_work_lighter(self):
        for bad in [{"files": []}, {"code_lines": None}]:
            with self.subTest(bad): self.assertEqual(self.level(**bad), "standard")
    def test_every_level_gives_its_reasons(self):
        for over in [{}, {"code_lines": 60}, {"risk": ["auth"]}, {"unknowns": ["x"]}]: self.assertTrue(levels.classify(facts(**over))[1])
    def test_bad_types_are_refused(self):
        with self.assertRaises(ValueError): levels.classify(facts(code_lines="ten"))
        with self.assertRaises(ValueError): levels.classify(facts(files="a.py"))

class Commands(Repo):
    def cli(self, data):
        self.write("facts.json", json.dumps(data)); return self.run_cli("classify", "facts.json")
    def test_classify_prints_a_level_and_reason_for_each_issue(self):
        r = self.cli({"issues": [facts(), facts(issue=2, risk=["auth"])]}); self.assertEqual(r.returncode, 0, r.stderr)
        self.assertRegex(r.stdout, r"#1 .*direct"); self.assertRegex(r.stdout, r"#2 .*standard"); self.assertIn("auth", r.stdout)
    def test_owner_questions_are_printed_before_the_work_starts(self):
        self.assertIn("Ask first: keep the year?", self.cli({"issues": [facts(owner_questions=["keep the year?"])]}).stdout)
    def test_classify_refuses_bad_facts(self): self.assertNotEqual(self.cli({"issues": [{"issue": 1}]}).returncode, 0)

    def problems(self, **over):
        self.manifest["tasks"] = [task(**over)]; r = self.run_cli("validate", "docs/waves/W1.json"); return r.returncode, r.stdout
    def test_light_task_passes(self): self.assertEqual(self.problems(level="light")[0], 0)
    def test_light_is_refused_for_sensitive_work(self):
        code, out = self.problems(level="light", owned=["src/auth.py"]); self.assertEqual(code, 1); self.assertIn("standard", out)
    def test_owner_can_rule_a_wide_task_light_but_not_a_risky_one(self):
        wide = [f"src/{n}.py" for n in "abcdef"]
        self.assertEqual(self.problems(level="light", owned=wide)[0], 1)
        self.assertEqual(self.problems(level="light", owned=wide, level_ruling="owner: mechanical rename")[0], 0)
        self.assertEqual(self.problems(level="light", owned=["src/auth.py"], level_ruling="owner: trust me")[0], 1)
    def test_shared_sensitive_file_counts(self): self.assertEqual(self.problems(level="light", co_touched=["src/auth.py"])[0], 1)
    def test_light_task_that_changed_a_sensitive_file_fails_even_with_a_ruling(self):
        self.manifest["tasks"] = [task(level="light", owned=["src/*.py"], level_ruling="owner: fine")]; self.manifest["seams"] = []; self.start()
        self.commit("test: d (#1)", {"tests/test_double.py": "import unittest\n"}); self.commit("feat: d (#1)", {"src/auth.py": "x = 1\n"})
        self.assertIn("level", self.check()[1])
    def test_unknown_level(self): self.assertEqual(self.problems(level="tiny")[0], 1)

    def test_permissions_cover_the_commands_and_no_push(self):
        self.manifest["tasks"][0]["test_cmd"] = "cd src && npm test"; self.start()
        rules = json.loads(self.run_cli("permissions", "docs/waves/W1.json").stdout)
        self.assertTrue([r for r in rules if r.endswith(f"check {self.repo}/docs/waves/W1.json *)")]); self.assertFalse([r for r in rules if r.endswith("check *)")])
        self.assertIn("Bash(npm test)", rules); self.assertIn(f"Bash(git -C {self.wt} commit *)", rules)
        self.assertFalse([r for r in rules if "push" in r or r in ("Bash", "Bash(*)", "Bash(git *)", f"Bash(git -C {self.wt} *)")])

class Version(unittest.TestCase):
    def test_changelog_leads_with_the_plugin_version(self):
        import re
        version = json.loads((ROOT / ".claude-plugin/plugin.json").read_text())["version"]
        entries = re.findall(r"^## (\S+) - \d{4}-\d\d-\d\d$", (ROOT / "CHANGELOG.md").read_text(), re.M)
        self.assertEqual(entries[0], version); self.assertEqual(len(entries), len(set(entries)))

if __name__ == "__main__": unittest.main()

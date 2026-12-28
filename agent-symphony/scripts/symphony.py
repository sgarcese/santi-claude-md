#!/usr/bin/env python3
"""Decides whether a wave's work passes. Run it yourself at every stop; an agent's word isn't a result.

  classify   FACTS                         how much process each issue gets, from the triage workflow's facts
  validate   MANIFEST                      is the plan safe to run in parallel?
  worktrees  MANIFEST                      one branch and worktree per task
  check      MANIFEST [--task A] [--stage red|green] [--red-sha A=SHA] [--json]
             --red-sha is the test commit you approved, or the one the build workflow returned
  combined   MANIFEST [--tasks A,B]        merge branches in a scratch worktree, run the full gate
  ci         MANIFEST --task A --pr N      one PR for the branch, closing its issue, with an explicit CI pass on its SHA
  args       MANIFEST [--task A] [--stage all|red|green] [--red-sha A=SHA]   input for the build workflow
  permissions MANIFEST                     permission rules the agents need, for the owner to review
  status     [MANIFEST] [--offline]        where the wave is, and the next step

Only the standard library. Test, setup and gate commands come from the manifest the owner approved.
"""
import hashlib, argparse, json, re, subprocess, sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from globs import is_literal, matches, overlap  # noqa: E402
import levels  # noqa: E402

MAX_TASKS, MAX_LINES, TIMEOUT = 3, 400, 900
WORKTREES = ".claude/worktrees"
SKIP = re.compile(r"\.(?:skip|only|todo)\(|\b(?:xit|xdescribe)\(|@(?:unittest|pytest\.mark)\.(?:skip|xfail)\w*|\bpytest\.(?:skip|xfail)\(|self\.skipTest\(")
LOCKFILE = re.compile(r"(^|/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum)$")
GATE_OFF = re.compile(r"continue-on-error:\s*true|\|\|\s*true")
SKIPPED_OUTPUT = re.compile(r"\b[1-9]\d*\s+skipped\b|\bskipped[= ]+[1-9]\d*", re.I)

class Problem(Exception):
    pass

def run(argv, cwd, check=True):
    r = subprocess.run(argv, cwd=cwd, capture_output=True, text=True)
    if check and r.returncode: raise Problem(f"{' '.join(argv)}: {r.stderr.strip() or r.stdout.strip()}")
    return r

def git(cwd, *args, check=True):
    return run(["git", *args], cwd, check).stdout.rstrip("\n")

def shell(command, cwd):
    """Runs a manifest command; returns its exit code and all output."""
    try:
        r = subprocess.run(command, cwd=cwd, shell=True, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=TIMEOUT)
        return r.returncode, r.stdout
    except subprocess.TimeoutExpired:
        return 124, f"timed out after {TIMEOUT}s"

def tail(text, n=8):
    return "\n".join(text.strip().splitlines()[-n:])

def main_checkout():
    common = git(Path.cwd(), "rev-parse", "--path-format=absolute", "--git-common-dir")
    return Path(common).parent

def lane(root, task):
    return root / WORKTREES / task["branch"].split("/", 1)[1]

def on_base(root, base, path):
    return run(["git", "cat-file", "-e", f"{base}:{path}"], root, check=False).returncode == 0

# ---- validate

def problems(m, root):
    out = []
    tasks = m.get("tasks") or []
    if not 1 <= len(tasks) <= MAX_TASKS: out.append(f"a wave has 1 to 3 tasks, at most {MAX_TASKS}; this has {len(tasks)}")
    for key in ("wave", "goal", "base", "gate"):
        if not m.get(key): out.append(f"manifest has no {key}")
    if not m.get("ci_checks"): out.append("manifest names no ci_checks")
    for seam in m.get("seams", []):
        if is_literal(seam) and not on_base(root, m.get("base", "main"), seam): out.append(f"seam {seam} is not on {m.get('base')}; merge the seams first")
    for key in ("id", "issue", "branch"):
        seen = [t.get(key) for t in tasks]
        if len(set(seen)) != len(seen): out.append(f"two tasks share the same {key}")
    for t in tasks:
        name = f"task {t.get('id')}"
        if not re.fullmatch(rf"(feat|fix|docs|chore|infra|test|refactor)/{t.get('issue')}-[a-z0-9][a-z0-9-]*", t.get("branch", "")): out.append(f"{name}: branch must be <type>/{t.get('issue')}-<slug>")
        if not 1 <= len(t.get("criteria", [])) <= 5: out.append(f"{name}: needs 1 to 5 acceptance criteria")
        for key in ("tests", "test_cmd", "why"):
            if not t.get(key): out.append(f"{name}: no {key}")
        if t.get("tier") not in ("mid", "top"): out.append(f"{name}: tier is mid or top")
        if t.get("tier") == "mid" and not t.get("gate"): out.append(f"{name}: mid tier but names no gate that would catch a wrong turn")
        out += level_problems(t, name)
        if t.get("risk") and not t.get("approve_tests"): out.append(f"{name}: touches {', '.join(t['risk'])}, so approve_tests must be true")
        if t.get("kind") == "characterize":
            if not t.get("mutations"): out.append(f"{name}: tests for existing code need mutations that must make them fail")
        elif t.get("kind") != "feature": out.append(f"{name}: kind is feature or characterize")
        elif not t.get("owned"): out.append(f"{name}: owns no files")
        for mine in t.get("owned", []) + t.get("tests", []) + t.get("co_touched", []):
            for seam in m.get("seams", []):
                if overlap(mine, seam): out.append(f"{name}: {mine} covers the seam {seam}")
    for i, a in enumerate(tasks):
        for b in tasks[i + 1:]:
            for x in a.get("owned", []) + a.get("tests", []):
                for y in b.get("owned", []) + b.get("tests", []):
                    if overlap(x, y): out.append(f"tasks {a['id']} and {b['id']} both own {x} / {y}; split them, or declare the file co_touched in both")
    return out

def level_problems(t, name):
    level = t.get("level", "standard")
    if level not in ("light", "standard"): return [f"{name}: level is light or standard. Direct work needs no wave, and a spike comes before one"]
    if level == "standard": return []
    facts = {"files": (t.get("owned") or t.get("tests", [])) + t.get("co_touched", []), "code_lines": t.get("estimated_lines", 0), "risk": t.get("risk", []), "unknowns": [], "owner_questions": [], "changes": t.get("changes", []), "gate": t.get("gate")}
    return [f"{name}: needs level standard: {why}" for need, why, hard in levels.reasons(facts) if need == "standard" and (hard or not t.get("level_ruling"))]

# ---- check

def count(pattern, root, ref, paths):
    return sum(len(pattern.findall(run(["git", "show", f"{ref}:{p}"], root, check=False).stdout)) for p in paths)

def check_task(m, t, root, stage, red_sha=None):
    wt, checks = lane(root, t), {}
    def record(name, ok, detail="", warn=False):
        checks[name] = {"status": "pass" if ok else "warn" if warn else "fail", "detail": detail}
    if not wt.exists():
        record("worktree", False, f"{wt} does not exist"); return checks, None, {}
    dirty = git(wt, "status", "--porcelain")
    record("clean", not dirty, dirty)
    branch = git(wt, "branch", "--show-current")
    record("branch", branch == t["branch"], branch or "detached")
    head = git(wt, "rev-parse", "HEAD")
    if dirty or branch != t["branch"]: return checks, head, {}
    base = git(wt, "merge-base", m["base"], "HEAD")
    log = [l.split("\t", 1) for l in git(wt, "log", "--reverse", "--format=%H\t%s", f"{base}..HEAD").splitlines()]
    changed = [p for p in git(wt, "diff", "--name-only", "--no-renames", f"{base}..HEAD").splitlines() if p]
    characterize = t["kind"] == "characterize"
    allowed = t["tests"] if stage == "red" and not characterize else t["owned"] + t["tests"] + t.get("co_touched", [])
    outside = [p for p in changed if not matches(p, allowed)]
    record("scope", bool(changed) and not outside, "outside the task: " + ", ".join(outside) if outside else "" if changed else "no changes")
    seams = [p for p in changed if matches(p, m.get("seams", []))]
    record("seams", not seams, ", ".join(seams))
    need = 1 if characterize or stage == "red" else 2
    tests_first = bool(log) and log[0][1].startswith("test")
    record("commits", len(log) >= need and tests_first, f"{len(log)} commits; the first must be 'test:'" + (f", got {log[0][1]!r}" if log else ""))
    suspects = [p for p in changed if matches(p, t["tests"]) or re.search(r"(^|/)(tests?|__tests__|\.github)/|\.(test|spec)\.|conftest|(vitest|jest|playwright)\.config|pytest\.ini", p)]
    grew = [f"{label} {count(rx, wt, base, suspects)} -> {count(rx, wt, 'HEAD', suspects)}" for label, rx in (("skip markers", SKIP), ("disabled gates", GATE_OFF)) if count(rx, wt, "HEAD", suspects) > count(rx, wt, base, suspects)]
    sizes = {"code_lines": 0, "test_lines": 0}
    for plus, minus, path in (l.split("\t", 2) for l in git(wt, "diff", "--numstat", "--no-renames", f"{base}..HEAD").splitlines()):
        if plus != "-" and not LOCKFILE.search(path): sizes["test_lines" if matches(path, t["tests"]) else "code_lines"] += int(plus) + int(minus)
    code_lines, test_lines = sizes["code_lines"], sizes["test_lines"]
    record("size", code_lines + test_lines <= MAX_LINES, f"{code_lines + test_lines} changed lines", warn=True)
    if t.get("level") == "light":
        touchy = [p for p in changed if levels.sensitive(p)]
        grown = code_lines > levels.LIGHT_LINES and not t.get("level_ruling")
        record("level", not touchy and not grown, f"too light for sensitive files: {', '.join(touchy)}" if touchy else f"{code_lines} lines of code, over the light limit of {levels.LIGHT_LINES}")
    if stage != "red" and not characterize:
        record("test_size", test_lines <= max(100, 5 * code_lines), f"{test_lines} lines of tests for {code_lines} of code; are they all needed?", warn=True)
    prose = [l for l in git(wt, "diff", "-U0", f"{base}..HEAD", "--", *[p for p in changed if matches(p, t["tests"])]).splitlines() if re.match(r"\+.*\.(md|mdx|rst)\b", l)] if any(matches(p, t["tests"]) for p in changed) else []
    record("prose_tests", not prose, "tests that read docs break on harmless edits; leave wording to the reviewer: " + "; ".join(l[1:].strip()[:80] for l in prose[:3]), warn=True)

    if characterize:
        code, out = shell(t["test_cmd"], wt)
        record("green", code == 0, tail(out))
        survived = []
        for n, mu in enumerate(t["mutations"], 1):
            target = (wt / mu["file"]).resolve()
            if not target.is_relative_to(wt.resolve()) or not target.is_file(): survived.append(f"{n}: no file {mu['file']}"); continue
            original = target.read_text()
            if original.count(mu["find"]) != 1: survived.append(f"{n}: text to break occurs {original.count(mu['find'])} times in {mu['file']}"); continue
            try:
                target.write_text(original.replace(mu["find"], mu["replace"]))
                mcode, mout = shell(t["test_cmd"], wt)
            finally:
                target.write_text(original)
            if mcode == 0: survived.append(f"{n}: tests still pass with {mu['file']} broken")
            elif mcode in (124, 126, 127): survived.append(f"{n}: tests could not run: {tail(mout, 2)}")
        if shell(t["test_cmd"], wt)[0]: survived.append("the tests fail on the restored code too, so the breaks prove nothing")
        record("mutations", not survived, "; ".join(survived) or f"{len(t['mutations'])} of {len(t['mutations'])} breaks caught")
    else:
        red = None  # the last of the test commits that come before any code
        for sha, subject in log:
            if not subject.startswith("test"): break
            red = sha
        if stage != "red" and not red_sha and t.get("level") != "light": record("red_source", False, "taken from the branch's own commit subjects; pass --red-sha", warn=True)
        if not red: record("red", False, "no 'test:' commit")
        elif stage != "red" and t.get("approve_tests") and not red_sha: record("red", False, "the owner approves these tests, so name the approved commit with --red-sha")
        elif red_sha and not (red == red_sha or git(wt, "rev-parse", red) == git(wt, "rev-parse", "--verify", "-q", red_sha, check=False)): record("red", False, f"the approved test commit {red_sha[:10]} was rewritten")
        else:
            try:
                git(wt, "checkout", "-q", "--detach", red)
                code, out = shell(t["test_cmd"], wt)
            finally:
                git(wt, "checkout", "-q", "-f", t["branch"])
            record("red", code not in (0, 124, 126, 127), ("tests passed before the code existed\n" if code == 0 else "") + tail(out))
        code, out = (None, "")
        if stage != "red":
            if red:
                touched = [p for p in git(wt, "diff", "--name-only", f"{red}..HEAD").splitlines() if matches(p, t["tests"])]
                record("tests_unchanged", not touched, ", ".join(touched))
            code, out = shell(t["test_cmd"], wt)
            record("green", code == 0, tail(out))
    if stage != "red" or characterize:
        if SKIPPED_OUTPUT.search(out): grew.append("the run reported skipped tests")
        if t.get("ran_pattern"): record("ran", bool(re.search(t["ran_pattern"], out)), f"output must match {t['ran_pattern']!r}")
    record("skips", not grew, "; ".join(grew))
    left = git(wt, "status", "--porcelain")
    record("left_clean", not left, left)
    return checks, head, sizes

def ok(checks):
    return all(c["status"] != "fail" for c in checks.values())

# ---- commands

def pick(m, ids):
    if not ids: return m["tasks"]
    chosen = [t for t in m["tasks"] if t["id"] in ids.split(",")]
    if len(chosen) != len(ids.split(",")): raise Problem(f"no such task in {ids}")
    return chosen

def cmd_validate(m, root, a):
    found = problems(m, root)
    print("\n".join(f"FAIL {p}" for p in found) or f"PASS {m['wave']}: {len(m['tasks'])} task(s) can run in parallel")
    return bool(found)

def digest(m): return hashlib.sha256(json.dumps(m, sort_keys=True).encode()).hexdigest()

def cmd_worktrees(m, root, a):
    if cmd_validate(m, root, a): return 1
    if run(["git", "check-ignore", "-q", f"{WORKTREES}/x"], root, check=False).returncode: raise Problem(f"add {WORKTREES}/ to .gitignore first")
    for t in m["tasks"]:
        wt = lane(root, t)
        if not wt.exists():
            exists = run(["git", "rev-parse", "-q", "--verify", f"refs/heads/{t['branch']}"], root, check=False).returncode == 0
            git(root, "worktree", "add", "-q", str(wt), *([t["branch"]] if exists else ["-b", t["branch"], m["base"]]))
            if m.get("setup"):
                code, out = shell(m["setup"], wt)
                if code: raise Problem(f"setup failed in {wt}:\n{tail(out)}")
        print(f"{t['id']}  {t['branch']}  {wt}")
    lanes = {str(lane(root, t)): t for t in m["tasks"]}
    (root / WORKTREES / ".active.json").write_text(json.dumps({"manifest": str(Path(a.manifest).resolve()), "digest": digest(m), "seams": m.get("seams", []), "lanes": lanes}, indent=1))
    return 0

def ledger(root):
    p = root / WORKTREES / ".checks.json"
    return p, (json.loads(p.read_text()) if p.exists() else {})

def red_shas(m, a):
    shas = dict(x.split("=", 1) for x in a.red_sha)
    if unknown := set(shas) - {t["id"] for t in pick(m, a.task)}: raise Problem(f"--red-sha names no selected task: {', '.join(sorted(unknown))}")
    return shas

def cmd_check(m, root, a):
    shas = red_shas(m, a)
    # check runs the manifest's commands, so only the approved one, with its approved content, will do
    path, again = root / WORKTREES / ".active.json", "Run `worktrees` on it if the owner approved it"
    if not path.exists(): raise Problem(f"no wave is active. {again}")
    active = json.loads(path.read_text())
    if active["manifest"] != str(Path(a.manifest).resolve()): raise Problem(f"this isn't the active wave's manifest. {again}")
    if active.get("digest") != digest(m): raise Problem(f"the manifest changed since `worktrees` ran. {again}")
    result = {}
    for t in pick(m, a.task):
        checks, head, sizes = check_task(m, t, root, a.stage, shas.get(t["id"]))
        result[t["id"]] = {"passed": ok(checks), "stage": a.stage, "head": head, "level": t.get("level", "standard"), "sizes": sizes, "checks": checks}
    path, seen = ledger(root)
    if path.parent.exists():
        for tid, r in result.items(): seen[f"{m['wave']}/{tid}/{a.stage}"] = {"head": r["head"], "passed": r["passed"]}
        path.write_text(json.dumps(seen, indent=1))
        with open(path.with_name(".history.jsonl"), "a") as f:  # every run, so the retro can see what failed on the way
            for tid, r in result.items():
                f.write(json.dumps({"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "wave": m["wave"], "task": tid, "stage": a.stage, "head": r["head"],
                                    "level": r["level"], **r["sizes"], "passed": r["passed"], "failed": [n for n, c in r["checks"].items() if c["status"] == "fail"]}) + "\n")
    if a.json: print(json.dumps({"wave": m["wave"], "tasks": result}, indent=1))
    else:
        for tid, r in result.items():
            print(f"{'PASS' if r['passed'] else 'FAIL'} {tid} ({a.stage}) at {(r['head'] or '-')[:10]}")
            for n, c in r["checks"].items():
                detail = c["detail"].replace("\n", "\n      ")
                print(f"  {c['status']:<4} {n}" + (f": {detail}" if detail and (c["status"] != "pass" or n in ("green", "red", "mutations")) else ""))
    return not all(r["passed"] for r in result.values())

def cmd_combined(m, root, a):
    wt = root / WORKTREES / "_combined"
    if wt.exists(): git(root, "worktree", "remove", "--force", str(wt))
    git(root, "worktree", "add", "-q", "--detach", str(wt), m["base"])
    try:
        for t in pick(m, a.tasks) if a.tasks else []:
            r = run(["git", "-c", "user.name=symphony", "-c", "user.email=symphony@localhost", "merge", "-q", "--no-ff", "-m", f"combine {t['id']}", t["branch"]], wt, check=False)
            if r.returncode: print(f"FAIL {t['id']} does not merge cleanly\n{tail(r.stdout + r.stderr)}"); return 1
        for command in filter(None, [m.get("setup"), m["gate"]]):
            print(f"$ {command}", flush=True)
            code, out = shell(command, wt)
            print(tail(out, 40))
            if code: print(f"FAIL exit {code}"); return 1
        if not a.tasks:
            path, seen = ledger(root); seen[f"combined/{git(wt, 'rev-parse', 'HEAD')}"] = True
            path.write_text(json.dumps(seen, indent=1))
        print(f"PASS combined gate on {m['base']}" + (f" + {a.tasks}" if a.tasks else "")); return 0
    finally:
        git(root, "worktree", "remove", "--force", str(wt), check=False)

def cmd_ci(m, root, a):
    t = pick(m, a.task)[0]
    pr = json.loads(run(["gh", "pr", "view", str(a.pr), "--json", "headRefOid,headRefName,baseRefName,body,isDraft"], root).stdout)
    head, wrong = pr["headRefOid"], []
    if pr["headRefName"] != t["branch"]: wrong.append(f"it comes from {pr['headRefName']}, not {t['branch']}")
    if pr["baseRefName"] != m["base"]: wrong.append(f"it targets {pr['baseRefName']}, not {m['base']}")
    if not re.search(rf"\b(close[sd]?|fix(e[sd])?|resolve[sd]?):?\s+#{t['issue']}\b", pr["body"] or "", re.I): wrong.append(f"its body needs `Closes #{t['issue']}`")
    if pr["isDraft"]: wrong.append("it is a draft")
    branches = {x["branch"] for x in m["tasks"]}
    for other in json.loads(run(["gh", "pr", "list", "--state", "all", "--limit", "200", "--json", "number,state,headRefName"], root).stdout or "[]"):
        if other["number"] == a.pr or other["headRefName"] not in branches: continue
        if other["headRefName"] == t["branch"] and other["state"] != "CLOSED": wrong.append(f"PR {other['number']} already used this branch; one branch, one PR")
        elif other["state"] == "OPEN": wrong.append(f"PR {other['number']} from the same wave is open; merge one at a time")
    if wrong: print("\n".join(f"FAIL PR {a.pr}: {w}" for w in wrong)); return 1
    local = git(root, "rev-parse", t["branch"])
    if head != local: print(f"FAIL PR {a.pr} is at {head[:10]}, the checked branch is at {local[:10]}"); return 1
    base = git(root, "rev-parse", m["base"])
    if any(merged(root, m, x, False) for x in m["tasks"] if x is not t) and not ledger(root)[1].get(f"combined/{base}"):
        print(f"FAIL another task has merged since. Update {m['base']} and run the combined gate before the next merge"); return 1
    raw = run(["gh", "pr", "checks", str(a.pr), "--json", "name,bucket"], root, check=False).stdout.strip()
    checks = json.loads(raw or "[]")  # a list, because two workflows can use the same check name
    names = {c["name"] for c in checks}
    bad = [f"{c['name']}: {c['bucket']}" for c in checks if c["bucket"] != "pass"] + [f"{n}: missing" for n in m["ci_checks"] if n not in names]
    print("\n".join(f"FAIL {b}" for b in bad) or f"PASS {len(checks)} check(s) on {head[:10]}")
    return bool(bad)

def merged(root, m, t, offline):
    tip = git(root, "rev-parse", "-q", "--verify", t["branch"], check=False)
    in_base = tip and tip == git(root, "merge-base", m["base"], tip)
    if in_base and tip not in git(root, "log", "--format=%H", "--first-parent", m["base"]).splitlines(): return True
    if offline: return False
    r = run(["gh", "pr", "list", "--head", t["branch"], "--state", "merged", "--json", "number"], root, check=False)
    return r.returncode == 0 and bool(json.loads(r.stdout or "[]"))

def task_state(m, t, root, offline):
    if merged(root, m, t, offline): return "merged"
    wt = lane(root, t)
    if not wt.exists(): return "no worktree"
    subjects = git(wt, "log", "--format=%s", f"{m['base']}..HEAD").splitlines()
    if git(wt, "status", "--porcelain"): return "uncommitted work"
    if not subjects: return "not started"
    head, seen = git(wt, "rev-parse", "HEAD"), ledger(root)[1]
    if t["kind"] == "feature" and all(s.startswith("test") for s in subjects): return "red"
    r = seen.get(f"{m['wave']}/{t['id']}/green")
    if not r or r["head"] != head: return "unchecked"
    return "checked" if r["passed"] else "failed"

NEXT = {"no worktree": "run `symphony.py worktrees`", "not started": "run the build workflow, stage red or all",
        "uncommitted work": "an agent stopped partway. Read its report and the diff, then commit, rework or drop",
        "red": "approve the tests if the task asks for it, then run the build workflow, stage green",
        "unchecked": "run `symphony.py check`", "failed": "read the failed checks, then rule: rework or drop",
        "checked": "owner to rule: accept, rework or drop. Then open the PR", "merged": "merged"}

def cmd_classify(_, root, a):
    issues = json.loads(Path(a.manifest).read_text())["issues"]
    for f in issues:
        missing = [k for k in ("issue", "title", "files", "code_lines", "risk", "unknowns", "owner_questions", "changes", "gate") if k not in f]
        if missing: raise Problem(f"issue {f.get('issue', '?')} is missing {', '.join(missing)}")
        level, why = levels.classify(f)
        print(f"#{f['issue']} {f['title']}: {level}. {'; '.join(why)}" + (f". After #{', #'.join(map(str, f['depends_on']))}" if f.get("depends_on") else ""))
        for q in f["owner_questions"]: print(f"    Ask first: {q}")
    return 0

def cmd_permissions(m, root, a):
    """Narrow rules for the commands this wave runs. The owner reads them and decides whether to add them."""
    rules = [f"Bash(python3 {Path(__file__).resolve()} check {Path(a.manifest).resolve()} *)"]
    for t in m["tasks"]:
        rules += [f"Bash(git -C {lane(root, t)} {verb} *)" for verb in ("status", "log", "diff", "show", "add", "commit")]
    for command in [t["test_cmd"] for t in m["tasks"]] + [m["gate"]]:
        rules += [f"Bash({part.strip(' ()')})" for part in re.split(r"&&|\|\||;", command) if part.strip(" ()") and not re.match(r"[\s(]*cd\s", part)]
    print(json.dumps(list(dict.fromkeys(rules)), indent=1)); return 0

def cmd_args(m, root, a):
    """Prints the build workflow's input, so nobody retypes it."""
    shas = red_shas(m, a)
    for t in pick(m, a.task):
        if a.stage == "green" and t.get("approve_tests") and t["id"] not in shas: raise Problem(f"task {t['id']}: pass the approved test commit as --red-sha {t['id']}=SHA")
    tasks = [{**t, "red_sha": shas.get(t["id"], ""), "worktree": str(lane(root, t)), "model": {"mid": "sonnet", "top": "opus"}[t["tier"]]} for t in pick(m, a.task)]
    print(json.dumps({"wave": m["wave"], "stage": a.stage, "base": m["base"], "seams": m.get("seams", []), "tasks": tasks,
                      "manifest": str(Path(a.manifest).resolve()), "root": str(root), "symphony": str(Path(__file__).resolve())}))
    return 0

def cmd_status(m, root, a):
    if m is None: print("No wave manifest in docs/waves. Next: run the spike or plan workflow"); return 0
    found = problems(m, root)
    if found: print(f"{m.get('wave')}: the manifest does not validate. Next: fix it or merge the seams\n" + "\n".join(f"  {p}" for p in found)); return 0
    states = {t["id"]: task_state(m, t, root, a.offline) for t in m["tasks"]}
    print(f"{m['wave']}: {m['goal']}")
    for t in m["tasks"]: print(f"  {t['id']} #{t['issue']} {t['title']}: {states[t['id']]}. Next: {NEXT[states[t['id']]]}")
    if set(states.values()) == {"merged"}: print("Next: run the combined gate on the base branch, then the retro workflow")
    return 0

def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)
    for name in ("validate", "worktrees", "check", "combined", "ci", "status", "args", "classify", "permissions"):
        s = sub.add_parser(name)
        s.add_argument("manifest", nargs="?" if name == "status" else None)
        if name in ("check", "ci", "args"): s.add_argument("--task", required=name == "ci")
        if name == "check":
            s.add_argument("--stage", choices=("red", "green"), default="green")
            s.add_argument("--json", action="store_true")
        if name in ("check", "args"): s.add_argument("--red-sha", action="append", default=[])
        if name == "args": s.add_argument("--stage", choices=("all", "red", "green"), default="all")
        if name == "combined": s.add_argument("--tasks")
        if name == "ci": s.add_argument("--pr", type=int, required=True)
        if name == "status": s.add_argument("--offline", action="store_true")
    a = p.parse_args()
    try:
        root = main_checkout()
        if a.command == "status" and not a.manifest:
            waves = sorted((root / "docs/waves").glob("W*.json"), key=lambda f: [int(n) for n in re.findall(r"\d+", f.stem)])
            a.manifest = waves[-1] if waves else None
        m = json.loads(Path(a.manifest).read_text()) if a.manifest and a.command != "classify" else None
        return int(bool(globals()[f"cmd_{a.command}"](m, root, a)))
    except (Problem, OSError, ValueError, KeyError) as e:
        print(f"ERROR {type(e).__name__}: {e}", file=sys.stderr); return 2 if not isinstance(e, Problem) else 1

if __name__ == "__main__":
    sys.exit(main())

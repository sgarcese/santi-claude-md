#!/usr/bin/env python3
"""PreToolUse guard for subagents. The main session is never touched.

It stops ordinary mistakes early, with a reason the agent can act on. Shell can always hide a command
from a parser, so `symphony.py check` compares the real diff afterwards and has the last word.
"""
import json, os, re, shlex, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
from globs import matches  # noqa: E402

PREFIX = "agent-symphony:"
LANE = {"test-writer", "builder", "solo", "reviewer"}
GIT_NO = {"push": "the main session pushes", "merge": "the main session integrates", "rebase": "history here is evidence",
          "reset": "history here is evidence", "clean": "it can delete other work", "worktree": "the main session manages worktrees", "remote": "the main session manages remotes",
          "send-pack": "the main session pushes", "update-ref": "history here is evidence", "filter-branch": "history here is evidence"}
GIT_VALUE = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--attr-source"}
KEYWORDS = {"if", "then", "else", "elif", "do", "while", "until", "!", "{", "}"}
# These run another command after options of their own, so every later word is tried as the command
WRAPPERS = {"time", "exec", "command", "builtin", "nohup", "sudo", "doas", "xargs", "env", "timeout", "gtimeout", "nice", "ionice", "stdbuf", "setsid", "caffeinate", "script", "watch", "parallel"}
# The edges allow for `HEAD:.env`, `--from=.env`, `@.env`, braces and globs
SECRET = re.compile(r"(^|[/:=@{,*])\.env(?!\.example\b)(?=$|[.*?\[{},:])|\.(tfstate|tfvars)(?=$|[.*?\[{},:])", re.I)
FALLBACK = re.compile(r"\bgit\b[^\n;&|]*\b(push|merge|rebase|reset|clean|worktree|remote|send-pack|update-ref|filter-branch)\b|\bgit\b[^\n;&|]*\s(--amend|--no-verify)\b|\bgit\b[^\n;&|]*\badd\s+(-A|--all|\.)(\s|$)|\bgh\s+\w+|\b(terraform|tofu|cdk)\b[^\n;&|]*\b(apply|destroy|deploy)\b|\.env(?!\.example\b)(?![\w-])|\.tf(state|vars)\b|\bdeploy\S*\.sh\b", re.M)

# A commit message in a quoted heredoc is plain text, so apostrophes in it needn't parse as shell
MESSAGE = re.compile(r"""((?:^|[;&|\n])\s*git\s[^;&|\n]*\bcommit\b[^;&|\n`$()]*?)((?:"\$\(cat|(?:-F|--file)[ =]?-)\s*<<-?\s*(['"])(\w+)\3)[ \t]*\n(?:.*?\n)??[ \t]*\4(?=\s|\)|$)""", re.S)

def without_message(cmd):
    """Drops the first such message, but only where the shell would really start a heredoc: outside quotes and other heredocs."""
    m = MESSAGE.search(cmd)
    before = cmd[:m.end(1)] if m else ""
    if not m or re.search(r"<<|\\|\$|`|#", before): return cmd
    try: shlex.split(before)
    except ValueError: return cmd
    return cmd[:m.end(2)] + "\n" + m[4] + cmd[m.end():]

def leaves_worktree(arg, base):
    """`git diff` prints any file on disk when a path is outside the repository, so paths have to stay in it."""
    if arg.startswith("~") or "$" in arg or "`" in arg or re.search(r"\{[^}]*,", arg): return True
    if not arg.startswith("/") and ".." not in arg.split("/"): return False
    top = next((p for p in (base, *base.parents) if (p / ".git").exists()), base)
    return top not in (path := Path(os.path.realpath(base / arg)), *path.parents)

def git_reason(args):
    i, base = 0, Path.cwd()
    while i < len(args) and args[i].startswith("-"):
        if any(re.match(r"alias\.|core\.hookspath", a, re.I) for a in args[i:i + 2]): return "don't set git aliases or hook paths on the command line"
        if args[i] == "-C" and i + 1 < len(args): base = Path(os.path.realpath(base / args[i + 1]))
        i += 2 if args[i] in GIT_VALUE else 1
    if i >= len(args): return None
    verb, rest = args[i], args[i + 1:]
    if verb == "worktree" and rest[:1] == ["list"]: return None
    if verb == "remote" and (rest in ([], ["-v"], ["--verbose"]) or rest[:1] == ["get-url"]): return None
    if verb in GIT_NO: return f"no `git {verb}`: {GIT_NO[verb]}"
    if any(re.match(r"--(ou|ext-d|no-ind)", r) for r in rest): return "read history with plain git output; don't write files or run helpers through it"
    if verb == "diff" and (out := next((r for r in rest if not r.startswith("-") and leaves_worktree(r, base)), None)): return f"{out} may be outside this worktree. Name files by their path inside it"
    if verb == "add" and any(r in ("-A", "--all", "-u", "--update", ".", "./", "*", ":/") for r in rest): return "stage your own files by path, never everything"
    if verb == "commit":
        for r in rest:
            if r in ("--all", "--amend", "--no-verify") or re.fullmatch(r"-[a-zA-Z]*[an][a-zA-Z]*", r): return f"no `git commit {r}`: stage by path, keep earlier commits, run the hooks"
    return None

def command_reason(cmd, lane, depth=0):
    if depth > 4: return "nested too deeply to check"
    cmd = without_message(cmd)
    try:
        lex = shlex.shlex(cmd, posix=True, punctuation_chars=";&|()\n<>")
        lex.whitespace, lex.whitespace_split, lex.commenters = " \t\r", True, ""
        tokens = list(lex)
    except ValueError:
        return "the quoting can't be parsed, so this can't be checked. Write long text to a file or quote it fully, then try again" if lane or FALLBACK.search(cmd) else None
    segments, now = [], []
    for tok in tokens:
        if tok and set(tok) <= set(";&|()\n<>"):
            segments.append(now); now = []
        else: now.append(tok)
    for seg in segments + [now]:
        for tok in seg:
            if SECRET.search(tok): return f"{tok} can hold secrets"
            if lane and ".active.json" in tok: return "the main session records which wave is approved"
            if "$(" in tok or "`" in tok:
                for inner in re.findall(r"\$\((.*)\)|`([^`]*)`", tok, re.S):
                    if why := command_reason(inner[0] or inner[1], lane, depth + 1): return why
        if lane and any(os.path.basename(t) == "symphony.py" and seg[n + 1:n + 2] != ["check"] for n, t in enumerate(seg)): return "agents only run `symphony.py check`"
        while seg and (seg[0] in KEYWORDS or seg[0] == "$" or re.match(r"\w+=", seg[0])): seg = seg[1:]
        if not seg: continue
        tries = range(len(seg)) if os.path.basename(seg[0]) in WRAPPERS else (0,)
        for at in tries:
            if why := one_command(os.path.basename(seg[at]), seg[at + 1:], lane, depth): return why
    return None

def one_command(name, args, lane, depth):
    why = None
    if name in ("bash", "sh", "zsh", "eval"):
        inner = " ".join(args) if name == "eval" else next((args[i + 1] for i, x in enumerate(args[:-1]) if re.fullmatch(r"-\w*c", x)), "")
        why = command_reason(inner, lane, depth + 1) if inner else None
        if not why and args and re.search(r"deploy[^/]*\.sh$", args[0]): why = "agents don't deploy"
    elif name == "git": why = git_reason(args)
    elif name == "gh":
        if lane: why = "agents in a lane don't use `gh`; the issue is in your prompt"
        elif not (len(args) > 1 and args[0] in ("issue", "pr", "run", "repo", "release") and args[1] in ("view", "list", "checks", "diff", "status")): why = "read-only `gh` commands only"
    elif re.search(r"deploy[^/]*\.sh$", name) or (name in ("terraform", "tofu", "cdk") and {"apply", "destroy", "deploy"} & set(args)): why = "agents don't deploy"
    return why

def edit_reason(raw, cwd, role):
    path = Path(os.path.realpath(os.path.join(cwd, raw)))
    parts = path.parts
    at = next((i for i in range(len(parts) - 1) if parts[i:i + 2] == (".claude", "worktrees")), None)
    if role == "reviewer": return "reviewers don't edit; report the finding"
    if at is None or len(parts) < at + 4: return "edit only inside your own worktree"
    active = json.loads(Path(*parts[:at + 2], ".active.json").read_text())
    task = active["lanes"].get(str(Path(*parts[:at + 3])))
    if not task: return "this worktree isn't part of the active wave"
    rel = str(Path(*parts[at + 3:]))
    if matches(rel, active["seams"]): return f"{rel} is a seam. If it's wrong, stop and report the smallest change it needs"
    if role == "test-writer":
        return None if matches(rel, task["tests"]) else f"{rel} isn't one of your test files ({', '.join(task['tests'])})"
    if role != "solo" and matches(rel, task["tests"]): return f"{rel} is a test. If it's wrong, stop and explain; don't change it"
    return None if matches(rel, task["owned"] + task.get("co_touched", []) + (task["tests"] if role == "solo" else [])) else f"{rel} isn't in this task's owned files. Stop and name the file and why you need it"

def reason(d, role):
    lane, tool, inp = role in LANE, d.get("tool_name"), d.get("tool_input") or {}
    if tool == "Bash":
        if os.path.isdir(d.get("cwd") or ""): os.chdir(d["cwd"])
        return command_reason(inp["command"], lane)
    path = inp.get("file_path") or inp.get("notebook_path")
    if tool == "Read": return f"{path} can hold secrets" if path and SECRET.search(path) else None
    if tool == "Grep":
        hit = next((p for p in (inp.get("path"), inp.get("glob")) if p and SECRET.search(p)), None)
        return f"{hit} can hold secrets" if hit else None
    return edit_reason(path, d.get("cwd") or ".", role) if lane else None

def main():
    d = json.load(sys.stdin)
    if not d.get("agent_id"): return
    kind = d.get("agent_type") or ""
    role = kind[len(PREFIX):] if kind.startswith(PREFIX) else kind
    try: why = reason(d, role)
    except Exception as e: why = f"the guard could not check this ({type(e).__name__}: {e})" if role in LANE else None
    if why:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": f"agent-symphony: {why}"}}))

if __name__ == "__main__":
    main()

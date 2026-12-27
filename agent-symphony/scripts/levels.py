"""How much process a piece of work gets. Agents report facts; these rules pick the level.

  direct    main session does it: failing test, code, PR. No agents.
  light     one builder who writes the tests first, then a fresh reviewer.
  standard  separate test-writer, builder and reviewer, with a ruling before the PR.
  spike     someone has to research something first. Then classify again.

A question the owner can answer straight away doesn't raise the level. It's printed, and asked before work starts.

The size limits are first guesses. The check history records real sizes, so a retro can correct them.
"""
import re

ORDER = ("direct", "light", "standard", "spike")
DIRECT_FILES, DIRECT_LINES = 1, 30
LIGHT_FILES, LIGHT_LINES = 4, 150
WORDS = {"auth", "oauth", "sso", "authentication", "authorization", "login", "logout", "session", "sessions", "token", "tokens", "password", "passwords",
         "credential", "credentials", "secret", "secrets", "crypto", "permission", "permissions", "payment", "payments", "billing", "privacy", "pii",
         "migration", "migrations", "schema", "terraform", "dockerfile", "deploy"}

def sensitive(path):
    """Judged from the path, so it holds even when nobody mentioned the risk."""
    if path.lower().endswith((".md", ".mdx", ".rst")): return False
    if path.startswith(".github/workflows/") or path.endswith(".tf"): return True
    return bool(WORDS & {w.lower() for w in re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+", path)})

def reasons(facts):
    """Every (level, reason, hard) that applies. The owner can overrule a size reason, never a hard one."""
    files, lines = facts.get("files"), facts.get("code_lines")
    for key in ("files", "risk", "unknowns", "owner_questions", "changes"):
        if not isinstance(facts.get(key), list): raise ValueError(f"{key} must be a list")
    if lines is not None and (isinstance(lines, bool) or not isinstance(lines, int)): raise ValueError("code_lines must be a whole number, or null if unknown")
    out = []
    if facts["unknowns"]: out.append(("spike", "needs research: " + "; ".join(facts["unknowns"]), True))
    if facts["risk"]: out.append(("standard", "touches " + ", ".join(facts["risk"]), True))
    if touchy := [f for f in files if sensitive(f)]: out.append(("standard", "sensitive files: " + ", ".join(touchy), True))
    if facts["changes"]: out.append(("standard", "changes " + ", ".join(facts["changes"]), False))
    if not facts.get("gate"): out.append(("standard", "no existing check would catch a mistake", False))
    if not files: out.append(("standard", "the files aren't known", False))
    if lines is None: out.append(("standard", "the size isn't known", False))
    n, size = len(files), lines or 0
    if n > LIGHT_FILES or size > LIGHT_LINES: out.append(("standard", f"{n} files and about {size} lines of code", False))
    elif n > DIRECT_FILES or size > DIRECT_LINES: out.append(("light", f"{n} file(s) and about {size} lines of code", False))
    return out or [("direct", f"one file, about {size} lines, behind {facts['gate']}", False)]

def classify(facts):
    found = reasons(facts)
    level = max((r[0] for r in found), key=ORDER.index)
    return level, [r[1] for r in found if r[0] == level]

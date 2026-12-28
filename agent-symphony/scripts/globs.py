"""Path patterns shared by the checker and the guard. `**` crosses folders, `*` doesn't."""
import re

def _regex(glob):
    out, i = "", 0
    while i < len(glob):
        if glob.startswith("**/", i): out += "(?:.*/)?"; i += 3
        elif glob.startswith("**", i): out += ".*"; i += 2
        elif glob[i] == "*": out += "[^/]*"; i += 1
        elif glob[i] == "?": out += "[^/]"; i += 1
        else: out += re.escape(glob[i]); i += 1
    return re.compile(out + r"\Z")

def matches(path, globs):
    return any(_regex(g).match(path) for g in globs)

def is_literal(glob):
    return not re.search(r"[*?]", glob)

def overlap(a, b):
    """True if two patterns could name the same file. Errs towards yes for two wildcards."""
    if is_literal(a): return matches(a, [b])
    if is_literal(b): return matches(b, [a])
    pa, pb = re.split(r"[*?]", a)[0], re.split(r"[*?]", b)[0]
    if not (pa.startswith(pb) or pb.startswith(pa)): return False
    sa, sb = re.split(r"[*?]", a)[-1], re.split(r"[*?]", b)[-1]
    return sa.endswith(sb) or sb.endswith(sa)

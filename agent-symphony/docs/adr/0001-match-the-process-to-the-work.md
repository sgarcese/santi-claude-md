# ADR 0001: match the process to the work

2026-12-27 · Status: accepted. The size limits are provisional.

## Context

In the first pilot, a four-line helper went through three agents, 231 lines of tests and three stops for the owner. The same process found serious problems in riskier work. The owner asked for a classifier that sets the right amount of overhead.

## Decision

Work gets one of four levels.

| Level | When | Who does it | Owner stops |
|---|---|---|---|
| direct | One file, up to 30 lines, behind an existing check | Main session, tests first | Merge |
| light | Up to 4 files and 150 lines | One builder, then a fresh reviewer | Merge, plus a ruling if the review finds a problem or a decision for the owner |
| standard | Larger, or risky, or it changes a dependency, public API, stored data or architecture, or no check covers it | Test-writer, builder, reviewer | Ruling, then merge. Test approval too if risky |
| spike | Something must be researched before anyone can write criteria | Spike workflow, then classify again | Rulings |

1. **An agent reports facts and a script picks the level.** The triage agent lists files, size, risks, unknowns and questions for the owner. It isn't asked for a level, so it can't argue for one.
2. **File paths count as evidence.** A path such as `auth.py` or `.github/workflows/` means standard, even if the agent didn't mention a risk.
3. **A missing fact makes work heavier.** An unknown size or file list means standard.
4. **A question the owner can answer now isn't a spike.** The first live run sent a date-format change to a spike over one small choice. Such questions are now printed with a recommendation and asked before work starts.
5. **The owner can overrule size, and it's recorded** in the manifest as `level_ruling`. Risk can't be overruled in the manifest. That takes a change to `scripts/levels.py`.
6. **The level is checked again after the build.** A light task fails its check if it grows past 150 lines of code or changes a sensitive file.

## Alternatives

- **Let an agent pick the level.** Simpler, but the choice would vary between runs, and nobody could test it.
- **One process for everything.** That's what the pilot showed to be too heavy for small work.
- **Skip the reviewer on light work.** The pilot's reviewer found the stale README that the builder couldn't fix, so the reviewer stays and the separate test-writer goes.

## What would change this

The limits of 30 lines, 150 lines and 4 files are guesses. `check` records each task's level and real size in `.claude/worktrees/.history.jsonl`, and the retro reports whether the level fitted. Revisit the numbers after about ten tasks.

# Changelog

Each entry says what changed and what prompted it. The top entry must match `plugin.json`.

## 0.2.0 - 2026-12-27

Prompted by the [first pilot](docs/pilots/2026-12-27-first-pilot.md), where a small refactor got more process than it needed.

### Added
- Triage workflow and `symphony.py classify`. They sort work into direct, light, standard or spike ([ADR 0001](docs/adr/0001-match-the-process-to-the-work.md)).
- Light tasks: one builder who writes the tests first, then a fresh reviewer. A clean light task goes straight to its PR.
- `symphony.py permissions`, which prints narrow permission rules for a wave. In the pilot, agents stopped at prompts nobody could answer.
- Warnings for far more test than code, and for tests that read docs.
- The check history records each task's level and size, and the retro reports whether the level fitted.

### Changed
- Test-writers and planners leave the wording of docs and config to the reviewer.
- Reviewers look for docs outside the task that the change makes wrong.
- `check` runs only the active wave's manifest, exactly as it was when `worktrees` ran, because it runs the commands in it. After an approved edit, run `worktrees` again.

### Fixed
- The guard refused commit messages with an apostrophe in them.
- The guard now blocks git options that write files or run helper programs, `git diff` on files outside the worktree, and agents running any `symphony.py` command except `check`.

### Upgrading
Old manifests still work, and a task without a `level` is standard. Run `symphony.py worktrees MANIFEST` again on a wave that was already under way.

## 0.1.0 - 2026-12-27

First version: spike, plan, build and retro workflows, the checker, and the guard hook.

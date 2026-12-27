# Agent Symphony

A Claude Code plugin that runs software delivery as waves of agents. Scripts and hooks enforce the rules a machine can check. Everything else stops and waits for you.

| Step | Runs as | You decide |
|---|---|---|
| Spike | `/agent-symphony:spike` | The numbered questions |
| Plan | `/agent-symphony:plan` | Slices, owned files, model tiers |
| Build | `/agent-symphony:build` | Accept, rework or drop each task |
| Integrate | main session | Each merge |
| Retro | `/agent-symphony:retro` | One rule change |

Say "run the next wave" or use the `symphony` skill to be walked through it.

## Load it

```
claude --plugin-dir /path/to/agent-symphony
```

This loads it for one session. While it's loaded, the guard applies to every subagent in that session, including ones outside a wave.

It needs Python 3.9 or later, git, and the [GitHub CLI](https://cli.github.com). The project needs `.claude/worktrees/` in its `.gitignore`.

## What it enforces

**`hooks/guard.py`** acts on subagents and leaves the main session alone. It denies pushes, merges, history rewrites, deploys, `git add -A` and reads of secret files. Agents in a build lane can only edit the files their task and role allow.

**`scripts/symphony.py`** decides pass or fail from git and real test runs:

| Command | Fails when |
|---|---|
| `validate` | Two tasks share an issue or a file, a seam isn't merged, a mid-tier task has no gate, or a risky task skips test approval |
| `check` | A file outside the task changed, the tests were never red, the builder touched them, a skip marker appeared, or the branch is a single commit |
| `combined` | The branches break together |
| `ci` | The branch has a second PR, another PR from the wave is open, the body lacks `Closes #N`, any check isn't an explicit pass on the branch's own SHA, or another task merged since the last full gate |

`check` also handles tests for code that already exists. It breaks the code in the ways the manifest lists and expects the tests to notice.

## Limits

- The guard parses shell commands, and a determined command can hide from a parser. `check` compares the real diff afterwards. Keep push rights and branch protection in order too.
- The commands in a manifest run on your machine. Read them before you approve a wave.
- `check` can show that a test failed first. A person still has to judge whether it tests the right thing.

## Status

Version 0.1.0. Each workflow has run live once or twice: two build runs and a retro on a scratch repository, and a plan and a spike on a real one. No wave has gone through GitHub pull requests end to end yet.

## Test

```
./scripts/gate.sh
```

The tests also need Node 22 or later.

## License

[MIT](LICENSE)

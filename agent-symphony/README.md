# Agent Symphony

A Claude Code plugin that runs software delivery as waves of agents. Scripts and hooks enforce the rules a machine can check. Everything else stops and waits for you.

| Step | Runs as | You decide |
|---|---|---|
| Triage | `/agent-symphony:triage` | Whether to overrule the level |
| Spike | `/agent-symphony:spike` | The numbered questions |
| Plan | `/agent-symphony:plan` | Slices, owned files, model tiers |
| Build | `/agent-symphony:build` | Accept, rework or drop each task |
| Integrate | main session | Each merge |
| Retro | `/agent-symphony:retro` | One rule change |

Say "run the next wave" or use the `symphony` skill to be walked through it.

## How much process

A small fix doesn't need three agents. Triage reads the code and reports facts, and `symphony.py classify` turns them into a level:

| Level | Typical work | Process |
|---|---|---|
| direct | One file, up to 30 lines | No agents |
| light | Up to 4 files and 150 lines | A builder and a reviewer |
| standard | Larger, risky, or changes a dependency, public API or stored data | Test-writer, builder and reviewer |
| spike | Something needs research first | Research, then classify again |

Work that touches login, payments, privacy, schemas or CI is always at least standard. The script judges that from file paths too, so a missed risk still counts. [ADR 0001](docs/adr/0001-match-the-process-to-the-work.md) explains the rules.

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
| `validate` | Two tasks share an issue or a file, a seam isn't merged, a mid-tier task has no gate, a risky task skips test approval, or sensitive work is marked light |
| `check` | A file outside the task changed, the tests were never red, the builder touched them, a skip marker appeared, the branch is a single commit, or a light task outgrew its level. Warns about a large diff, far more test than code, or tests that read docs |
| `combined` | The branches break together |
| `ci` | The branch has a second PR, another PR from the wave is open, the body lacks `Closes #N`, any check isn't an explicit pass on the branch's own SHA, or another task merged since the last full gate |

`check` also handles tests for code that already exists. It breaks the code in the ways the manifest lists and expects the tests to notice.

## Limits

- The guard parses shell commands, and a determined command can hide from a parser. `check` compares the real diff afterwards. Keep push rights and branch protection in order too.
- The commands in a manifest run on your machine. Read them before you approve a wave.
- `check` can show that a test failed first. A person still has to judge whether it tests the right thing.

## Permissions

Agents stop when a command needs approval that nobody is there to give. `symphony.py permissions MANIFEST` prints narrow rules for the commands a wave runs. Read them, then add the ones you accept to `.claude/settings.local.json`.

## Versions

[CHANGELOG.md](CHANGELOG.md) lists what changed in each version and why. The gate fails if its top entry doesn't match `plugin.json`. Before 1.0, a minor version can change the manifest format. [docs/pilots](docs/pilots) holds the measurements behind the changes.

## Test

```
./scripts/gate.sh
```

The tests also need Node 22 or later.

## License

[MIT](LICENSE)

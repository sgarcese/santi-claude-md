# plan-map

A Claude Code mod that opens a pane beside the chat and shows where the current work sits, from the GitHub roadmap down to the step in progress.

- **Long range**: the repository's open milestones in order, with closed and total issue counts. The current one has a progress bar.
- **This issue**: the issue being worked on, its parent, its pull request, and the other open issues in the milestone.
- **Right now**: the branch and Claude's list of steps.

## Install

Copy this folder to `~/.claude/skills/plan-map`. Claude Code loads it in new sessions.

```
rsync -a --delete plan-map/ ~/.claude/skills/plan-map/
```

It needs `git`, and the [GitHub CLI](https://cli.github.com) signed in with `gh auth login`.

## Use

The pane opens by itself in a git repository when the terminal is about 144 columns or wider. The command opens it at any width.

| Command | What it does |
| --- | --- |
| `/plan-map` | Opens the pane and refreshes it |
| `/plan-map 123` | Pins issue 123 to the current branch |
| `/plan-map ~/path/to/repo` | Follows another folder |
| `/plan-map auto` | Removes the pin and returns to the session's folder |

The mod takes the current issue from the first of these it finds: your pin, an issue Claude named, the issue the branch's pull request closes, or the number in the branch name (`feat/123-login-page`).

## Where the steps come from

The mod gives Claude a tool, `steps`, for reporting its progress. The list is as current as Claude's last report. A plan approved in plan mode fills the list until Claude reports.

## What it reads and stores

It runs `git` and `gh` on your machine and reads milestones, issues and pull requests. It writes nothing to GitHub. Pins and the last 30 sessions' step lists stay in Claude Code's local plugin storage.

## Test

```
claude plugin test plan-map
```

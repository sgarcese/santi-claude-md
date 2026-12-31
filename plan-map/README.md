# plan-map

A Claude Code mod that opens a pane beside the chat and shows where the current work stands, from what you must do next up to the GitHub roadmap.

The pane reads top to bottom from the nearest thing to the farthest:

- **Needs you**: what only you can do or decide before the work can go on. Shown only when Claude is waiting on you.
- **Now**: Claude's steps, with a progress bar, how long ago Claude last reported, and any background work under way. Finished steps are counted in the bar and not listed.
- **Next**: what comes after these steps, then the first issues of the milestone that have not started.
- **This milestone**: every issue of the milestone in focus. `▶` marks the issues this work is for, `◐` the others in progress on the project board, `○` those not started, and closed ones are counted on one line. Each issue shows the checked and total boxes of the task list in its body; an epic shows its closed and total sub-issues.
- **Long range**: the repository's open milestones in order, with closed and total issue counts, and the branch.

The milestone in focus is the current issue's. When the branch names no issue, it is the first open milestone with work left, so the pane still shows the issues on a long-lived branch.

## Install

Copy this folder to `~/.claude/skills/plan-map`. Claude Code loads it in new sessions.

```
rsync -a --delete plan-map/ ~/.claude/skills/plan-map/
```

It needs `git`, and the [GitHub CLI](https://cli.github.com) signed in with `gh auth login`.

## Use

The pane opens by itself in a git repository. In a terminal about 144 columns or wider it opens when the session starts; in a narrower one it opens with your first prompt. Once you close it, it stays closed for that session unless you run `/plan-map`.

| Command | What it does |
| --- | --- |
| `/plan-map` | Opens the pane and refreshes it |
| `/plan-map 123` | Pins issue 123 to the current branch |
| `/plan-map ~/path/to/repo` | Follows another folder |
| `/plan-map auto` | Removes the pin and returns to the session's folder |

The mod takes the current issue from the first of these it finds: your pin, an issue Claude named, the issue the branch's pull request closes, or the number in the branch name (`feat/123-login-page`).

## Where the steps come from

The mod gives Claude a tool, `steps`, for reporting where the work stands: the steps, what it needs from you, what is running in the background, what comes next, and the issues the work is for. Each report replaces the last one. A plan approved in plan mode fills the list until Claude reports.

The pane is as current as Claude's last report, and says how old that is. After 20 minutes with steps left it marks them as possibly out of date. After 12 shell commands with no report, the mod reminds Claude to report again, and once more for every 30 after that.

The GitHub parts need no report: while the pane is open it reads GitHub every two minutes, so an issue closed, a box ticked or a card moved on the board shows up by itself.

## What it reads and stores

It runs `git` and `gh` on your machine and reads milestones, issues, pull requests and the project board's Status column. Reading the board needs the `project` scope (`gh auth refresh -s read:project`); without it, issues are listed as open or closed. It writes nothing to GitHub. Pins and the last 30 sessions' step lists stay in Claude Code's local plugin storage.

## Test

```
claude plugin test plan-map
```

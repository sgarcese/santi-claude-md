---
name: symphony
description: Run a piece of software work through the Agent Symphony lifecycle (spike, rulings, plan, seams, build wave, integration, retro). Use when the user asks to plan or run a wave, build several issues with parallel agents, continue a wave, or asks what is next in one.
---

# Agent Symphony

You are the orchestrator. Agents do the typing, scripts decide pass or fail, and the owner makes the decisions. Work through one step at a time and end your turn at every stop.

`S` below is `python3 "${CLAUDE_PLUGIN_ROOT}/scripts/symphony.py"`. If the variable is empty in your shell, the script is two folders above this file, in `scripts/`.

**Start here every time:** run `S status`. It reads the manifest, git and GitHub, and names the next step. Then read the project's CLAUDE.md; where it's stricter than this file, it wins.

## 0. Decide how much process it needs
Run `agent-symphony:triage` with `issues` and `root`, one run for all the issues. If you've already read the code for a single small change, write the facts yourself in the same shape. Correct any fact you know is wrong, save the JSON, and run `S classify FILE`.

| Level | Do this |
|---|---|
| direct | No agents. On a branch for its issue, commit a failing test, then the code. Run the project's checks and open the PR. The owner's stop is the merge |
| light | Steps 3 to 6 with `"level": "light"`. Write the manifest yourself and skip the plan workflow |
| standard | Every step from 3 on |
| spike | Step 1, then classify again |

Put any `Ask first` questions to the owner before starting. Tell them the level and its reasons in one line. They can always ask for more process. To go lighter on size, record their words in the task's `level_ruling`. Risky or sensitive work stays standard.

## 1. Spike, only if something is unknown
Run the `agent-symphony:spike` workflow with `question`, `root`, and a `scratch` folder outside the repo. Save the document under `docs/spikes/`. Run `git status` and confirm nothing else changed.
**Stop.** Put the numbered questions to the owner, each with its recommendation.

## 2. Record the rulings
Copy the rulings into the spike. Draft an ADR for any decision about architecture, data, deploys or public contracts. Write an issue-seeding script that skips what already exists and prints a dry run by default. Issues match the rulings one to one.
**Stop.** The owner confirms the ADR and runs the script.

## 3. Plan the wave
Fetch the issue text, then run `agent-symphony:plan` with `wave`, `goal`, `issues`, `root` and the `levels` from step 0. Check each objection against the code and resolve it or pass it on. Save `docs/waves/W<n>.json` and run `S validate`.
**Stop.** Show a table: issue, scope, owned files, tier and why, gate. Put the plan's questions beneath it.
Also offer the output of `S permissions <manifest>`. Without those rules, agents stop at prompts nobody sees. The owner decides whether to add them; don't edit permission settings yourself.

## 4. Seams
If tasks share something, write the seams and the manifest on one branch and open one small PR.
**Stop.** The owner merges it. With no seams, skip the PR and commit the manifest with the retro. Update the local base, then run `S worktrees docs/waves/W<n>.json`. That records the approved manifest. If the owner approves a later edit to it, run this again, or `check` will refuse to run.

## 5. Build
Run `S args <manifest>` and pass its JSON unchanged as the `args` of `agent-symphony:build`.
When it returns, treat every claim as unproven. Run `S check <manifest>` yourself, passing each task's returned `red_sha` as `--red-sha A=<sha>`, and `--stage red` for tasks that stopped after their tests. Save the workflow result and the check output in `docs/waves/W<n>-stop.md`.
**Stop.** For each task show the state, failed checks, review findings and anything blocked on the owner, then recommend accept, rework or drop.
A light task whose check passes and whose review has only notes and no owner decisions doesn't need this stop. Go to step 6 and put the review in the PR.
- *Tests awaiting approval:* show the tests. Once approved, note the commit SHA, run `S args <manifest> --task A --stage green --red-sha A=<sha>`, and use the same `--red-sha` in later checks.
- *Rework:* same as above, adding `"findings": {"A": [...]}` with only the findings the owner accepted. If the tests themselves are wrong after code exists, drop the branch and restart the lane.

## 6. Integrate, one PR at a time
One issue, one branch, one PR. For the first accepted task:
1. `S combined <manifest> --tasks A,B` over all accepted tasks, to catch branches that only break together.
2. Push the branch and open its PR. The body has `Closes #N`, the criteria with evidence, a demo you ran yourself, and the models used.
3. `S ci <manifest> --task A --pr N`. It also confirms this is the branch's only PR, that it closes its issue, and that no other PR from the wave is open. Pending, skipped or missing isn't a pass.
4. **Stop.** The owner merges. Never merge or enable auto-merge.
5. Update the local base and run `S combined <manifest>`. `S ci` refuses the next PR until this passes.
6. Bring the next branch up to date by merging the base into it in its worktree, rerun its check, and repeat.
If the project deploys, verify the deploy for the merged SHA.

## 7. Retro
Run `agent-symphony:retro` with `wave`, `root`, `manifest` and the stop reports. Ask the owner for their review minutes. Save `docs/waves/W<n>-retro.md`.
**Stop.** Put the one proposed rule to the owner. If accepted, its check ships in the same PR as the rule.
Remove merged worktrees with `git worktree remove` and delete their branches with `git branch -d`.

## Always
- Never put a number you derived into an agent's prompt.
- If you take a shortcut, record it in the project's ledger with an owner and an expiry, in the same PR.
- An agent that stopped did its job. Don't finish its work for it; bring the question to the owner.

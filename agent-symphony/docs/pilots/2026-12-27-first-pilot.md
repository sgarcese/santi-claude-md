# First pilot, 2026-12-27

Two scratch builds, then real work on a fork of a small web app. Minutes and tokens cover the workflow run only. They leave out input tokens, the main session's checks and the owner's time. There was no comparison with a single ordinary session.

| Run | Version | Agents | Minutes | Output tokens |
|---|---|---|---|---|
| Spike on classification quality | 0.1.0 | 4 | 5.9 | 57k |
| Plan for a three-task wave | 0.1.0 | 3 | 7.0 | 58k |
| Refactor: one helper for two components | 0.1.0 | 3 | 4.8 | 34k |
| Scratch build, two tasks | 0.1.0 | 6 | 1.9 | 20k |
| Retro on the scratch wave | 0.1.0 | 2 | 1.7 | 16k |
| Triage of eight issues, final version | 0.2.0 | 1 | 2.0 | 19k |
| Light build of a small formatter | 0.2.0 | 2 | 1.1 | 6k |

## What helped
- The plan's critic saw that parallel runs would wipe each other's test database.
- The reviewer saw that the refactor made the README wrong. The builder had left that file alone because it wasn't in the task.
- Agents stopped when they were blocked. The claims of passing work that were rerun all held.

## What hurt
- The refactor's helper is 4 lines long and got 231 lines of tests. Some checked the wording of docs, because the manifest made docs an acceptance criterion.
- Agents couldn't run some commands because nobody was there to approve them.
- Small work had as many owner stops as risky work.

## What the 0.2.0 trial showed
- Two light builds of small formatters wrote 28 lines of tests for 4 of code, and 19 for 2. Both finished with only the permissions the new command listed. In the second, a prompt stopped the reviewer from running one extra experiment.
- That reviewer also noticed that the criteria didn't say how to round exact ties. A light task with a decision like that still stops for the owner.
- Triage's first run sent five of eight issues to a spike, one of them a date-format change. Triage now separates research from questions the owner can answer in a minute. The second run sent two to a spike: choosing a replacement model, and an accessibility scan whose violations nobody has counted.
- In a third light build, the builder's tests and the check passed, but the reviewer found a bug: a function that shortens labels returned too long a result when the limit was 0. The separate reviewer is worth keeping on small work.

## Still unknown
- Whether triage gives the same answer twice. It ran twice on these issues, with different instructions each time.
- Whether the size limits are right. They are guesses until more tasks have run.
- How this compares with one session doing the same work.
- How a wave behaves across several GitHub PRs. None has been merged that way yet.

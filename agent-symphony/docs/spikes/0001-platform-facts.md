# Spike 0001: what a plugin workflow can rely on

2026-12-27 · Claude Code 2.1.358 · Status: complete

A throwaway plugin ran one workflow with one agent in a scratch repo. Every row is observed.

| Question | Result |
|---|---|
| Can a plugin workflow call a plugin agent? | Yes, with `agentType: 'probe:builder'` |
| Do plugin hooks fire for workflow agents? | Yes, `PreToolUse` fired for Bash and Write |
| Does the hook know the agent's role? | Yes. `agent_type` was `probe:builder` and `agent_id` was set |
| Does a hook denial stop the call? | Yes, and the agent received the reason |
| Where does the agent start? | In the main checkout, even after a `cd` in an earlier call |

What follows from this:

- The guard can apply rules by role, so role files in each worktree aren't needed.
- Prompts give absolute worktree paths. The guard reads the task from the path being edited, because `cwd` doesn't identify the lane.
- Workflow scripts can't run commands. `scripts/symphony.py` decides pass or fail, and the main session runs it.

export const meta = {
  name: 'build',
  description: 'Build one wave, one worktree per task: failing tests, then code, then a fresh review. Light tasks use one builder',
  whenToUse: 'After the owner approved a wave manifest and the seams are merged. Pass the output of `symphony.py args`.',
  phases: [
    { title: 'Red', detail: 'one test-writer per task', model: 'opus' },
    { title: 'Green', detail: 'one builder per task, on the tier in the plan' },
    { title: 'Review', detail: 'one fresh reviewer per task', model: 'opus' },
  ],
}

if (!args?.tasks?.length) throw new Error('args must be the JSON that `symphony.py args MANIFEST` prints')
const { tasks, stage = 'all', seams = [], findings = {} } = args

const STOP = {
  type: 'object',
  required: ['status', 'summary', 'commits', 'blocked_on'],
  properties: {
    status: { enum: ['done', 'stopped'] },
    summary: { type: 'string', description: 'What changed, in a few sentences. Paste runner output for any count.' },
    commits: { type: 'array', items: { type: 'string' }, description: 'Full SHAs from git log, oldest first' },
    blocked_on: { type: 'string', description: 'If stopped: the trigger, quoted, and the smallest change that would unblock you. Else empty.' },
    known_gaps: { type: 'array', items: { type: 'string' } },
  },
}
const REVIEW = {
  type: 'object',
  required: ['verdict', 'findings'],
  properties: {
    verdict: { enum: ['accept', 'rework', 'drop'], description: 'A recommendation. The owner rules.' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'where', 'problem', 'evidence'],
        properties: {
          severity: { enum: ['blocker', 'fix', 'note'] },
          where: { type: 'string', description: 'file:line' },
          problem: { type: 'string' },
          evidence: { type: 'string', description: 'Quoted lines, or a command and its output' },
        },
      },
    },
    owner_decisions: { type: 'array', items: { type: 'string' }, description: 'Decisions the diff made that belong to the owner' },
  },
}

const brief = t => `Task ${t.id}, issue #${t.issue}: ${t.title}
Worktree: ${t.worktree} (branch ${t.branch}). You start in a different folder. Use this absolute path for every edit. Run git as: git -C ${t.worktree} <command>. Run tests as: cd ${t.worktree} && <command>. Never put cd and git in the same command; it will be refused.
Acceptance criteria:
${t.criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}
Test files: ${t.tests.join(', ')}
Owned files: ${t.owned.join(', ') || 'none'}
Co-touched files, shared with another task: ${(t.co_touched ?? []).join(', ') || 'none'}
Seams, read only: ${seams.join(', ') || 'none'}
Test command: ${t.test_cmd}`

const check = (t, s, sha) => `python3 ${args.symphony} check ${args.manifest} --task ${t.id} --stage ${s}${sha ? ` --red-sha ${t.id}=${sha}` : ''}`
const rework = t => findings[t.id]?.length ? `\n\nThis is rework. The owner accepted these findings; address each one and nothing else:\n${findings[t.id].map(f => `- ${typeof f === 'string' ? f : JSON.stringify(f)}`).join('\n')}` : ''

const write = t => agent(`${brief(t)}

${t.kind === 'characterize'
  ? `The code already exists, so these tests pass from the start. They count only if they fail when the behaviour is broken. The check breaks the code in these ways, and each must turn your tests red:\n${(t.mutations ?? []).map(m => `- ${m.file}: ${JSON.stringify(m.find)} becomes ${JSON.stringify(m.replace)}`).join('\n')}\nCommit as "test: ...".`
  : 'Write tests that fail because the behaviour is missing. Commit them as "test: ...". Do not write the implementation.'}
Before you finish, commit your work, then run: ${check(t, t.kind === 'characterize' ? 'green' : 'red')}${rework(t)}`,
  { agentType: 'agent-symphony:test-writer', model: 'opus', label: `tests:${t.id}`, phase: 'Red', schema: STOP })

const build = (t, sha) => agent(`${brief(t)}

The failing tests are committed on this branch. Make them pass with the least code that meets the criteria.
Before you finish, commit your work, then run: ${check(t, 'green', sha)}${rework(t)}`,
  { agentType: 'agent-symphony:builder', model: t.model, label: `build:${t.id}`, phase: 'Green', schema: STOP })

const solo = t => agent(`${brief(t)}

This is a light task: you write the tests and the code. Commit the failing tests first, on their own.
Before you finish, commit your work, then run: ${check(t, 'green')}${rework(t)}`,
  { agentType: 'agent-symphony:solo', model: t.model, label: `solo:${t.id}`, phase: 'Green', schema: STOP })
const light = t => t.level === 'light' && t.kind !== 'characterize'

const review = t => agent(`${brief(t)}

Review the branch: run git -C ${t.worktree} log --stat ${args.base}..HEAD, then git -C ${t.worktree} diff ${args.base}...HEAD
${t.risk?.length ? `This touches ${t.risk.join(', ')}. Look hardest there.` : ''}`,
  { agentType: 'agent-symphony:reviewer', model: 'opus', label: `review:${t.id}`, phase: 'Review', schema: REVIEW })

const end = (t, state, more = {}) => ({ task: t.id, state, ...more, ended: true })
const halted = (t, r) => !r ? end(t, 'agent died') : r.status === 'stopped' ? end(t, 'stopped', { blocked_on: r.blocked_on, report: r }) : null

const results = await pipeline(tasks,
  async t => {
    if (light(t)) return {}
    if (stage === 'green' && t.kind !== 'characterize') return { red_sha: t.red_sha }
    const tests = await write(t)
    return halted(t, tests) ?? (t.kind !== 'characterize' && (stage === 'red' || t.approve_tests)
      ? end(t, 'tests await approval', { tests, red_sha: tests.commits.at(-1) }) : { tests, red_sha: tests.commits.at(-1) })
  },
  async (prev, t) => {
    if (prev.ended || t.kind === 'characterize') return prev
    const built = await (light(t) ? solo(t) : build(t, prev.red_sha))
    return halted(t, built) ?? { ...prev, built }
  },
  async (prev, t) => {
    if (prev.ended) return prev
    const r = await review(t)
    return r ? end(t, 'reviewed', { ...prev, review: r }) : end(t, 'agent died', prev)
  })

return {
  wave: args.wave,
  tasks: tasks.map((t, i) => { const { ended, ...r } = results[i] ?? end(t, 'agent died'); return r }),
  next: 'These are claims. Run `symphony.py check` yourself, then put the results to the owner.',
}

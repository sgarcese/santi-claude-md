// Runs each workflow script against a stand-in for the Workflow runtime.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const AsyncFunction = (async () => {}).constructor
async function run(name, args, reply) {
  const src = readFileSync(new URL(`../workflows/${name}.js`, import.meta.url), 'utf8').replace('export const meta', 'const meta')
  const calls = []
  const agent = async (prompt, opts = {}) => { calls.push({ prompt, ...opts }); return reply(opts, prompt) }
  const pipeline = (items, ...stages) => Promise.all(items.map(async (item, i) => {
    let prev = item
    for (const s of stages) { try { prev = await s(prev, item, i) } catch { return null } }
    return prev
  }))
  const parallel = thunks => Promise.all(thunks.map(t => t().catch(() => null)))
  const out = await new AsyncFunction('agent', 'pipeline', 'parallel', 'phase', 'log', 'args', src)(agent, pipeline, parallel, () => {}, () => {}, args)
  return { out, calls }
}
const task = (id, over = {}) => ({ id, issue: 1, title: 't', branch: `feat/1-${id}`, kind: 'feature', criteria: ['c'], owned: ['a'], tests: ['b'],
  co_touched: [], test_cmd: 'x', risk: [], approve_tests: false, model: 'sonnet', worktree: `/w/${id}`, ...over })
const wave = (tasks, over = {}) => ({ wave: 'W1', stage: 'all', base: 'main', seams: [], manifest: '/m.json', symphony: '/s.py', tasks, ...over })
const done = o => o.agentType?.endsWith('reviewer') ? { verdict: 'accept', findings: [] } : { status: 'done', summary: '', commits: ['abc'], blocked_on: '' }
const roles = calls => calls.map(c => c.agentType.split(':')[1])

test('a lane runs test-writer, builder, reviewer', async () => {
  const { out, calls } = await run('build', wave([task('A')]), done)
  assert.deepEqual(roles(calls), ['test-writer', 'builder', 'reviewer'])
  assert.deepEqual(calls.map(c => c.model), ['opus', 'sonnet', 'opus'])
  assert.equal(out.tasks[0].state, 'reviewed')
})
test('git runs with -C, because cd followed by git is refused', async () => {
  for (const c of (await run('build', wave([task('A')]), done)).calls) {
    assert.ok(c.prompt.includes('git -C /w/A')); assert.ok(!/cd \S+ && git/.test(c.prompt))
  }
})
test('the test-writer commit is the baseline for later checks', async () => {
  const { out, calls } = await run('build', wave([task('A')]), done)
  assert.equal(out.tasks[0].red_sha, 'abc'); assert.ok(calls[1].prompt.includes('--red-sha A=abc'))
  const green = await run('build', wave([task('A', { red_sha: 'def' })], { stage: 'green' }), done)
  assert.ok(green.calls[0].prompt.includes('--red-sha A=def')); assert.equal(green.out.tasks[0].red_sha, 'def')
})
test('a light lane is one builder and one reviewer', async () => {
  const { out, calls } = await run('build', wave([task('A', { level: 'light' })]), done)
  assert.deepEqual(roles(calls), ['solo', 'reviewer']); assert.equal(out.tasks[0].state, 'reviewed')
  assert.ok(!calls[0].prompt.includes('--red-sha'))
})
test('light and standard lanes run in the same wave', async () => {
  assert.equal((await run('build', wave([task('A', { level: 'light' }), task('B')]), done)).calls.length, 5)
})
test('triage uses one agent for all issues and decides nothing', async () => {
  const { out, calls } = await run('triage', { issues: '#1 a #2 b', root: '/r' }, () => ({ issues: [{ issue: 1 }, { issue: 2 }] }))
  assert.equal(calls.length, 1); assert.equal(out.issues.length, 2); assert.ok(!JSON.stringify(calls[0].schema).includes('"level"'))
})
test('triage that dies says so', async () => { await assert.rejects(run('triage', { issues: 'x', root: '/r' }, () => null), /nothing/) })
test('three lanes stay under ten agents', async () => {
  assert.equal((await run('build', wave(['A', 'B', 'C'].map(i => task(i))), done)).calls.length, 9)
})
test('a task that needs its tests approved stops after red', async () => {
  const { out, calls } = await run('build', wave([task('A', { approve_tests: true })]), done)
  assert.deepEqual(roles(calls), ['test-writer']); assert.equal(out.tasks[0].state, 'tests await approval')
})
test('the green stage skips the test-writer', async () => {
  assert.deepEqual(roles((await run('build', wave([task('A', { approve_tests: true })], { stage: 'green' }), done)).calls), ['builder', 'reviewer'])
})
test('tests for existing code go straight to review', async () => {
  assert.deepEqual(roles((await run('build', wave([task('A', { kind: 'characterize', mutations: [] })]), done)).calls), ['test-writer', 'reviewer'])
})
test('a stop ends its own lane only, and is reported', async () => {
  const { out } = await run('build', wave([task('A'), task('B')]), (o, p) =>
    p.includes('/w/A') && o.agentType.endsWith('builder') ? { status: 'stopped', summary: '', commits: [], blocked_on: 'needs z.py' } : done(o))
  assert.equal(out.tasks[0].state, 'stopped'); assert.equal(out.tasks[0].blocked_on, 'needs z.py'); assert.equal(out.tasks[1].state, 'reviewed')
})
test('a dead agent never disappears from the report', async () => {
  const { out } = await run('build', wave([task('A')]), () => null)
  assert.equal(out.tasks[0].state, 'agent died')
})
test('the reviewer is not shown the builder report', async () => {
  const { calls } = await run('build', wave([task('A')]), o => ({ ...done(o), summary: 'BUILDER-CLAIM' }))
  assert.ok(!calls[2].prompt.includes('BUILDER-CLAIM'))
})
test('rework carries the findings to the builder', async () => {
  const { calls } = await run('build', wave([task('A')], { stage: 'green', findings: { A: ['off by one'] } }), done)
  assert.ok(calls[0].prompt.includes('off by one'))
})
test('spike: skeptic sees both inputs, and nobody decides', async () => {
  const { out, calls } = await run('spike', { question: 'Q?', root: '/r', scratch: '/s' }, o => o.label === 'writer' ? '# Spike' : `from ${o.label}`)
  assert.equal(calls.length, 4)
  const skeptic = calls.find(c => c.label === 'skeptic').prompt
  assert.ok(skeptic.includes('from survey') && skeptic.includes('from experiment')); assert.equal(out.document, '# Spike')
})
test('spike says so when a source is missing', async () => {
  const { calls } = await run('spike', { question: 'Q?', root: '/r', scratch: '/s' }, o => o.label === 'survey' ? null : 'x')
  assert.ok(calls.find(c => c.label === 'writer').prompt.includes('survey agent returned nothing'))
})
test('plan returns a draft and its objections', async () => {
  const { out, calls } = await run('plan', { goal: 'g', wave: 'W1', issues: 'i', root: '/r' }, o =>
    o.label === 'critic' ? { objections: ['x'], questions: [] } : o.label === 'mapper' ? { manifest: { wave: 'W1' }, seam_work: [] } : { slices: [] })
  assert.equal(calls.length, 3); assert.deepEqual(out.objections, ['x']); assert.equal(out.manifest.wave, 'W1')
})
test('retro: one rule at most, from collected facts', async () => {
  const { out, calls } = await run('retro', { wave: 'W1', root: '/r', manifest: '/m', stop_reports: [] }, o => o.label === 'facts' ? { facts: ['F1'] } : { rule: 'r' })
  assert.equal(calls.length, 2); assert.ok(calls[1].prompt.includes('F1')); assert.equal(out.proposal.rule, 'r')
})
test('every workflow refuses to start without its input', async () => {
  for (const n of ['build', 'spike', 'plan', 'retro', 'triage']) await assert.rejects(run(n, undefined, done), /args/)
})

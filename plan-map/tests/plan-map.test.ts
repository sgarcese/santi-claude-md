import { expect, mock, test } from 'claude-code/testing'

import {
  ageOf,
  compareNatural,
  fillPlan,
  issueOfBranch,
  orderMilestones,
  pickFocus,
  readPlan,
  statusOf,
} from '../hooks/model'

const PANE = {
  plugin: 'plan-map',
  component: 'Pane',
  requestId: 'plan-map',
  props: {
    title: 'Plan map',
    isFocused: false,
    bodyColumns: 44,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const milestone = (number: number, title: string, o: number, c: number) => ({
  number, title, url: `https://github.com/o/r/milestone/${number}`, dueOn: null,
  state: 'OPEN', o: { totalCount: o }, c: { totalCount: c },
})
const issue = (number: number, title: string) => ({
  number, title, url: `https://github.com/o/r/issues/${number}`, state: 'OPEN',
})

/** A repository on `branch`, beneath the plugin; `isOffline` fails gh. */
function world(on: any, options: { branch: string; root?: boolean; prCloses?: number }) {
  const at = {
    ...options, isOffline: false, asked: [] as number[], opened: 0, isNarrow: false,
    hasBoard: true, reminders: [] as string[], advance: (ms: number) => clock.advance(ms),
  }
  const clock = mock.clock(on, { now: 1_000_000 })
  on('session.append', (_: any, e: any, next: any) => {
    at.reminders.push(e.message.content[0].text)

    return next(e)
  })
  mock.store(on)
  mock.env(on, { HOME: '/home/me' })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.id', () => ({ value: 's1' }))
  on('command.register', () => ({ value: { command: 'plan-map' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__plan-map__steps' } }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('ui.open', () => {
    at.opened += 1

    return { value: at.isNarrow ? { isPlaced: false, reason: 'narrow' } : { isPlaced: true } }
  })
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_: any, e: any) => {
    const argv: string[] = e.argv
    const answer = (stdout: string, exitCode = 0, stderr = '') => ({
      value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (argv.includes('--show-toplevel')) {
      return at.root === false ? answer('', 128, 'not a repo') : answer('/work\n')
    }
    if (argv.includes('symbolic-ref')) return answer(`${at.branch}\n`)
    if (at.isOffline) return answer('', 1, 'error connecting to api.github.com')
    const number = Number(argv.find(a => a.startsWith('number='))?.slice(7))
    if (number) {
      at.asked.push(number)
      const found = number === 999 ? null : {
        ...issue(number, `Issue ${number}`), parent: issue(60, 'Epic'),
        milestone: milestone(2, 'M2.10 Polish', 5, 1),
      }

      return answer(JSON.stringify({ data: { repository: { issue: found } } }), found ? 0 : 1)
    }
    const inMilestone = argv.find(a => a.startsWith('milestone='))
    if (inMilestone) {
      const withBoard = argv.some(a => a.includes('projectItems'))
      if (withBoard && !at.hasBoard) return answer('', 1, 'INSUFFICIENT_SCOPES')
      const part = (n: number, title: string, column: string | null, done = 0, todo = 0, state = 'OPEN') => ({
        ...issue(n, title), state, stateReason: null, done, todo, parent: { number: 60 },
        subIssuesSummary: { total: 0, completed: 0 },
        ...(withBoard ? { projectItems: { nodes: column ? [{ status: { name: column } }] : [] } } : {}),
      })
      const nodes = [
        { ...part(60, 'Epic', 'In Progress'), parent: null, subIssuesSummary: { total: 5, completed: 1 } },
        part(69, 'Shipped part', 'Done', 2, 0, 'CLOSED'),
        part(70, 'Sibling', 'In Progress', 1, 3),
        part(71, 'Issue 71', 'In Progress', 2, 2),
        part(72, 'Issue 72', 'Todo'),
        part(74, 'Later part', 'Todo'),
        part(75, 'Last part', null),
      ]

      return answer(JSON.stringify({ data: { repository: { milestone: { issues: { nodes } } } } }))
    }

    return answer(JSON.stringify({ data: { repository: {
      nameWithOwner: 'o/r', defaultBranchRef: { name: 'main' },
      open: { nodes: [milestone(2, 'M2.10 Polish', 2, 1), milestone(3, 'M2.7 Search', 2, 0)] },
      finished: { totalCount: 4 },
      pullRequests: { nodes: at.prCloses ? [{ ...issue(50, 'A PR'), isDraft: true,
        closingIssuesReferences: { nodes: [{ number: at.prCloses }] } }] : [] },
    } } }))
  })

  return at
}

const words = async (ui: any) =>
  (await ui.findAll({ type: 'Text' })).map((one: any) => one.text).join('\n')

test('branch names give their issue, and other numbers do not', () => {
  expect(issueOfBranch('feat/635-login-page')).toBe(635)
  expect(issueOfBranch('635-login-page')).toBe(635)
  expect(issueOfBranch('fix/issue-12')).toBe(12)
  expect(issueOfBranch('main')).toBeNull()
  expect(issueOfBranch('feat/m2.7-search')).toBeNull()
  expect(issueOfBranch('dependabot/npm/portal-1bb0727b36')).toBeNull()
  expect(issueOfBranch('release/v2-1')).toBeNull()
})

test('milestones order by number, or by date when all have one', () => {
  expect(['M2.10', 'TBD', 'M7', 'M2.7'].sort(compareNatural)).toEqual(['M2.7', 'M2.10', 'M7', 'TBD'])
  const base = { number: 1, url: '', isOpen: true, open: 0, closed: 0 }
  const dated = orderMilestones([
    { ...base, title: 'A', dueOn: '2027-02-01' },
    { ...base, title: 'B', dueOn: '2027-01-01' },
  ])
  expect(dated.map(one => one.title)).toEqual(['B', 'A'])
})

test('a plan-mode plan gives a title and steps', () => {
  expect(readPlan('# Plan: ship it\n## Context\n## Phase A: check\n1. x\n## Phase B: write')).toEqual({
    title: 'ship it',
    steps: [
      { text: 'Phase A: check', status: 'pending' },
      { text: 'Phase B: write', status: 'pending' },
    ],
  })
  expect(readPlan('- [x] one\n- [ ] two').steps.map(s => s.status)).toEqual(['completed', 'pending'])
})

test('the pane places a branch in its milestone, on every surface', async ($, on) => {
  world(on, { branch: 'feat/71-words' })
  await $.command.run({ command: 'plan-map', args: '' } as any)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const text = await words(ui)
    expect(text).toContain('▶ M2.10 Polish')
    expect(text).toContain('○ M2.7 Search')
    expect(text).toContain('4 finished milestones')
    expect(text).toContain('THIS MILESTONE')
    expect(text).toContain('1/5 Epic')
    expect(text).toContain('2/4 Issue 71')
    expect(text).toContain('#71 from the branch name')
    expect(text).toContain('1/4 Sibling')
    expect(text).toContain('Later part')
    expect(text).toContain('✓ 1 closed: #69')
    expect(text).not.toContain('part of #60')
    expect(text).toContain('◐ in progress')
    // With nothing reported, what is next is the first issues not started.
    expect(text).toContain('#72 Issue 72')
    const links = (await ui.findAll({ type: 'Link' })).map((one: any) => one.props?.label ?? one.label)
    expect(links).toContain('#70')
    await ui.unmount()
  }
})

test('the pull request beats the branch, and a pin beats both', async ($, on) => {
  const at = world(on, { branch: 'feat/71-words', prCloses: 72 })
  await $.command.run({ command: 'plan-map', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await words(ui)).toContain('Issue 72')
  await $.command.run({ command: 'plan-map', args: '#73' } as any)
  expect(await words(ui)).toContain('pinned by you')
  await $.command.run({ command: 'plan-map', args: 'auto' } as any)
  expect(await words(ui)).toContain('Issue 72')
  expect(at.asked).toEqual([72, 73, 72])
  await ui.unmount()
})

test('steps Claude reports are drawn, and bad ones are refused', async ($, on) => {
  world(on, { branch: 'main' })
  const ran = await $.tool.call({
    tool: 'mcp__plan-map__steps', title: 'Translate', issue: 80,
    steps: [{ text: 'Extract', status: 'completed' }, { text: 'Wire up', status: 'in_progress' }],
  } as any)
  expect(ran.result).toBe('Shown: 1 of 2 steps done.')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = await words(ui)
  expect(text).toContain('Translate')
  expect(text).toContain('Wire up')
  expect(text).toContain('1/2')
  expect(text).toContain('named by Claude')
  const bad = await $.tool.call({ tool: 'mcp__plan-map__steps', title: 'x', steps: [{ text: 'a', status: 'done' }] } as any)
  expect(bad.deny).toContain('steps must be')
  await ui.unmount()
})

test('needs, running work, next and age are drawn, and a second issue is marked', async ($, on) => {
  const at = world(on, { branch: 'main' })
  await $.tool.call({
    tool: 'mcp__plan-map__steps', title: 'Run the trials', issues: [71, 70],
    needs_user: ['Turn on the Mexico VPN'], running: ['Mexico trials 34/120'], next: ['Grade Mexico'],
    steps: [
      { text: 'Plan', status: 'completed' }, { text: 'Run', status: 'in_progress' },
      { text: 'Grade', status: 'pending' },
    ],
  } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  let text = await words(ui)
  expect(text).toContain('NEEDS YOU')
  expect(text).toContain('Turn on the Mexico VPN')
  expect(text).toContain('Mexico trials 34/120')
  expect(text).toContain('Grade Mexico')
  expect(text).toContain('updated just now')
  expect(text).not.toContain('Plan\n')
  expect(text.indexOf('NEEDS YOU')).toBeLessThan(text.indexOf('NOW'))
  expect(text.indexOf('NOW')).toBeLessThan(text.indexOf('LONG RANGE'))
  expect(text).not.toContain('out of date')
  await at.advance(30 * 60_000)
  await ui.press({ key: 'refresh' })
  text = await words(ui)
  expect(text).toContain('updated 30 min ago')
  expect(text).toContain('may be out of date')
  // A later report with the lists left out clears them.
  await $.tool.call({ tool: 'mcp__plan-map__steps', title: 'Run the trials', steps: [{ text: 'Run', status: 'completed' }] } as any)
  text = await words(ui)
  expect(text).not.toContain('NEEDS YOU')
  expect(text).not.toContain('34/120')
  await ui.unmount()
})

test('without the project scope the issues are still listed', async ($, on) => {
  const at = world(on, { branch: 'feat/71-words' })
  at.hasBoard = false
  await $.command.run({ command: 'plan-map', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = await words(ui)
  expect(text).toContain('2/4 Issue 71')
  expect(text).toContain('Sibling')
  expect(text).not.toContain('◐ in progress')
  await ui.unmount()
})

test('with no issue for the branch, the first milestone with work left is shown', async ($, on) => {
  world(on, { branch: 'batch-8' })
  await $.command.run({ command: 'plan-map', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = await words(ui)
  expect(text).toContain('No issue found for batch-8')
  expect(text).toContain('1/4 Sibling')
  await ui.unmount()
})

test('a long stretch of shell work with no report reminds Claude once', async ($, on) => {
  const at = world(on, { branch: 'main' })
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '' } }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  await $.prompt.submit({ text: 'go' } as any)
  for (let i = 0; i < 12; i++) await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await $.turn.complete({ reason: 'answer', answer: 'done' } as any)
  await $.turn.complete({ reason: 'answer', answer: 'done' } as any)
  await new Promise(done => setTimeout(done, 0))
  expect(at.reminders.length).toBe(1)
  expect(at.reminders[0]).toContain('mcp__plan-map__steps')
})

test('an open pane reads GitHub again by itself', async ($, on) => {
  const at = world(on, { branch: 'feat/71-words' })
  await $.session.start({ cwd: '/work', isInteractive: true } as any)
  await new Promise(done => setTimeout(done, 0))
  const before = at.asked.length
  await at.advance(2 * 60_000)
  await new Promise(done => setTimeout(done, 0))
  expect(at.asked.length).toBeGreaterThan(before)
})

test('small readings: status, age, focus, and an older stored plan', () => {
  expect(statusOf(true, 'In Progress')).toBe('doing')
  expect(statusOf(true, 'In review')).toBe('doing')
  expect(statusOf(true, 'Todo')).toBe('todo')
  expect(statusOf(true, null)).toBe('todo')
  expect(statusOf(false, 'In Progress')).toBe('done')
  expect(ageOf(20_000)).toBe('just now')
  expect(ageOf(3 * 3_600_000)).toBe('3 h ago')
  const base = { number: 1, url: '', isOpen: true, dueOn: null, closed: 1 }
  expect(pickFocus([{ ...base, title: 'A', open: 0 }, { ...base, title: 'B', open: 2 }])?.title).toBe('B')
  expect(fillPlan({ sessionId: 's', title: 'T', issue: 5, issueScope: 'x', steps: [] })).toEqual({
    sessionId: 's', title: 'T', issues: [5], issueScope: 'x', steps: [],
    needsUser: [], running: [], next: [], at: null,
  })
})

test('it says so with no repository, no issue, and no network', async ($, on) => {
  const at = world(on, { branch: 'main' })
  await $.command.run({ command: 'plan-map', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await words(ui)).toContain('No issue found for main')
  await $.command.run({ command: 'plan-map', args: '999' } as any)
  expect(await words(ui)).toContain('#999 is not an issue')
  at.isOffline = true
  await ui.press({ key: 'refresh' })
  const stale = await words(ui)
  expect(stale).toContain('error connecting')
  expect(stale).toContain('M2.7 Search')
  at.root = false
  await ui.press({ key: 'refresh' })
  expect(await words(ui)).toContain('not in a git repository')
  await ui.unmount()
})

test('the first prompt opens the pane, and later ones leave it as the person has it', async ($, on) => {
  const at = world(on, { branch: 'main' })
  at.isNarrow = true
  await $.prompt.submit({ text: 'one' } as any)
  expect(at.opened).toBe(1)
  at.isNarrow = false
  await $.prompt.submit({ text: 'two' } as any)
  expect(at.opened).toBe(2)
  await $.prompt.submit({ text: 'three' } as any)
  expect(at.opened).toBe(2)
})

test('a prompt outside a repository opens nothing', async ($, on) => {
  const at = world(on, { branch: 'main', root: false })
  await $.prompt.submit({ text: 'one' } as any)
  expect(at.opened).toBe(0)
})

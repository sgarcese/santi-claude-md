import { expect, mock, test } from 'claude-code/testing'

import {
  compareNatural,
  issueOfBranch,
  orderMilestones,
  readPlan,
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
  const at = { ...options, isOffline: false, asked: [] as number[] }
  mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  mock.env(on, { HOME: '/home/me' })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.id', () => ({ value: 's1' }))
  on('command.register', () => ({ value: { command: 'plan-map' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__plan-map__steps' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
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
        milestone: { ...milestone(2, 'M2.10 Polish', 5, 1),
          siblings: { nodes: [issue(number, `Issue ${number}`), issue(60, 'Epic'), issue(70, 'Sibling')] } },
      }

      return answer(JSON.stringify({ data: { repository: { issue: found } } }), found ? 0 : 1)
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
    expect(text).toContain('Issue 71')
    expect(text).toContain('from the branch name')
    expect(text).toContain('#70 Sibling')
    expect(text).toContain('part of #60 Epic')
    expect(text).not.toContain('○ #60')
    expect(text).toContain('and 2 more')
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

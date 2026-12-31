import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { IssueSource, Milestone, Plan, RoadMap, Step, View, Work } from '../types'
import {
  ageOf,
  fillPlan,
  issueArgs,
  issueOfBranch,
  orderMilestones,
  pickFocus,
  pickIssue,
  readIssues,
  readList,
  readPlan,
  readSteps,
  roadArgs,
  toIssue,
  toMilestone,
  toWork,
  workArgs,
} from './model'
import type { IssueAnswer, RoadAnswer, WorkAnswer } from './model'

const PANE = 'plan-map'
const TITLE = 'Plan map'
const STALE_MS = 5 * 60_000
const KEPT_PLANS = 30
/** A report older than this, with steps left, is marked as possibly out of date. */
const OLD_MS = 20 * 60_000
/** Shell calls since the last report before Claude is reminded to report, and before each later reminder. */
const NUDGE_AFTER = 12
const NUDGE_AGAIN = 30
/** How often an open pane reads GitHub again by itself. */
const POLL_MS = 2 * 60_000
const SHOWN_STEPS = 7
const SHOWN_WAITING = 5

const view = atom({ plugin: 'plan-map', key: 'view' } as const, null, { shape: 'view-2' })
const plan = atom({ plugin: 'plan-map', key: 'plan' } as const, null, { shape: 'plan-2' })
const folder = atom({ plugin: 'plan-map', key: 'folder' } as const, null)
const isLoading = atom({ plugin: 'plan-map', key: 'isLoading' } as const, false)

const TOOL_DESCRIPTION = `Shows the user where the work stands, in the Plan map pane beside the chat: what they must do, the steps under way, what runs in the background and what comes next, above the GitHub milestone and issues the work belongs to. The pane is how the user follows long work without reading the transcript, and it shows only what you last sent.

Call it when you start work that takes three or more steps, right after a plan is approved, and again whenever any of this changes: a step starts or finishes, the plan changes, background work starts or ends, you begin or stop waiting on the user, or the work moves to another issue. In long work, call it before you end a turn if what it shows is no longer true. Skip it for single-step work and questions.

Send everything each time: each call replaces the last one, and a list you leave out is shown empty.
- steps: the short-range work, in order. One in_progress at a time; completed only once done. Keep finished steps in the list.
- needs_user: what only the user can do or decide before work can go on, each as an instruction to them ("Turn on the Mexico VPN", "Decide: keep or drop Kaohsiung"). Empty when you are not waiting on them.
- running: background work under way, with progress when known ("Mexico trials 34/120").
- next: what comes after these steps, one to three items.
- issues: every GitHub issue this work is for, the main one first.`

const SOURCES: Record<IssueSource, string> = {
  pinned: 'pinned by you',
  claude: 'named by Claude',
  pr: 'from the pull request',
  branch: 'from the branch name',
}

const scopeOf = (root: string, branch: string | null) => `${root}#${branch ?? ''}`
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function git($: EngineInterface, cwd: string, ...args: string[]) {
  const ran = await $.process.run(['git', '-C', cwd, ...args])

  return ran.exitCode === 0 ? ran.stdout.trim() : null
}

/** Where the work is: the followed folder's repository and branch. */
async function locate($: EngineInterface) {
  const cwd = (await read($, folder)) ?? (await $.session.cwd())
  const root = await git($, cwd, 'rev-parse', '--show-toplevel')
  const branch = root && ((await git($, cwd, 'symbolic-ref', '--short', '-q', 'HEAD')) || null)

  return { cwd, root, branch: branch || null }
}

/** One GraphQL answer's repository; a missing issue still comes with data. */
async function ask<T>($: EngineInterface, cwd: string, argv: string[]): Promise<T> {
  const ran = await $.process.run(argv, { cwd, env: { GH_PROMPT_DISABLED: '1' } })
  let repository: T | null | undefined
  try {
    repository = JSON.parse(ran.stdout)?.data?.repository
  } catch {
    // Not JSON: gh's own words, below, say why.
  }
  if (repository) return repository
  throw new Error(ran.stderr.trim().split('\n')[0] || `gh exited with ${ran.exitCode}`)
}

/** Every issue of a milestone, with the board's Status where the token may read it. */
async function fetchWork($: EngineInterface, cwd: string, milestone: number) {
  try {
    const answer = await ask<WorkAnswer>($, cwd, workArgs(milestone, true))

    return { work: answer.milestone?.issues.nodes.map(toWork) ?? [], hasBoard: true }
  } catch {
    const answer = await ask<WorkAnswer>($, cwd, workArgs(milestone, false))

    return { work: answer.milestone?.issues.nodes.map(toWork) ?? [], hasBoard: false }
  }
}

async function fetchMap(
  $: EngineInterface,
  cwd: string,
  branch: string | null,
  named: { pinned: number | null; claude: number | null },
): Promise<RoadMap> {
  const road = await ask<RoadAnswer>($, cwd, roadArgs(branch ?? ''))
  const isDefault = branch === null || branch === road.defaultBranchRef?.name
  const pr = isDefault ? undefined : road.pullRequests.nodes[0]
  const picked = pickIssue({
    ...named,
    pr: pr?.closingIssuesReferences.nodes[0]?.number ?? null,
    branch: issueOfBranch(branch),
  })
  const issue =
    picked.number === null
      ? null
      : (await ask<IssueAnswer>($, cwd, issueArgs(picked.number))).issue

  const milestones = orderMilestones(road.open.nodes.map(toMilestone))
  const current = issue?.milestone ? toMilestone(issue.milestone) : pickFocus(milestones)
  const { work, hasBoard } = current
    ? await fetchWork($, cwd, current.number)
    : { work: [], hasBoard: false }

  return {
    repo: road.nameWithOwner,
    milestones,
    finished: road.finished.totalCount,
    pr: pr
      ? {
          number: pr.number,
          title: pr.title,
          url: pr.url,
          state: pr.state === 'OPEN' && pr.isDraft ? 'draft' : pr.state.toLowerCase(),
        }
      : null,
    issue: issue ? toIssue(issue) : null,
    issueSource: issue ? picked.source : null,
    missingIssue: issue ? null : picked.number,
    parent: issue?.parent ? toIssue(issue.parent) : null,
    current,
    work,
    hasBoard,
  }
}

let latest = 0
let mayHaveChanged = false
/** Shell calls since Claude last reported, and the count at which it is next reminded. */
let workSince = 0
let nudgeAt = NUDGE_AFTER
/** Stops the timer that keeps an open pane current; one per loaded module. */
let polling: { cancel: () => void } | null = null
/** The session whose pane was drawn once; after that the person's close stands. */
let openedFor: string | null = null

async function openPane($: EngineInterface) {
  const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE })
  if (isPlaced) openedFor = await $.session.id()
}

/** Reads git each time, and GitHub when the place moved, went stale or `isForced`. */
async function refresh($: EngineInterface, isForced = false) {
  const mine = ++latest
  const settle = async (next: View) => {
    if (mine === latest) await update($, view, () => next)
  }
  const at = await $.clock.now()
  const { cwd, root, branch } = await locate($)
  if (!root) {
    await settle({
      key: cwd,
      at,
      folder: cwd,
      branch: null,
      map: null,
      error: 'This folder is not in a git repository.',
    })
    if (mine === latest) await update($, isLoading, () => false)

    return
  }

  const scope = scopeOf(root, branch)
  const pin = await $.store.get(`pin:${scope}`)
  const local = await read($, plan)
  const named = {
    pinned: typeof pin === 'number' ? pin : null,
    claude: local?.issueScope === scope ? (local.issues[0] ?? null) : null,
  }
  const key = `${scope}|${named.pinned}|${named.claude}`
  const held = await read($, view)
  const isFresh = held?.key === key && held.error === null && at - held.at < STALE_MS
  if (isFresh && !isForced) {
    if (mine === latest) await update($, isLoading, () => false)

    return
  }

  await update($, isLoading, () => true)
  try {
    const map = await fetchMap($, cwd, branch, named)
    await settle({ key, at, folder: root, branch, map, error: null })
  } catch (error) {
    // Keep what was known of this same place, and say it is not fresh.
    const map = held?.key === key ? held.map : null
    await settle({
      key,
      at,
      folder: root,
      branch,
      map,
      error: `GitHub could not be read: ${messageOf(error)}`,
    })
  } finally {
    if (mine === latest) await update($, isLoading, () => false)
  }
}

/** Brings back a resumed session's plan, and drops another session's. */
async function loadPlan($: EngineInterface) {
  const id = await $.session.id()
  if ((await read($, plan))?.sessionId === id) return
  const kept = fillPlan(await $.store.get(`plan:${id}`))
  await update($, plan, () => kept)
}

async function savePlan(
  $: EngineInterface,
  next: {
    title: string | null
    steps: Step[]
    issues: number[]
    needsUser?: string[]
    running?: string[]
    next?: string[]
    at: number | null
  },
) {
  const sessionId = await $.session.id()
  const { root, branch } = await locate($)
  const scope = root ? scopeOf(root, branch) : null
  const held = await read($, plan)
  const keepsIssues =
    next.issues.length === 0 && held?.sessionId === sessionId && held.issueScope === scope
  const saved: Plan = {
    sessionId,
    title: next.title,
    steps: next.steps,
    issues: keepsIssues ? held.issues : next.issues,
    issueScope: scope,
    needsUser: next.needsUser ?? [],
    running: next.running ?? [],
    next: next.next ?? [],
    at: next.at,
  }
  await update($, plan, () => saved)
  await $.store.set(`plan:${sessionId}`, saved)
  const keys = (await $.store.keys()).filter(key => key.startsWith('plan:'))
  for (const key of keys.slice(0, -KEPT_PLANS)) await $.store.delete(key)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'plan-map',
      description: 'Show where this work stands: what needs you, the steps under way, what is next, and the milestones',
      argumentHint: '[issue number | folder | auto]',
      immediate: true,
    })
    await $.tool.register({
      name: 'steps',
      title: 'Plan steps',
      description: TOOL_DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'What this plan achieves, in a few words' },
          issue: { type: 'integer', description: 'The GitHub issue number the work is for, if it is for one' },
          issues: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Every GitHub issue the work is for, the main one first',
          },
          needs_user: {
            type: 'array',
            items: { type: 'string' },
            description: 'What only the user can do or decide before work can go on; empty when not waiting on them',
          },
          running: {
            type: 'array',
            items: { type: 'string' },
            description: 'Background work under way, with progress when known',
          },
          next: {
            type: 'array',
            items: { type: 'string' },
            description: 'What comes after these steps, one to three items',
          },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string', description: 'The step, under about 60 characters' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
              },
              required: ['text', 'status'],
            },
          },
        },
        required: ['title', 'steps'],
      },
    })
    if (e.isInteractive) {
      // An open pane follows GitHub by itself: issues closed, boxes ticked and
      // board moves made anywhere show within a couple of minutes, and the age
      // of Claude's last report is redrawn. Nothing is read while it is closed.
      polling?.cancel()
      polling = $.clock.every(POLL_MS, () => {
        if (openedFor === null) return
        void refresh($, true).catch(error => $.ui.log(messageOf(error), { to: 'debug' }))
      })
      void (async () => {
        await loadPlan($)
        const { root } = await locate($)
        if (root) await openPane($)
        await refresh($)
      })().catch(error => $.ui.log(messageOf(error), { to: 'debug' }))
    }

    return next(e)
  })

  // An open at session.start is not drawn on a narrow terminal; one that
  // answers a prompt the person entered is, at any width.
  on('prompt.submit', async ($, e, next) => {
    try {
      if (openedFor !== (await $.session.id()) && (await locate($)).root) await openPane($)
    } catch (error) {
      void $.ui.log(messageOf(error), { to: 'debug' })
    }

    return next(e)
  })

  on('command.run', { command: 'plan-map' }, async ($, e) => {
    const arg = e.args.trim()
    let text = 'Plan map opened.'
    const issue = arg.match(/^#?(\d+)$/)
    if (issue || arg === 'auto') {
      const { root, branch } = await locate($)
      if (!root && issue) {
        return { text: 'This folder is not in a git repository, so there is no issue to pin.' }
      }
      if (root && issue) {
        await $.store.set(`pin:${scopeOf(root, branch)}`, Number(issue[1]))
        text = `Pinned #${issue[1]} to ${branch ?? 'this checkout'}. /plan-map auto undoes it.`
      } else {
        // The pin of the followed folder goes, then the folder itself.
        if (root) await $.store.delete(`pin:${scopeOf(root, branch)}`)
        await update($, folder, () => null)
        text = 'Following the session folder and its branch again.'
      }
    } else if (arg) {
      const home = (await $.env.get('HOME')) ?? ''
      const path = arg.replace(/^~(?=\/|$)/, home)
      const root = await git($, path, 'rev-parse', '--show-toplevel').catch(() => null)
      if (!root) return { text: `${arg} is not a folder in a git repository.` }
      await update($, folder, () => root)
      text = `Following ${root}. /plan-map auto goes back to the session folder.`
    }
    await openPane($)
    void refresh($, true).catch(error => $.ui.log(messageOf(error), { to: 'debug' }))

    return { text }
  })

  // Answered here, not at tool.run: it only draws, so it never asks permission.
  on('tool.call', { tool: 'mcp__plan-map__steps' }, async ($, e) => {
    if (e.agentId) return { deny: 'Only the main conversation reports plan steps.' }
    const input = e as {
      title?: unknown
      issue?: unknown
      issues?: unknown
      steps?: unknown
      needs_user?: unknown
      running?: unknown
      next?: unknown
    }
    const steps = readSteps(input.steps)
    if (!steps) {
      return {
        deny: 'steps must be a list of { text, status }, status one of pending, in_progress, completed.',
      }
    }
    const before = await read($, plan)
    await savePlan($, {
      title: typeof input.title === 'string' ? input.title.trim() || null : null,
      issues: readIssues(input.issues, input.issue),
      steps,
      needsUser: readList(input.needs_user),
      running: readList(input.running),
      next: readList(input.next),
      at: await $.clock.now(),
    })
    workSince = 0
    nudgeAt = NUDGE_AFTER
    if (before === null) void $.ui.open({ id: PANE, title: TITLE })
    void refresh($).catch(error => $.ui.log(messageOf(error), { to: 'debug' }))
    const done = steps.filter(step => step.status === 'completed').length

    return { result: `Shown: ${done} of ${steps.length} steps done.` }
  })

  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    const ran = await next(e)
    if (!e.agentId && ran.deny === undefined && !ran.isError && ran.result?.plan) {
      await savePlan($, { ...readPlan(ran.result.plan), issues: [], at: null })
    }

    return ran
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (/\bgh\b|\bgit\b.*\b(push|merge)\b/.test(e.command)) mayHaveChanged = true
    if (!e.agentId) workSince += 1

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    const isForced = mayHaveChanged
    mayHaveChanged = false
    // The pane shows only what Claude last sent: after a long stretch of work
    // with no report, say so to the model, and again if the stretch goes on.
    if (!e.agentId && workSince >= nudgeAt && openedFor !== null) {
      nudgeAt = workSince + NUDGE_AGAIN
      void (async () => {
        if (openedFor !== (await $.session.id())) return
        const held = await read($, plan)
        const text = held?.steps.length
          ? `The Plan map pane still shows the steps you sent ${workSince} shell calls ago. If they are no longer true, call mcp__plan-map__steps with the whole current picture: steps, needs_user, running, next and issues.`
          : `The Plan map pane shows no steps for this work. If it takes three or more steps, call mcp__plan-map__steps with steps, needs_user, running, next and issues.`
        await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
      })().catch(error => $.ui.log(messageOf(error), { to: 'debug' }))
    }
    void loadPlan($)
      .then(() => refresh($, isForced))
      .catch(error => $.ui.log(messageOf(error), { to: 'debug' }))

    return next(e)
  })


  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Link, Text } = $.ui.resolve(e)
    const now = await read($, view)
    const local = await read($, plan)
    const loading = await read($, isLoading)
    const clock = await $.clock.now()
    const map = now?.map ?? null

    const count = (one: Milestone) => `${one.closed}/${one.open + one.closed}`
    const due = (one: Milestone) => (one.dueOn ? `  due ${one.dueOn.slice(0, 10)}` : '')
    const meter = (done: number, total: number) => {
      const cells = 12
      const full = total === 0 ? 0 : Math.floor((done / total) * cells)

      return (
        <Text>
          <Text color="success">{'█'.repeat(full)}</Text>
          <Text dimColor>{'░'.repeat(cells - full)}</Text> {done}/{total}
        </Text>
      )
    }

    // Short range: what Claude last reported.
    const steps = local?.steps ?? []
    const done = steps.filter(step => step.status === 'completed').length
    const left = steps.filter(step => step.status !== 'completed')
    const shownSteps = left.slice(0, SHOWN_STEPS)
    const age = local?.at ? clock - local.at : null
    const isOld = age !== null && age > OLD_MS && left.length > 0
    const needsUser = local?.needsUser ?? []
    const running = local?.running ?? []

    // Middle range: the milestone in focus, its issues by where they stand.
    const current = map?.current ?? null
    const scope = now ? scopeOf(now.folder, now.branch) : null
    const named = local?.issueScope === scope ? (local?.issues ?? []) : []
    const active = new Set([...named, ...(map?.issue ? [map.issue.number] : [])])
    const work = map?.work ?? []
    const epics = work.filter(one => one.parts > 0)
    const parts = work.filter(one => one.parts === 0)
    const underWay = parts.filter(one => one.status !== 'done' && active.has(one.number))
    const doing = parts.filter(one => one.status === 'doing' && !active.has(one.number))
    const waiting = parts.filter(one => one.status === 'todo' && !active.has(one.number))
    const closed = parts.filter(one => one.status === 'done')
    const isListed = (number: number | undefined) => work.some(one => one.number === number)
    const upNext = [...(local?.next ?? []), ...waiting.slice(0, 2).map(one => `#${one.number} ${one.title}`)]

    const boxes = (one: Work) => (one.boxes > 0 ? `${one.boxesDone}/${one.boxes} ` : '')
    const row = (one: Work, mark: string, color: 'claude' | 'success' | undefined, isBold = false) => (
      <Box gap={1}>
        <Text color={color}>{mark}</Text>
        <Link href={one.url} label={`#${one.number}`} />
        <Text bold={isBold} dimColor={one.status === 'done'} wrap="truncate-end">
          <Text dimColor>{boxes(one)}</Text>
          {one.title}
        </Text>
      </Box>
    )

    // Long range: every open milestone, the one in focus marked.
    const milestones =
      map && current && !map.milestones.some(one => one.number === current.number)
        ? [current, ...map.milestones]
        : (map?.milestones ?? [])

    return (
      <Box flexDirection="column" gap={1}>
        {needsUser.length > 0 && (
          <Box flexDirection="column">
            <Text bold color="warning">
              NEEDS YOU
            </Text>
            {needsUser.map(one => (
              <Box gap={1}>
                <Text color="warning">!</Text>
                <Text bold>{one}</Text>
              </Box>
            ))}
          </Box>
        )}

        <Box flexDirection="column">
          <Text bold wrap="truncate-end">
            NOW
            {age !== null && (
              <Text dimColor>
                {'  '}updated {ageOf(age)}
              </Text>
            )}
          </Text>
          {local?.title && <Text>{local.title}</Text>}
          {isOld && <Text color="warning">These steps may be out of date.</Text>}
          {steps.length > 0 ? (
            meter(done, steps.length)
          ) : (
            <Text dimColor>No steps yet. Claude lists them when multi-step work starts.</Text>
          )}
          {shownSteps.map(step => (
            <Box gap={1}>
              <Text color={step.status === 'in_progress' ? 'claude' : undefined}>
                {step.status === 'in_progress' ? '▶' : '○'}
              </Text>
              <Text bold={step.status === 'in_progress'}>{step.text}</Text>
            </Box>
          ))}
          {left.length > shownSteps.length && (
            <Text dimColor>  and {left.length - shownSteps.length} more steps</Text>
          )}
          {running.map(one => (
            <Box gap={1}>
              <Text color="claude">⟳</Text>
              <Text dimColor>{one}</Text>
            </Box>
          ))}
        </Box>

        {upNext.length > 0 && (
          <Box flexDirection="column">
            <Text bold>NEXT</Text>
            {upNext.map(one => (
              <Box gap={1}>
                <Text dimColor>→</Text>
                <Text wrap="truncate-end">{one}</Text>
              </Box>
            ))}
          </Box>
        )}

        {map && (
          <Box flexDirection="column">
            <Text bold wrap="truncate-end">
              THIS MILESTONE{current ? <Text dimColor>  {current.title}</Text> : ''}
            </Text>
            {current ? (
              <Box>
                {meter(current.closed, current.open + current.closed)}
                <Text dimColor>
                  {' issues'}
                  {current.isOpen ? '' : ' (closed)'}
                  {due(current)}
                </Text>
              </Box>
            ) : (
              <Text dimColor>No open milestones.</Text>
            )}
            {epics.map(one => (
              <Box gap={1}>
                <Text dimColor>epic</Text>
                <Link href={one.url} label={`#${one.number}`} />
                <Text wrap="truncate-end">
                  <Text dimColor>
                    {one.partsDone}/{one.parts}{' '}
                  </Text>
                  {one.title}
                </Text>
              </Box>
            ))}
            {map.parent && !isListed(map.parent.number) && (
              <Text dimColor wrap="truncate-end">
                part of #{map.parent.number} {map.parent.title}
              </Text>
            )}
            {underWay.map(one => row(one, '▶', 'claude', true))}
            {map.issue && !isListed(map.issue.number) && (
              <Box gap={1}>
                <Text color="claude">{map.issue.isOpen ? '▶' : '✓'}</Text>
                <Link href={map.issue.url} label={`#${map.issue.number}`} />
                <Text bold wrap="truncate-end">
                  {map.issue.title}
                </Text>
              </Box>
            )}
            {map.issue ? (
              <Text dimColor>
                {'  '}#{map.issue.number} {map.issueSource ? SOURCES[map.issueSource] : ''}
                {map.issue.isOpen ? '' : ', closed'}
                {isListed(map.issue.number) ? '' : ', in no milestone'}
              </Text>
            ) : (
              named.length === 0 && (
                <Text dimColor>
                  {map.missingIssue === null
                    ? `No issue found for ${now?.branch ?? 'this checkout'}.`
                    : `#${map.missingIssue} is not an issue in this repository.`}{' '}
                  Set one with /plan-map 123
                </Text>
              )
            )}
            {map.pr && (
              <Box gap={1} paddingLeft={2}>
                <Link href={map.pr.url} label={`PR #${map.pr.number}`} />
                <Text dimColor>{map.pr.state}</Text>
              </Box>
            )}
            {doing.map(one => row(one, '◐', undefined))}
            {waiting.slice(0, SHOWN_WAITING).map(one => row(one, '○', undefined))}
            {waiting.length > SHOWN_WAITING && (
              <Text dimColor>  and {waiting.length - SHOWN_WAITING} more not started</Text>
            )}
            {closed.length > 0 && (
              <Text dimColor wrap="truncate-end">
                ✓ {closed.length} closed: {closed.map(one => `#${one.number}`).join(' ')}
              </Text>
            )}
            {current && work.length > 0 && (
              <Text dimColor>
                {map.hasBoard ? '▶ this work  ◐ in progress  ○ not started' : '▶ this work  ○ open'}
              </Text>
            )}
          </Box>
        )}

        <Box flexDirection="column">
          <Text bold wrap="truncate-end">
            LONG RANGE{map ? <Text dimColor>  {map.repo}</Text> : ''}
          </Text>
          {now === null && <Text dimColor>Reading GitHub…</Text>}
          {now?.error && <Text color="warning">{now.error}</Text>}
          {now !== null && map === null && (
            <Text dimColor>Follow another folder with /plan-map ~/path/to/repo</Text>
          )}
          {map && map.finished > 0 && (
            <Text dimColor>
              ✓ {map.finished} finished milestone{map.finished === 1 ? '' : 's'}
            </Text>
          )}
          {milestones.map(one => (
            <Text
              bold={one.number === current?.number}
              color={one.number === current?.number ? 'claude' : undefined}
              wrap="truncate-end"
            >
              {one.number === current?.number ? '▶' : '○'} {one.title}
              <Text dimColor>
                {'  '}
                {count(one)}
                {due(one)}
              </Text>
            </Text>
          ))}
          {now?.branch && (
            <Text dimColor wrap="truncate-middle">
              on {now.branch}
            </Text>
          )}
        </Box>

        <Button
          key="refresh"
          label={loading ? 'Refreshing…' : 'Refresh'}
          hotkey="r"
          onPress={() => refresh($, true)}
        />
      </Box>
    )
  })
}

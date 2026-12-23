import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { IssueSource, Milestone, Plan, RoadMap, Step, View } from '../types'
import {
  issueArgs,
  issueOfBranch,
  orderMilestones,
  pickIssue,
  readPlan,
  readSteps,
  roadArgs,
  toIssue,
  toMilestone,
} from './model'
import type { IssueAnswer, RoadAnswer } from './model'

const PANE = 'plan-map'
const TITLE = 'Plan map'
const STALE_MS = 5 * 60_000
const KEPT_PLANS = 30

const view = atom({ plugin: 'plan-map', key: 'view' } as const, null, { shape: 'view-1' })
const plan = atom({ plugin: 'plan-map', key: 'plan' } as const, null, { shape: 'plan-1' })
const folder = atom({ plugin: 'plan-map', key: 'folder' } as const, null)
const isLoading = atom({ plugin: 'plan-map', key: 'isLoading' } as const, false)

const TOOL_DESCRIPTION = `Shows the user the steps of the work under way, in the Plan map pane beside the chat, under the GitHub milestone and issue it belongs to.

Call it when you start work that takes three or more steps, right after a plan is approved, and again whenever a step starts or finishes or the plan changes. Send the whole list each time: it replaces the last one. Keep one step in_progress at a time, and mark a step completed only once it is done. Set issue when you know which GitHub issue the work is for. Skip it for single-step work and questions.`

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

  return {
    repo: road.nameWithOwner,
    milestones: orderMilestones(road.open.nodes.map(toMilestone)),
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
    current: issue?.milestone ? toMilestone(issue.milestone) : null,
    siblings: issue?.milestone?.siblings.nodes.map(toIssue) ?? [],
  }
}

let latest = 0
let mayHaveChanged = false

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
    claude: local?.issueScope === scope ? local.issue : null,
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
  const kept = (await $.store.get(`plan:${id}`)) as Plan | undefined
  await update($, plan, () => kept ?? null)
}

async function savePlan(
  $: EngineInterface,
  next: { title: string | null; steps: Step[]; issue: number | null },
) {
  const sessionId = await $.session.id()
  const { root, branch } = await locate($)
  const scope = root ? scopeOf(root, branch) : null
  const held = await read($, plan)
  const keepsIssue =
    next.issue === null && held?.sessionId === sessionId && held.issueScope === scope
  const saved: Plan = {
    sessionId,
    title: next.title,
    steps: next.steps,
    issue: keepsIssue ? held.issue : next.issue,
    issueScope: scope,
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
      description: 'Show where this work sits: milestones, issue, and current steps',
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
          issue: { type: 'integer', description: 'The GitHub issue number the work is for, if known' },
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
      void (async () => {
        await loadPlan($)
        const { root } = await locate($)
        if (root) await $.ui.open({ id: PANE, title: TITLE })
        await refresh($)
      })().catch(error => $.ui.log(messageOf(error), { to: 'debug' }))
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
    await $.ui.open({ id: PANE, title: TITLE })
    void refresh($, true).catch(error => $.ui.log(messageOf(error), { to: 'debug' }))

    return { text }
  })

  // Answered here, not at tool.run: it only draws, so it never asks permission.
  on('tool.call', { tool: 'mcp__plan-map__steps' }, async ($, e) => {
    if (e.agentId) return { deny: 'Only the main conversation reports plan steps.' }
    const input = e as { title?: unknown; issue?: unknown; steps?: unknown }
    const steps = readSteps(input.steps)
    if (!steps) {
      return {
        deny: 'steps must be a list of { text, status }, status one of pending, in_progress, completed.',
      }
    }
    const before = await read($, plan)
    await savePlan($, {
      title: typeof input.title === 'string' ? input.title.trim() || null : null,
      issue: Number.isInteger(input.issue) ? (input.issue as number) : null,
      steps,
    })
    if (before === null) void $.ui.open({ id: PANE, title: TITLE })
    void refresh($).catch(error => $.ui.log(messageOf(error), { to: 'debug' }))
    const done = steps.filter(step => step.status === 'completed').length

    return { result: `Shown: ${done} of ${steps.length} steps done.` }
  })

  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    const ran = await next(e)
    if (!e.agentId && ran.deny === undefined && !ran.isError && ran.result?.plan) {
      await savePlan($, { ...readPlan(ran.result.plan), issue: null })
    }

    return ran
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (/\bgh\b|\bgit\b.*\b(push|merge)\b/.test(e.command)) mayHaveChanged = true

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    const isForced = mayHaveChanged
    mayHaveChanged = false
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

    const current = map?.current ?? null
    // A finished milestone is only listed while the work sits in it.
    const milestones =
      map && current && !map.milestones.some(one => one.number === current.number)
        ? [current, ...map.milestones]
        : (map?.milestones ?? [])
    // The issue and its parent have lines of their own.
    const listed = [map?.issue?.number, map?.parent?.number]
    const others = map?.siblings.filter(one => !listed.includes(one.number)) ?? []
    const listedOpen = (map?.siblings.length ?? 0) - others.length
    const shown = others.slice(0, 5)
    const openElsewhere = (current?.open ?? 0) - listedOpen - shown.length
    const steps = local?.steps ?? []
    const done = steps.filter(step => step.status === 'completed').length

    return (
      <Box flexDirection="column" gap={1}>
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
          {map && milestones.length === 0 && <Text dimColor>No open milestones.</Text>}
          {milestones.map(one =>
            one.number === current?.number ? (
              <Box flexDirection="column">
                <Text bold color="claude" wrap="truncate-end">
                  ▶ {one.title}
                  {one.isOpen ? '' : ' (closed)'}
                </Text>
                <Box paddingLeft={2}>
                  {meter(one.closed, one.open + one.closed)}
                  <Text dimColor>{due(one)}</Text>
                </Box>
              </Box>
            ) : (
              <Text wrap="truncate-end">
                ○ {one.title}
                <Text dimColor>
                  {'  '}
                  {count(one)}
                  {due(one)}
                </Text>
              </Text>
            ),
          )}
        </Box>

        {map && (
          <Box flexDirection="column">
            <Text bold>THIS ISSUE</Text>
            {map.issue ? (
              <Box flexDirection="column">
                {map.parent && (
                  <Text dimColor wrap="truncate-end">
                    part of #{map.parent.number} {map.parent.title}
                  </Text>
                )}
                <Box gap={1}>
                  <Text color="claude">{map.issue.isOpen ? '▶' : '✓'}</Text>
                  <Link href={map.issue.url} label={`#${map.issue.number}`} />
                </Box>
                <Box paddingLeft={2}>
                  <Text>{map.issue.title}</Text>
                </Box>
                <Box paddingLeft={2} flexDirection="column">
                  <Text dimColor>
                    {map.issueSource ? SOURCES[map.issueSource] : ''}
                    {map.issue.isOpen ? '' : ', closed'}
                    {current ? '' : ', in no milestone'}
                  </Text>
                </Box>
              </Box>
            ) : (
              <Text dimColor>
                {map.missingIssue === null
                  ? `No issue found for ${now?.branch ?? 'this checkout'}.`
                  : `#${map.missingIssue} is not an issue in this repository.`}{' '}
                Set one with /plan-map 123
              </Text>
            )}
            {map.pr && (
              <Box gap={1} paddingLeft={2}>
                <Link href={map.pr.url} label={`PR #${map.pr.number}`} />
                <Text dimColor>{map.pr.state}</Text>
              </Box>
            )}
            {current && others.length > 0 && (
              <Box flexDirection="column" marginTop={1}>
                <Text dimColor>Also open in this milestone</Text>
                {shown.map(one => (
                  <Text dimColor wrap="truncate-end">
                    ○ #{one.number} {one.title}
                  </Text>
                ))}
                {openElsewhere > 0 && <Text dimColor>  and {openElsewhere} more</Text>}
              </Box>
            )}
          </Box>
        )}

        <Box flexDirection="column">
          <Text bold>RIGHT NOW</Text>
          {now?.branch && (
            <Text dimColor wrap="truncate-middle">
              {now.branch}
            </Text>
          )}
          {local?.title && <Text>{local.title}</Text>}
          {steps.length > 0 ? (
            meter(done, steps.length)
          ) : (
            <Text dimColor>No steps yet. Claude lists them when multi-step work starts.</Text>
          )}
          {steps.map(step => (
            <Box gap={1}>
              <Text color={step.status === 'pending' ? undefined : step.status === 'completed' ? 'success' : 'claude'}>
                {step.status === 'completed' ? '✓' : step.status === 'in_progress' ? '▶' : '○'}
              </Text>
              <Text dimColor={step.status === 'completed'} bold={step.status === 'in_progress'}>
                {step.text}
              </Text>
            </Box>
          ))}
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

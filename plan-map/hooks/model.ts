import type { Issue, IssueSource, Milestone, Step, StepStatus } from '../types'

/** `feat/635-login-page`, `635-login-page`, `issue-635`: the issue a branch names. */
export function issueOfBranch(branch: string | null): number | null {
  const found = branch?.match(
    /(?:^|\/)(?:(?:issues?|gh|fix|feat|feature|bug|task|chore|docs)[-_])?#?(\d{1,7})(?=[-_/]|$)/i,
  )

  return found ? Number(found[1]) : null
}

/** What names the current issue, most deliberate first. */
export function pickIssue(from: Record<IssueSource, number | null>): {
  number: number | null
  source: IssueSource | null
} {
  for (const source of ['pinned', 'claude', 'pr', 'branch'] as const) {
    const number = from[source]
    if (number !== null) return { number, source }
  }

  return { number: null, source: null }
}

/** M2.9 before M2.10. */
export function compareNatural(a: string, b: string): number {
  const left = a.toLowerCase().match(/\d+|\D+/g) ?? []
  const right = b.toLowerCase().match(/\d+|\D+/g) ?? []
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i]!
    const y = right[i]!
    if (x === y) continue
    const byNumber = Number(x) - Number(y)
    if (!Number.isNaN(byNumber) && byNumber !== 0) return byNumber

    return x < y ? -1 : 1
  }

  return left.length - right.length
}

/** By due date when every milestone has one, else by the numbers in titles. */
export function orderMilestones(list: readonly Milestone[]): Milestone[] {
  const isDated = list.every(one => one.dueOn !== null)

  return [...list].sort(
    (a, b) =>
      (isDated ? a.dueOn!.localeCompare(b.dueOn!) : 0) ||
      compareNatural(a.title, b.title),
  )
}

export function readSteps(value: unknown): Step[] | null {
  if (!Array.isArray(value)) return null
  const steps: Step[] = []
  for (const one of value) {
    const { text, status } = (one ?? {}) as { text?: unknown; status?: unknown }
    if (typeof text !== 'string' || !text.trim()) return null
    if (!['pending', 'in_progress', 'completed'].includes(status as string)) return null
    steps.push({ text: oneLine(text), status: status as StepStatus })
  }

  return steps
}

/**
 * A first reading of a plan-mode plan, until Claude reports steps itself: its
 * title, and its checkboxes, else its Phase/Step headings, else its top-level
 * numbered list.
 */
export function readPlan(markdown: string): { title: string | null; steps: Step[] } {
  const lines = markdown.replace(/```[\s\S]*?```/g, '').split('\n')
  const title = lines.find(line => /^#\s+/.test(line))
  const pick = (pattern: RegExp) =>
    lines.flatMap(line => {
      const found = line.match(pattern)

      return found ? [found] : []
    })
  const boxes = pick(/^\s*[-*]\s+\[([ xX])\]\s+(.+)/)
  if (boxes.length > 0) {
    return {
      title: heading(title),
      steps: boxes.map(box => ({
        text: oneLine(box[2]!),
        status: box[1] === ' ' ? 'pending' : 'completed',
      })),
    }
  }
  const headings = pick(/^#{2,4}\s+((?:(?:phase|step|stage|part)\s+\w+|\d+[.):]).*)/i)
  const rows = headings.length > 0 ? headings : pick(/^\d+[.)]\s+(.+)/)

  return {
    title: heading(title),
    steps: rows.map(row => ({ text: oneLine(row[1]!), status: 'pending' })),
  }
}

const heading = (line: string | undefined) =>
  line === undefined ? null : oneLine(line.replace(/^#\s+/, '').replace(/^plan:\s*/i, ''))

const oneLine = (text: string) =>
  text.replace(/\*\*|`/g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()

const ROAD = `query($owner:String!,$repo:String!,$branch:String!){
  repository(owner:$owner,name:$repo){
    nameWithOwner
    defaultBranchRef{name}
    open:milestones(states:OPEN,first:100){nodes{...M}}
    finished:milestones(states:CLOSED){totalCount}
    pullRequests(headRefName:$branch,first:1,orderBy:{field:CREATED_AT,direction:DESC}){
      nodes{number title url state isDraft closingIssuesReferences(first:1){nodes{number}}}
    }
  }
}
fragment M on Milestone{number title url dueOn state o:issues(states:OPEN){totalCount} c:issues(states:CLOSED){totalCount}}`

const ISSUE = `query($owner:String!,$repo:String!,$number:Int!){
  repository(owner:$owner,name:$repo){
    issue(number:$number){
      number title url state
      parent{number title url state}
      milestone{number title url dueOn state o:issues(states:OPEN){totalCount} c:issues(states:CLOSED){totalCount}
        siblings:issues(states:OPEN,first:20,orderBy:{field:CREATED_AT,direction:ASC}){nodes{number title url state}}}
    }
  }
}`

// gh fills in {owner} and {repo} from the folder it runs in.
const REPO = ['-F', 'owner={owner}', '-F', 'repo={repo}']
export const roadArgs = (branch: string) => [
  'gh', 'api', 'graphql', ...REPO, '-f', `branch=${branch}`, '-f', `query=${ROAD}`,
]
export const issueArgs = (number: number) => [
  'gh', 'api', 'graphql', ...REPO, '-F', `number=${number}`, '-f', `query=${ISSUE}`,
]

type RawIssue = { number: number; title: string; url: string; state: string }
type RawMilestone = {
  number: number
  title: string
  url: string
  dueOn: string | null
  state: string
  o: { totalCount: number }
  c: { totalCount: number }
}
export type RoadAnswer = {
  nameWithOwner: string
  defaultBranchRef: { name: string } | null
  open: { nodes: RawMilestone[] }
  finished: { totalCount: number }
  pullRequests: {
    nodes: (RawIssue & {
      isDraft: boolean
      closingIssuesReferences: { nodes: { number: number }[] }
    })[]
  }
}
export type IssueAnswer = {
  issue:
    | (RawIssue & {
        parent: RawIssue | null
        milestone: (RawMilestone & { siblings: { nodes: RawIssue[] } }) | null
      })
    | null
}

export const toIssue = (raw: RawIssue): Issue => ({
  number: raw.number,
  title: oneLine(raw.title),
  url: raw.url,
  isOpen: raw.state === 'OPEN',
})
export const toMilestone = (raw: RawMilestone): Milestone => ({
  number: raw.number,
  title: oneLine(raw.title),
  url: raw.url,
  dueOn: raw.dueOn,
  isOpen: raw.state === 'OPEN',
  open: raw.o.totalCount,
  closed: raw.c.totalCount,
})

export type StepStatus = 'pending' | 'in_progress' | 'completed'
export type Step = { text: string; status: StepStatus }

/** The local plan, as Claude last reported it. */
export type Plan = {
  sessionId: string
  title: string | null
  issue: number | null
  /** Where Claude named the issue; it stops counting after a branch switch. */
  issueScope: string | null
  steps: Step[]
}

export type Issue = { number: number; title: string; url: string; isOpen: boolean }
export type Milestone = {
  number: number
  title: string
  url: string
  dueOn: string | null
  isOpen: boolean
  open: number
  closed: number
}
export type PullRequest = { number: number; title: string; url: string; state: string }

export type IssueSource = 'pinned' | 'claude' | 'pr' | 'branch'

export type RoadMap = {
  repo: string
  milestones: Milestone[]
  finished: number
  pr: PullRequest | null
  issue: Issue | null
  issueSource: IssueSource | null
  /** An issue number that was asked for and does not exist here. */
  missingIssue: number | null
  parent: Issue | null
  current: Milestone | null
  /** Open issues of the current milestone. */
  siblings: Issue[]
}

export type View = {
  key: string
  at: number
  folder: string
  branch: string | null
  map: RoadMap | null
  error: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'plan-map': {
      view: Shaped<View | null>
      plan: Shaped<Plan | null>
      folder: string | null
      isLoading: boolean
    }
  }
}

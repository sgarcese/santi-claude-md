export type StepStatus = 'pending' | 'in_progress' | 'completed'
export type Step = { text: string; status: StepStatus }

/** The local plan, as Claude last reported it. */
export type Plan = {
  sessionId: string
  title: string | null
  /** The issues the work is for, the main one first. */
  issues: number[]
  /** Where Claude named the issues; they stop counting after a branch switch. */
  issueScope: string | null
  steps: Step[]
  /** What only the person can do or decide before the work can go on. */
  needsUser: string[]
  /** Background work under way: a test run, a build, a subagent. */
  running: string[]
  /** What comes after the listed steps. */
  next: string[]
  /** When Claude last reported, in epoch milliseconds; null for a plan-mode plan. */
  at: number | null
}

export type Issue = { number: number; title: string; url: string; isOpen: boolean }

/** Where an issue stands: closed, under way on the board, or waiting. */
export type WorkStatus = 'done' | 'doing' | 'todo'

/** One issue of the milestone in focus, with what the board and its body say. */
export type Work = Issue & {
  status: WorkStatus
  /** Closed as not planned. */
  isDropped: boolean
  /** Checked and total boxes of the task list in its body. */
  boxesDone: number
  boxes: number
  /** Closed and total sub-issues; an issue with any is an epic. */
  partsDone: number
  parts: number
  parent: number | null
}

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
  /** The milestone in focus: the issue's, else the first open one with work left. */
  current: Milestone | null
  /** Every issue of the milestone in focus, oldest first. */
  work: Work[]
  /** Whether a project board's Status column could be read. */
  hasBoard: boolean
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

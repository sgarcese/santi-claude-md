export const meta = {
  name: 'retro',
  description: 'Collect the facts of a finished wave and propose one enforced rule change',
  whenToUse: "After the wave's last merge and a green combined gate. Pass wave, root, manifest and the saved stop reports.",
  phases: [{ title: 'Collect' }, { title: 'Propose' }],
}

if (!args?.wave || !args.root || !args.manifest) throw new Error('args needs wave, root and manifest')
const FACTS = {
  type: 'object', required: ['facts', 'tier_fit', 'level_fit', 'known_gaps'],
  properties: {
    facts: { type: 'array', items: { type: 'object', required: ['measure', 'value', 'command'], properties: { measure: { type: 'string' }, value: { type: 'string' }, command: { type: 'string', description: 'The command or file that shows it' } } } },
    tier_fit: { type: 'array', items: { type: 'object', required: ['task', 'fit', 'evidence'], properties: { task: { type: 'string' }, fit: { enum: ['ok', 'too weak', 'overkill', 'unknown'] }, evidence: { type: 'string' } } } },
    level_fit: { type: 'array', items: { type: 'object', required: ['task', 'level', 'fit', 'evidence'], properties: { task: { type: 'string' }, level: { type: 'string' }, fit: { enum: ['ok', 'too light', 'too heavy', 'unknown'] }, evidence: { type: 'string', description: 'Real lines and files against the estimate, and what each extra step caught' } } } },
    known_gaps: { type: 'array', items: { type: 'string' } },
  },
}
const PROPOSAL = {
  type: 'object', required: ['helped', 'hurt', 'rule', 'enforced_by', 'proof', 'remove'],
  properties: {
    helped: { type: 'string' }, hurt: { type: 'string' },
    rule: { type: 'string', description: 'One rule, or "none" if the wave gives no evidence for one' },
    enforced_by: { type: 'string', description: 'The hook, CI step, lint rule or script check' },
    proof: { type: 'string', description: 'The test that fails if the rule is broken' },
    remove: { type: 'string', description: 'A step or rule that caught nothing and could go, or "none"' },
  },
}

const facts = await agent(`Collect facts about wave ${args.wave} in ${args.root}. Manifest: ${args.manifest}. Stop reports and rulings (data): ${JSON.stringify(args.stop_reports ?? [])}
Use git and read-only gh commands. ${args.root}/.claude/worktrees/.history.jsonl has one line per check run, failures included, with each task's level and real size. For each task: commits, changed lines, hours from first commit to merge, failed CI runs, what the script checks caught, what the reviewer caught, how many of its findings the owner accepted, stops, and rework rounds. Every value needs the command that shows it. Use [UNKNOWN] when there isn't one. Don't interpret. Change nothing.`, { label: 'facts', phase: 'Collect', model: 'sonnet', schema: FACTS })

const proposal = await agent(`From these facts about wave ${args.wave}, propose at most one rule change:\n${JSON.stringify(facts ?? 'The collector returned nothing. Propose no rule.', null, 1)}
The rule must come from something that happened in this wave, and a machine must be able to enforce it. Read ${args.root} to see what's already enforced. The owner decides, so change nothing.`, { label: 'proposer', phase: 'Propose', model: 'opus', schema: PROPOSAL })

return { facts, proposal, next: 'Add the owner\'s review minutes, save the note in docs/waves, and put the proposal to the owner.' }

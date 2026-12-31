export const meta = {
  name: '{{workflowName}}',
  description: 'Rewrite a whole project in another language: one agent for each part, and each part compared with the original',
  whenToUse: 'The user asks to rewrite, port or convert a whole project to another programming language',
  phases: [
    { title: 'Plan', detail: 'split the project into parts and record what the original does' },
    { title: 'Rewrite', detail: 'one agent for each part, several at a time, until its check has passed' },
    { title: 'Finish', detail: 'compare the whole program, its server and its pages, and repair what differs' },
    { title: 'Review', detail: 'try inputs that no writer has seen, read the code, measure both versions' },
  ],
}

// Input: "rust", or {"to": "rust", "only": "packages/core", "agents": 6, "most": 150}. Without a language it goes on with the open rewrite.
const wish = typeof args === 'string' ? { to: args.trim() } : Array.isArray(args) ? { to: args[0] } : (args ?? {})
const AT_ONCE = Math.max(1, Math.min(16, Number(wish.agents) || 6))
/** A run starts at most 150 agents unless `most` asks for more (up to 900). The rest of a larger project goes on in the next run. */
const MOST = Math.max(1, Math.min(900, Number(wish.most) || 150))
const ROUNDS = 5

const text = { type: 'string' }
const yes = { type: 'boolean' }
const names = { type: 'array', items: text }
const answer = (properties) => ({ type: 'object', required: Object.keys(properties), properties })
const FREE = { ...names, description: 'the names under "packages" of `{{cli}} rewrite next --count 12 --json`' }

/** Starts an agent of {{product}}'s own kind, or a usual one where that kind is not installed. */
async function ask(kind, prompt, options) {
  try {
    return await agent(prompt, { ...options, agentType: '{{agentPrefix}}' + kind })
  } catch (e) {
    if (!/agent.?type|not found|unknown agent|no agent/i.test(String(e && e.message))) throw e
    return agent(`${prompt}\n\nStart no other agent: do this work yourself.`, options)
  }
}

phase('Plan')
const plan = await agent(
  [
    `Prepare the rewrite of the project in the current folder${wish.to ? ` in ${wish.to}` : ''}. Write no code of the new version.`,
    '1. Run `{{cli}} rewrite status`. When a rewrite is open here, keep it and go to step 3.',
    wish.to
      ? `2. Run \`{{cli}} rewrite start --to ${wish.to}${wish.only ? ` --only ${wish.only}` : ''} --approve\`.`
      : '2. When none is open, stop: answer with ready = false and problem = "Name the new language, for example rust or go."',
    '3. The output names each program, server and set of pages that is compared at the end. List those whose record is missing.',
    '4. Decide what all writers have to share and the plan leaves open, such as the library for HTTP or the type of errors. Write each decision down with `{{cli}} rewrite note "<decision>"`. Make at most five.',
    '5. Run `{{cli}} rewrite next --count 50 --json`. Answer with the names under "packages" as parts and those under "working" as begun: an earlier run left them.',
    'When `{{cli}}` is not found, run `npm install -g {{npmPackage}}` once.',
  ].join('\n'),
  {
    label: 'plan',
    phase: 'Plan',
    schema: answer({ ready: yes, problem: text, total: { type: 'integer', description: 'parts of the whole plan' }, unrecorded: { ...names, description: 'one line for each program without a record: its name, its kind and the missing file' }, parts: names, begun: names }),
  },
)
if (!plan || !plan.ready) return { done: false, problem: plan ? plan.problem : 'The plan was not made.' }
log(`${plan.total} parts, ${plan.unrecorded.length} programs to record`)

const records = await parallel(
  plan.unrecorded.map((program) => () =>
    ask('scout', `Record the original before it is rewritten: ${program}. Write the missing file, cover everything a user can do, and run the record command.`, { label: `record ${program.split(/[ (:]/)[0]}`, phase: 'Plan' }),
  ),
)

phase('Rewrite')
log(`${AT_ONCE} writer${AT_ONCE === 1 ? '' : 's'} at once, at most ${MOST} in this run`)
const PART = answer({ passed: yes, blocked: yes, note: { ...text, description: 'what was hard, what was not compared, or what the writers of other parts have to know' }, free: { ...FREE, description: `${FREE.description}, run at the very end` } })
const results = new Map()
const offered = new Map()
const begun = new Set(plan.begun)
const queue = []
let started = 0

/** A part whose agent was lost is offered a second time, not a third. */
function offer(parts) {
  for (const part of parts ?? []) {
    const times = offered.get(part) ?? 0
    if (queue.includes(part) || times > 1 || (times === 1 && results.get(part) !== null)) continue
    offered.set(part, times + 1)
    queue.push(part)
  }
}

async function write(part) {
  results.set(part, undefined)
  const r = await ask(
    'porter',
    `Run \`{{cli}} rewrite brief ${part}${begun.has(part) ? ' --again' : ''} --approve\`. Do what it prints. Stop when its check has passed or the part is blocked. When somebody else has the part, answer with passed = false and blocked = false.`,
    { label: part, phase: 'Rewrite', schema: PART },
  ).catch(() => null)
  results.set(part, r)
  const good = [...results.values()].filter((x) => x && x.passed).length
  log(`${part}: ${r === null ? 'no answer' : r.passed ? 'passed' : r.blocked ? 'blocked' : 'open'}, ${good} passed in this run`)
  offer(r === null ? [part] : r.free)
}

/** Keeps AT_ONCE agents at work until nothing is left to hand out. */
function writeAll() {
  let running = 0
  return new Promise((resolve) => {
    const more = () => {
      while (running < AT_ONCE && queue.length > 0 && started < MOST) {
        running++
        started++
        write(queue.shift()).finally(() => {
          running--
          more()
        })
      }
      if (running === 0) resolve()
    }
    more()
  })
}

offer(plan.begun)
offer(plan.parts)
await writeAll()
// What became free while the last ones worked.
const rest = await agent('Run `{{cli}} rewrite next --count 50 --json` and answer with the names under "packages".', { label: 'what is left', phase: 'Rewrite', effort: 'low', schema: answer({ parts: names }) })
if (rest) {
  offer(rest.parts)
  await writeAll()
}

const those = (test) => [...results].filter(([, r]) => r && test(r))
const summary = () => ({
  parts: plan.total,
  passed: those((r) => r.passed).length,
  blocked: those((r) => r.blocked).map(([part, r]) => `${part}: ${r.note}`),
  notes: those((r) => r.passed && r.note).map(([part, r]) => `${part}: ${r.note}`),
  recorded: records.filter(Boolean),
})
if (started >= MOST) return { done: false, problem: 'This run reached its limit of agents. Start the workflow again: it goes on with the open parts.', ...summary() }

phase('Finish')
const WHOLE = answer({ passed: yes, parts: { ...names, description: 'parts that another agent has to repair' }, left: { ...names, description: 'what still differs and belongs to no part, one line each' }, report: { ...text, description: 'path of the report' } })
async function finish(why) {
  let last = null
  for (let round = 1; round <= ROUNDS; round++) {
    last = await agent(
      [
        `${why} Run \`{{cli}} rewrite check --all --approve\`. It can take many minutes: let it run to its end.`,
        'When it prints PASSED, run it once more with --fresh, which compares also what has not changed. When that prints PASSED too, answer with passed = true and no parts. Otherwise:',
        '- Parts that differ go to other agents. Run `{{cli}} rewrite next --count 50 --json` and answer with the names under "packages".',
        '- A command, a request or a page that differs is yours, and so is a blocked part. Find the cause, repair it in the new version, and repeat the check of that program until it passes. Several differences often share one cause.',
        'Never change the original, a record or a report. Never add a branch for one listed input.',
        ...(last && last.left.length > 0 ? [`The agent before you left: ${last.left.join('; ')}`] : []),
      ].join('\n'),
      { label: `whole program ${round}`, phase: 'Finish', schema: WHOLE },
    )
    if (last && last.passed) return last
    if (last && last.parts.length > 0) {
      offered.clear()
      offer(last.parts)
      await writeAll()
    }
  }
  return last
}
let whole = await finish('All parts are written.')

phase('Review')
const review = await ask('reviewer', 'Review the rewrite that `{{cli}} rewrite status` describes. The original is the project in this folder, and the new version is in the folder it names. Use a seed of your own.', {
  label: 'review',
  phase: 'Review',
  schema: answer({ approved: yes, result: { ...text, description: 'the result line of the gate' }, flags: { ...names, description: 'file, line and problem' }, unchecked: names }),
})
if (review && !review.approved && review.flags.length > 0) whole = await finish(`A reviewer found: ${review.flags.join('; ')}. Repair each point first.`)
const speed = await agent('Run `{{cli}} measure` in the current folder. It compares time, memory and size of the original and the new version. Return its table as it is, or the reason why it could not measure.', { label: 'measure', phase: 'Review', effort: 'low' })

return { done: Boolean(whole && whole.passed), ...summary(), whole, review, speed }

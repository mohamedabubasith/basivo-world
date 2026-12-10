// Sample data for basivo-world's ?demo mode: a scripted crew on a 22-second loop,
// in exactly the shape the mod writes. The page labels it as demo data, always.
'use strict'

const Demo = (() => {
  const LOOP = 22_000
  // id, parent, type, what it was asked, background?, from, to, how it ended
  const CAST = [
    ['b1', 'main', 'indexer', 'index the repository', true, 600, 15_000, 'done', 'Search'],
    ['r1', 'main', 'reviewer', 'review the change for issue #42', false, 1_200, 13_000, 'done', 'Review'],
    ['t1', 'r1', 'tester', 'write the missing tests', false, 2_400, 9_500, 'done', 'Tests'],
    ['s1', 'r1', 'security', 'check the new endpoint', false, 2_800, 11_000, 'done', 'Review'],
    ['x1', 't1', 'Explore', 'find the existing fixtures', false, 4_000, 7_000, 'done', 'Tests'],
    ['l1', 't1', 'linter', 'run the type checker', false, 5_000, 8_000, 'failed', 'Tests'],
    ['f1', 'main', 'tester', 'build the settings page', false, 1_500, 16_000, 'done', 'Frontend'],
    ['f2', 'main', 'linter', 'fix the dark theme colours', false, 1_800, 14_000, 'done', 'Frontend'],
    ['f3', 'main', 'Explore', 'find the old CSS', false, 2_000, 12_000, 'done', 'Frontend'],
    ['d1', 'main', 'indexer', 'update the README', false, 2_200, 15_500, 'done', 'Docs'],
  ]
  const TOOLS = {
    main: ['Read', 'Grep', 'Agent'],
    indexer: ['Glob', 'Read', 'Read', 'Bash'],
    reviewer: ['Read', 'Grep', 'Agent'],
    tester: ['Read', 'Edit', 'Bash', 'Bash'],
    security: ['Grep', 'Read', 'WebFetch'],
    Explore: ['Glob', 'Grep', 'Read'],
    linter: ['Bash', 'Bash'],
  }
  // What each tool works on, per agent type: the line the detail panel shows.
  const WHAT = {
    main: { Read: 'docs/issue-42.md', Grep: 'createOrder', Agent: 'review the change for issue #42' },
    indexer: { Glob: '**/*.{ts,tsx}', Read: 'src/index.ts', Bash: 'git ls-files | wc -l' },
    reviewer: { Read: 'src/api/orders.ts', Grep: 'validateOrder', Agent: 'write the missing tests' },
    tester: { Read: 'src/api/orders.test.ts', Edit: 'src/api/orders.test.ts', Bash: 'npm test -- orders' },
    security: { Grep: 'req.body', Read: 'src/api/routes.ts', WebFetch: 'https://owasp.org/Top10/A03_2021-Injection/' },
    Explore: { Glob: 'test/fixtures/**', Grep: 'orderFixture', Read: 'test/fixtures/orders.json' },
    linter: { Bash: 'npx tsc --noEmit' },
  }
  // What an agent thinks before each tool, and what the tool hands back.
  const THINK = {
    Read: 'Let me read {what} to see how it works.',
    Grep: 'I need every place {what} is used.',
    Glob: 'First, which files match {what}?',
    Bash: 'Run {what} and check the output.',
    Edit: 'The change belongs in {what}. Writing it now.',
    WebFetch: 'Checking the reference at {what}.',
    Agent: 'This needs its own helper: "{what}".',
  }
  const RESULT = {
    Read: 'Read 142 lines',
    Grep: 'Found 3 matches in 2 files',
    Glob: 'Found 18 files',
    Edit: 'Updated with 1 addition and 1 removal',
    WebFetch: 'Received 18.2KB (200 OK)',
    Agent: 'Report received.',
    'npm test -- orders': '✓ orders.test.ts (12 tests)\nTests  12 passed',
    'npx tsc --noEmit': "error TS2345: Argument of type 'string' is not assignable to parameter of type 'OrderId'.",
    'git ls-files | wc -l': '412',
  }
  // Tokens a second of work: fresh input, output, cache read.
  const RATE = {
    main: [40, 90, 9_000],
    indexer: [30, 20, 3_000],
    reviewer: [35, 70, 7_000],
    tester: [60, 160, 16_000],
    security: [30, 60, 6_000],
    Explore: [20, 30, 4_000],
    linter: [10, 15, 1_500],
  }

  const weighted = t => t.input + t.output * 5 + t.cacheWrite * 1.25 + t.cacheRead * 0.1

  function at(wall) {
    const t = wall % LOOP
    const epoch = wall - t
    const agents = []
    const make = (id, parentId, type, label, isBackground, from, to, ending, group) => {
      const isOver = t >= to
      const worked = Math.max(0, Math.min(t, to) - from) / 1000
      const [i, o, cr] = RATE[type]
      const tokens = {
        input: Math.round(i * worked),
        output: Math.round(o * worked),
        cacheRead: Math.round(cr * worked),
        cacheWrite: Math.round(i * worked * 6),
      }
      const tools = TOOLS[type]
      const shift = from * 0.37
      const step = Math.floor((t + shift) / 1_100)
      const first = Math.floor((from + shift) / 1_100)
      const last = Math.floor((Math.min(t, to - 1) + shift) / 1_100)
      const recent = []
      for (let k = Math.max(first, last - 7); k <= last; k += 1) {
        const tool = tools[k % tools.length]
        recent.push({ tool, what: WHAT[type][tool] ?? null, at: epoch + Math.max(from, k * 1_100 - shift) })
      }
      // The security check stops at a web fetch and waits for the person's yes.
      const asking = id === 's1' && t >= 6_000 && t < 8_500 ? 'WebFetch' : null
      const tool = isOver ? null : asking ?? tools[step % tools.length]
      // The live activity, as the mod records it: the prompt, then per step a thought
      // and a tool call with its result. The step under way streams: its thought grows,
      // then its tool runs with no result yet.
      const feed = [{ id: `${id}:p`, kind: 'prompt', text: label, at: epoch + from, live: false }]
      for (let k = Math.max(first, last - 9); k <= last; k += 1) {
        const kt = tools[k % tools.length]
        const what = WHAT[type][kt] ?? ''
        const t0 = epoch + Math.max(from, k * 1_100 - shift)
        const into = !isOver && k === step ? t + shift - k * 1_100 : 1_100
        const thought = THINK[kt].replace('{what}', what)
        feed.push({ id: `${id}:${k}:th`, kind: 'thinking', text: thought.slice(0, Math.ceil(thought.length * Math.min(1, into / 500))), at: t0, live: into < 500 })
        if (into < 500) continue
        const result = into < 1_100 ? undefined : (RESULT[what] ?? RESULT[kt])
        feed.push({ id: `${id}:${k}:t`, kind: 'tool', tool: kt, text: what, result, isError: /^error/.test(result ?? ''), at: t0 + 500, live: result === undefined })
      }
      if (isOver && ending !== 'idle') {
        const said = ending === 'failed' ? 'The type checker failed on orders.ts. Handing in what I found.' : `Done: ${label}. Report attached.`
        feed.push({ id: `${id}:end`, kind: 'text', text: said, at: epoch + to, live: false })
      }
      return {
        id,
        parentId,
        type,
        group,
        label,
        status: isOver ? ending : 'running',
        isBackground,
        tool,
        what: tool ? (WHAT[type][tool] ?? null) : null,
        recent,
        feed,
        toolCalls: Math.floor(worked / 1.1),
        tokens,
        asking,
        // What its latest request held: the prompt plus everything read so far.
        context: Math.round(9_000 + (cr + i * 6) * worked * 0.9),
        model: type === 'main' ? 'opus' : type === 'Explore' || type === 'indexer' ? 'haiku' : 'sonnet',
        startedAt: epoch + from,
        lastAt: wall,
        endedAt: isOver ? epoch + to : null,
        isOrphan: false,
        weight: weighted(tokens),
      }
    }

    const mainEnd = 18_000
    agents.push({
      ...make('main', null, 'main', 'main session', false, 0, mainEnd, 'idle'),
      status: t >= mainEnd ? 'idle' : 'running',
    })
    for (const c of CAST) if (t >= c[5]) agents.push(make(...c))

    // The same rule as the mod's view(): a parent blocked on a foreground helper waits.
    const byId = new Map(agents.map(a => [a.id, a]))
    const isLive = a => a.status === 'running'
    for (const a of agents) {
      const blocked = agents.some(k => k.parentId === a.id && !k.isBackground && isLive(k))
      a.shown = a.status === 'running' && blocked ? 'waiting' : a.status
      let depth = 0
      for (let p = a.parentId; p && byId.has(p); p = byId.get(p).parentId) depth += 1
      a.depth = depth
    }
    // Depth-first, as the mod lays them out.
    const ordered = []
    const walk = id => {
      const a = byId.get(id)
      if (!a) return
      ordered.push(a)
      for (const k of agents) if (k.parentId === id) walk(k.id)
    }
    walk('main')

    const counts = { running: 0, waiting: 0, idle: 0, done: 0, failed: 0, stopped: 0, all: 0, maxDepth: 0 }
    const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    for (const a of ordered) {
      counts[a.shown] += 1
      counts.all += 1
      counts.maxDepth = Math.max(counts.maxDepth, a.depth)
      for (const k of Object.keys(totals)) totals[k] += a.tokens[k]
    }
    return {
      agents: ordered,
      totals: { ...totals, weighted: weighted(totals) },
      counts,
      unattributed: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      startedAt: epoch,
      // Quantised, so the page re-lays the world four times a second, not every frame.
      updatedAt: wall - (wall % 250),
    }
  }

  return { at, LOOP }
})()

if (typeof module !== 'undefined') module.exports = Demo

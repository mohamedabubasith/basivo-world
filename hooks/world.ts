// The world: every agent this session spawned, as a tree, with what each one is doing
// and what it has cost. Pure functions only — no engine calls — so the model is tested
// on its own and the mod is nothing but wiring.

export const MAIN = 'main'

import type { Agent, FeedItem, Status, Step, Tokens, World } from '../types'

export type { Agent, FeedItem, Status, Step, Tokens, World }

// The usage fields every model request reports.
export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

// The part of $.agent.list()'s AgentInfo the world reads.
export type RosterEntry = {
  id: string
  type: string
  description: string
  status: 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'
  parentId?: string
}

export type TurnEnd = 'answer' | 'aborted' | 'refusal' | 'error'

// Past this many agents the oldest finished leaves are dropped, so a long session
// cannot grow the snapshot without bound.
export const MAX_AGENTS = 150
// A running agent silent this long is drawn as quiet. One long model request with deep
// thinking can run past 30s with no event in it, so the bar is high enough not to call
// a hard-working agent stuck.
export const STALL_MS = 90_000

const zero = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

export function emptyWorld(at: number): World {
  return {
    startedAt: at,
    updatedAt: at,
    agents: {
      [MAIN]: {
        id: MAIN,
        parentId: null,
        type: 'main',
        label: 'main session',
        status: 'idle',
        isBackground: false,
        tool: null,
        what: null,
        recent: [],
        feed: [],
        toolCalls: 0,
        tokens: zero(),
        model: null,
        startedAt: at,
        lastAt: at,
        endedAt: null,
      },
    },
    order: [MAIN],
    unattributed: zero(),
  }
}

// Events carry no agentId on the main loop.
export const loopOf = (agentId: string | undefined): string => agentId ?? MAIN

function patch(w: World, id: string, at: number, fn: (a: Agent) => Agent): World {
  const agent = w.agents[id]
  if (!agent) return w
  return { ...w, updatedAt: at, agents: { ...w.agents, [id]: fn(agent) } }
}

// ---- grouping: Haiku names each helper's kind of work, in the background ----

const GROUP_MAX = 24

// Helpers not yet given a group, oldest first.
export function ungrouped(w: World): Agent[] {
  return w.order.map(id => w.agents[id]).filter((a): a is Agent => a !== undefined && a.id !== MAIN && a.group === undefined)
}

export function groupNames(w: World): string[] {
  return [...new Set(Object.values(w.agents).map(a => a.group).filter((g): g is string => Boolean(g)))]
}

export const GROUP_SCHEMA = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, group: { type: 'string' } },
        required: ['id', 'group'],
        additionalProperties: false,
      },
    },
  },
  required: ['groups'],
  additionalProperties: false,
} as const

export function groupPrompt(todo: readonly Agent[], existing: readonly string[]): string {
  const lines = todo.map(a => {
    const asked = a.feed.find(f => f.kind === 'prompt')?.text ?? ''
    return JSON.stringify({ id: a.id, type: a.type, task: a.label, prompt: head(asked, 300) })
  })
  return [
    'Sort these coding-agent helpers into rooms by the kind of work they do.',
    'Give each a group: one or two plain words in Title Case, such as Frontend, Tests, Docs, Review, Search, Database.',
    existing.length ? `Rooms that exist (reuse one when it fits): ${existing.join(', ')}` : 'No rooms exist yet.',
    'Keep the number of rooms small: put like work together.',
    'Answer as JSON: {"groups":[{"id":"...","group":"..."}]}, one entry per helper.',
    '',
    ...lines,
  ].join('\n')
}

// Haiku's answer as id → group. A helper it left out, or a reply that is not whole,
// gets '' so it is not asked about again: the page falls back to its type.
export function parseGroups(text: string, ids: readonly string[]): Record<string, string> {
  const out: Record<string, string> = Object.fromEntries(ids.map(id => [id, '']))
  try {
    const parsed = JSON.parse(text) as { groups?: { id?: unknown; group?: unknown }[] }
    for (const g of parsed.groups ?? []) {
      if (typeof g.id !== 'string' || typeof g.group !== 'string' || !(g.id in out)) continue
      out[g.id] = g.group.replace(/[^\p{L}\p{N} &/+-]/gu, '').trim().slice(0, GROUP_MAX)
    }
  } catch {}
  return out
}

export function setGroups(w: World, groups: Record<string, string>, at: number): World {
  let next = w
  for (const [id, group] of Object.entries(groups)) next = patch(next, id, at, a => ({ ...a, group }))
  return next
}

export function spawn(
  w: World,
  s: {
    id: string
    parentId?: string
    type: string
    label: string
    isBackground: boolean
    model?: string
    at: number
  },
): World {
  const existing = w.agents[s.id]
  const agent: Agent = {
    id: s.id,
    parentId: s.parentId ?? MAIN,
    type: s.type,
    label: s.label,
    status: 'running',
    isBackground: s.isBackground,
    tool: existing?.tool ?? null,
    what: existing?.what ?? null,
    recent: existing?.recent ?? [],
    feed: existing?.feed ?? [],
    toolCalls: existing?.toolCalls ?? 0,
    tokens: existing?.tokens ?? zero(),
    model: s.model ?? existing?.model ?? null,
    startedAt: existing?.startedAt ?? s.at,
    lastAt: s.at,
    endedAt: null,
  }
  return prune({
    ...w,
    updatedAt: s.at,
    agents: { ...w.agents, [s.id]: agent },
    order: existing ? w.order : [...w.order, s.id],
  })
}

export function turnStart(w: World, agentId: string | undefined, at: number): World {
  return patch(w, loopOf(agentId), at, a => ({ ...a, status: 'running', lastAt: at, endedAt: null }))
}

// How many tool calls each agent remembers for the detail panel.
export const RECENT = 8
// Values after words like token, key or password are blanked in everything written to
// disk: the state file is a plain file beside the page.
export function redact(text: string): string {
  return text.replace(/\b(bearer|token|api[_-]?key|secret|password|passwd)(["']?\s*[:=]?\s*)("[^"]*"|'[^']*'|[^\s"']+)/gi, '$1$2•••')
}

// The live feed: how many lines an agent keeps (a finished one keeps fewer), and how
// much of each. ponytail: a fixed cap per agent; a session of a hundred busy agents
// writes a few MB a flush, page the feed per agent if that ever matters.
export const FEED = 30
export const FEED_DONE = 12
export const TEXT_CLIP = 1500
export const RESULT_CLIP = 500

// The end of a long text, where the newest words are: a live thought reads from its tail.
export function tail(text: string, n: number): string {
  const t = redact(text.trim())
  return t.length > n ? `…${t.slice(t.length - n + 1)}` : t
}
export function head(text: string, n: number): string {
  const t = redact(text.trim())
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

// Adds a line to an agent's feed, or updates the line with the same id in place.
export function feedPut(w: World, agentId: string | undefined, item: FeedItem, at: number): World {
  return patch(w, loopOf(agentId), at, a => {
    const feed = a.feed ?? []
    const i = feed.findIndex(f => f.id === item.id)
    const next = i < 0 ? [...feed, { ...item, at }] : feed.map((f, k) => (k === i ? { ...f, ...item, at: f.at } : f))
    return { ...a, feed: next.slice(-FEED), lastAt: at }
  })
}

// The arguments that say what a call is about, in the order they are looked for.
const ARG_KEYS = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'path', 'prompt'] as const
const CLIP = 140

// What a tool call is working on, as one short line: Bash's command, Read's file, a
// search's pattern. Values after words like token, key or password are blanked, since
// the line is written to a file on disk.
export function whatOf(args: Record<string, unknown>): string | null {
  for (const k of ARG_KEYS) {
    const v = args[k]
    if (typeof v !== 'string' || !v.trim()) continue
    const line = redact(v.replace(/\s+/g, ' ').trim())
    return line.length > CLIP ? `${line.slice(0, CLIP - 1)}…` : line
  }
  return null
}

export function toolStart(
  w: World,
  agentId: string | undefined,
  tool: string,
  at: number,
  what: string | null = null,
): World {
  return patch(w, loopOf(agentId), at, a => ({
    ...a,
    status: a.status === 'done' || a.status === 'failed' ? a.status : 'running',
    tool,
    what,
    recent: [...(a.recent ?? []), { tool, what, at }].slice(-RECENT),
    toolCalls: a.toolCalls + 1,
    lastAt: at,
  }))
}

export function toolEnd(w: World, agentId: string | undefined, at: number): World {
  return patch(w, loopOf(agentId), at, a => ({ ...a, tool: null, what: null, asking: null, lastAt: at }))
}

// A permission prompt opened for this agent's tool call (tool), or closed (null).
export function asking(w: World, agentId: string | undefined, tool: string | null, at: number): World {
  const id = loopOf(agentId)
  if ((w.agents[id]?.asking ?? null) === tool) return w
  return patch(w, id, at, a => ({ ...a, asking: tool, lastAt: at }))
}

export function addUsage(
  w: World,
  agentId: string | undefined,
  u: Usage,
  model: string | undefined,
  at: number,
): World {
  const add = (t: Tokens): Tokens => ({
    input: t.input + u.input_tokens,
    output: t.output + u.output_tokens,
    cacheRead: t.cacheRead + u.cache_read_input_tokens,
    cacheWrite: t.cacheWrite + u.cache_creation_input_tokens,
  })
  const id = loopOf(agentId)
  if (!w.agents[id]) return { ...w, updatedAt: at, unattributed: add(w.unattributed) }
  // One request's whole input is what its context held.
  const context = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
  return patch(w, id, at, a => ({ ...a, tokens: add(a.tokens), context, model: model ?? a.model, lastAt: at }))
}

export function complete(w: World, agentId: string | undefined, reason: TurnEnd, at: number): World {
  const id = loopOf(agentId)
  // The main loop does not finish: it waits for the next prompt.
  if (id === MAIN) {
    return patch(w, id, at, a => ({ ...a, status: 'idle', tool: null, what: null, feed: (a.feed ?? []).map(f => (f.live ? { ...f, live: false } : f)), lastAt: at }))
  }
  const status: Status = reason === 'answer' ? 'done' : reason === 'aborted' ? 'stopped' : 'failed'
  return patch(w, id, at, a => ({
    ...a,
    status,
    tool: null,
    what: null,
    asking: null,
    feed: (a.feed ?? []).map(f => (f.live ? { ...f, live: false } : f)).slice(-FEED_DONE),
    lastAt: at,
    endedAt: at,
  }))
}

const fromRoster: Record<RosterEntry['status'], Status> = {
  pending: 'running',
  running: 'running',
  waiting: 'waiting',
  idle: 'idle',
  completed: 'done',
  failed: 'failed',
  killed: 'stopped',
}

// The roster is the engine's own account of every agent, so it settles anything the
// events missed: an agent spawned before a reload, or a status change no event carried.
export function reconcile(w: World, roster: readonly RosterEntry[], at: number): World {
  let next = w
  for (const r of roster) {
    const status = fromRoster[r.status]
    const known = next.agents[r.id]
    if (!known) {
      next = spawn(next, {
        id: r.id,
        parentId: r.parentId,
        type: r.type,
        label: r.description,
        isBackground: false,
        at,
      })
    }
    next = patch(next, r.id, at, a => {
      const isOver = status === 'done' || status === 'failed' || status === 'stopped'
      return {
        ...a,
        status,
        asking: isOver ? null : (a.asking ?? null),
        parentId: r.parentId ?? a.parentId ?? MAIN,
        tool: isOver ? null : a.tool,
        what: isOver ? null : a.what,
        endedAt: isOver ? (a.endedAt ?? at) : null,
      }
    })
  }
  return next
}

const isFinished = (a: Agent) => a.status === 'done' || a.status === 'failed' || a.status === 'stopped'

function prune(w: World): World {
  if (w.order.length <= MAX_AGENTS) return w
  const parents = new Set(Object.values(w.agents).map(a => a.parentId))
  const drop = new Set<string>()
  for (const id of w.order) {
    if (w.order.length - drop.size <= MAX_AGENTS) break
    const a = w.agents[id]
    if (a && id !== MAIN && isFinished(a) && !parents.has(id)) drop.add(id)
  }
  if (drop.size === 0) return w
  const agents = { ...w.agents }
  for (const id of drop) delete agents[id]
  return { ...w, agents, order: w.order.filter(id => !drop.has(id)) }
}

// Relative cost of a token kind against one fresh input token: Anthropic's published
// ratios (output 5x, cache write 1.25x, cache read 0.1x). A ratio, not a price, so it
// sizes characters by who is expensive without quoting dollars that go stale.
export const COST_WEIGHT = { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 } as const

export const weighted = (t: Tokens): number =>
  t.input * COST_WEIGHT.input +
  t.output * COST_WEIGHT.output +
  t.cacheWrite * COST_WEIGHT.cacheWrite +
  t.cacheRead * COST_WEIGHT.cacheRead

export type ViewAgent = Agent & {
  depth: number
  // What to draw: a parent blocked on a foreground child is waiting, not busy.
  shown: Status
  isStalled: boolean
  // The parent this agent claims is not in the world: drawn unattached, no edge.
  isOrphan: boolean
  isLast: boolean
  // Ancestors' isLast, for drawing tree rails in text.
  rails: boolean[]
  weight: number
}

export type View = {
  agents: ViewAgent[]
  totals: Tokens & { weighted: number }
  counts: Record<Status, number> & { all: number; maxDepth: number }
  unattributed: Tokens
  startedAt: number
  updatedAt: number
}

export function view(w: World, now: number): View {
  const children = new Map<string, string[]>()
  const roots: string[] = []
  for (const id of w.order) {
    const a = w.agents[id]
    if (!a) continue
    if (a.parentId === null || !w.agents[a.parentId]) roots.push(id)
    else children.set(a.parentId, [...(children.get(a.parentId) ?? []), id])
  }

  const isActive = (a: Agent) => a.status === 'running' || a.status === 'waiting'
  const out: ViewAgent[] = []
  const counts = { running: 0, waiting: 0, idle: 0, done: 0, failed: 0, stopped: 0, all: 0, maxDepth: 0 }
  const totals = zero()

  const walk = (id: string, depth: number, isLast: boolean, rails: boolean[]) => {
    const a = w.agents[id]
    if (!a) return
    const kids = children.get(id) ?? []
    const blocksOn = kids.some(k => {
      const c = w.agents[k]
      return c !== undefined && !c.isBackground && isActive(c)
    })
    const shown: Status = a.status === 'running' && blocksOn ? 'waiting' : a.status
    out.push({
      ...a,
      depth,
      shown,
      isStalled: a.status === 'running' && !blocksOn && now - a.lastAt > STALL_MS,
      isOrphan: a.parentId !== null && !w.agents[a.parentId],
      isLast,
      rails,
      weight: weighted(a.tokens),
    })
    counts[shown] += 1
    counts.all += 1
    counts.maxDepth = Math.max(counts.maxDepth, depth)
    totals.input += a.tokens.input
    totals.output += a.tokens.output
    totals.cacheRead += a.tokens.cacheRead
    totals.cacheWrite += a.tokens.cacheWrite
    kids.forEach((k, i) => walk(k, depth + 1, i === kids.length - 1, [...rails, isLast]))
  }
  roots.forEach((r, i) => walk(r, 0, i === roots.length - 1, []))

  return {
    agents: out,
    totals: { ...totals, weighted: weighted(totals) },
    counts,
    unattributed: w.unattributed,
    startedAt: w.startedAt,
    updatedAt: w.updatedAt,
  }
}

export function fmtTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

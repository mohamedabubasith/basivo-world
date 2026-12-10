import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Status, World } from '../types'
import * as W from './world'

const PANE = 'basivo-world'
const WEB_FILES = ['index.html', 'world.js', 'demo.js', 'three.min.js'] as const

// Change the tag when World's fields change: it declines what an earlier version
// stored, which outlives a reload.
const world = atom({ plugin: 'basivo-world', key: 'world' } as const, W.emptyWorld(0), { shape: 'world-3' })
const browserDir = atom({ plugin: 'basivo-world', key: 'browserDir' } as const, null)
const isPaneOpened = atom({ plugin: 'basivo-world', key: 'isPaneOpened' } as const, false)

const GLYPH: Record<Status, string> = {
  running: '●',
  waiting: '◐',
  idle: '○',
  done: '✓',
  failed: '✗',
  stopped: '■',
}
const ACCENT = '#8b6dff'
const COLOR: Partial<Record<Status, string>> = { running: ACCENT, waiting: 'yellow', done: 'green', failed: 'red' }

function doing(a: W.ViewAgent): string {
  if (a.isStalled) return `quiet ${W.STALL_MS / 1000}s+`
  if (a.shown === 'running') return a.tool ?? 'thinking'
  if (a.shown === 'waiting') return 'waiting on a helper'
  return a.shown
}

function row(a: W.ViewAgent): string {
  const rails = a.rails
    .slice(1)
    .map(isLast => (isLast ? '   ' : '│  '))
    .join('')
  const branch = a.depth === 0 ? '' : a.isLast ? '└─ ' : '├─ '
  const orphan = a.isOrphan ? ' (parent unseen)' : ''
  return `${rails}${branch}${GLYPH[a.shown]} ${a.label || a.type}${orphan}  ${doing(a)}`
}

function summary(v: W.View): string {
  const helpers = v.counts.all - 1
  const parts = [
    `${helpers} helper${helpers === 1 ? '' : 's'}`,
    `${GLYPH.running} ${v.counts.running} running`,
    `${GLYPH.waiting} ${v.counts.waiting} waiting`,
  ]
  if (v.counts.done > 0) parts.push(`${GLYPH.done} ${v.counts.done} done`)
  if (v.counts.failed > 0) parts.push(`${GLYPH.failed} ${v.counts.failed} failed`)
  if (v.counts.maxDepth > 1) parts.push(`depth ${v.counts.maxDepth}`)
  return parts.join('  ·  ')
}

function fileUrl(dir: string): string {
  return encodeURI(`file://${dir.startsWith('/') ? '' : '/'}${dir}/index.html`)
}

// Module state: a hot reload starts these over, which is safe — the world itself is in
// $.state, and the roster refills anything forgotten.

// Loop ids no roster names — the engine's own forks, such as compaction. Remembered
// so their events are counted as unattributed without asking the roster each time.
const forks = new Set<string>()
let flush: { cancel: () => void } | null = null
// Thinking and text as they stream, by feed line id: folded into the world at most
// every 300ms, not once a chunk, so a fast stream costs a few writes a second.
const streaming = new Map<string, { agentId: string | undefined; item: W.FeedItem }>()
const dirty = new Set<string>()
let streamFlush: { cancel: () => void } | null = null

function flushStreams($: EngineInterface): Promise<void> {
  streamFlush?.cancel()
  streamFlush = null
  const lines = [...dirty].flatMap(id => streaming.get(id) ?? [])
  dirty.clear()
  if (!lines.length) return Promise.resolve()
  return change($, (w, at) =>
    lines.reduce((acc, l) => W.feedPut(acc, l.agentId, { ...l.item, text: W.tail(l.item.text, W.TEXT_CLIP) }, at), w),
  )
}
let poll: { cancel: () => void } | null = null
// The grouping timer, and whether a Haiku call is out.
let grouper: { cancel: () => void } | null = null
let isGrouping = false

// Asks Haiku which room each new helper belongs in. Runs off a timer, never inside a
// hook, so no tool call or turn ever waits on it.
async function groupNew($: EngineInterface): Promise<void> {
  const w = await read($, world)
  const todo = W.ungrouped(w).slice(0, 8)
  if (todo.length === 0) return
  const r = await $.model.complete({
    model: 'haiku',
    prompt: W.groupPrompt(todo, W.groupNames(w)),
    schema: W.GROUP_SCHEMA,
    maxTokens: 400,
    timeoutMs: 20_000,
  })
  const groups = W.parseGroups(r.isAnswered ? r.text : '', todo.map(a => a.id))
  await change($, (w, at) => W.setGroups(w, groups, at))
}

async function publishState($: EngineInterface): Promise<void> {
  const dir = await read($, browserDir)
  if (!dir) return
  const v = W.view(await read($, world), await $.clock.now())
  await $.fs.write(`${dir}/state.js`, `window.__BASIVO_WORLD__ = ${JSON.stringify(v)};\n`)
}

// At most one write a quarter-second, however many events arrive in it.
function schedule($: EngineInterface): void {
  if (flush) return
  flush = $.clock.after(250, () => {
    flush = null
    void publishState($).catch(() => {})
  })
}

// Bookkeeping never fails the event it rides on: a lost update costs one frame of the
// view, while a throw here would cost the person a tool result or a finished turn.
async function change($: EngineInterface, fn: (w: World, at: number) => World): Promise<void> {
  try {
    const at = await $.clock.now()
    await update($, world, w => fn(w, at))
    schedule($)
  } catch {}
}

// The engine's roster settles what events missed: an agent spawned before a reload,
// or a status that changed with no event to carry it.
async function sync($: EngineInterface): Promise<void> {
  const roster = (await $.agent.list()).map(a => ({
    id: a.id,
    type: a.type,
    description: a.description,
    status: a.status,
    parentId: a.parentId,
  }))
  const at = await $.clock.now()
  const before = await read($, world)
  if (JSON.stringify(W.reconcile(before, roster, at).agents) === JSON.stringify(before.agents)) return
  await update($, world, w => W.reconcile(w, roster, at))
  schedule($)
}

// An agent's first events can race the hook that records its spawn, so an unknown
// loop is looked up in the roster before an event lands on it.
async function ensure($: EngineInterface, agentId: string | undefined): Promise<void> {
  if (agentId === undefined || forks.has(agentId)) return
  try {
    if ((await read($, world)).agents[agentId]) return
    await sync($)
    if (!(await read($, world)).agents[agentId]) forks.add(agentId)
  } catch {}
}

async function publishWeb($: EngineInterface): Promise<string | null> {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  if (!home) return null
  const dir = `${home.replace(/\\/g, '/')}/.claude/basivo-world/${await $.session.id()}`
  for (const file of WEB_FILES) {
    await $.fs.write(`${dir}/${file}`, await $.fs.read(`${$.plugin.root}/web/${file}`))
  }
  await update($, browserDir, () => dir)
  await publishState($)
  return dir
}

async function openInBrowser($: EngineInterface, url: string): Promise<boolean> {
  const openers = [['open', url], ['xdg-open', url], ['cmd', '/c', 'start', '', url]]
  for (const argv of openers) {
    try {
      if ((await $.process.run(argv)).exitCode === 0) return true
    } catch {
      // Not this platform's opener; try the next.
    }
  }
  return false
}

// /world and the pane's button both land here; the answer says where the view is.
async function openWorld($: EngineInterface): Promise<string> {
  const dir = await publishWeb($)
  if (!dir) return 'The browser view needs a home folder to write to, and none was found.'
  const url = fileUrl(dir)
  return (await openInBrowser($, url)) ? `World opened in your browser: ${url}` : `Open the world in your browser: ${url}`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'world',
      description: 'Show the live agent world: a pane here, and the 3D office in your browser',
    })
    const at = await $.clock.now()
    await update($, world, w => (w.startedAt === 0 ? W.emptyWorld(at) : w))
    await sync($).catch(() => {})
    // Statuses can change with no event, such as a helper the person stopped; poll the
    // roster, but only while some helper is still live.
    grouper?.cancel()
    grouper = $.clock.every(1500, () => {
      if (isGrouping) return
      isGrouping = true
      void groupNew($)
        .catch(() => {})
        .finally(() => {
          isGrouping = false
        })
    })
    poll?.cancel()
    poll = $.clock.every(2000, () => {
      void (async () => {
        const w = await read($, world)
        const isLive = Object.values(w.agents).some(
          a => a.id !== W.MAIN && (a.status === 'running' || a.status === 'waiting' || a.status === 'idle'),
        )
        if (isLive) await sync($)
      })().catch(() => {})
    })
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    const id = spawned.agentId
    if (id === undefined) return spawned
    forks.delete(id)
    await change($, (w, at) =>
      W.spawn(w, {
        id,
        parentId: e.parentAgentId,
        type: e.subagentType || (e.fork ? 'fork' : 'agent'),
        label: e.description,
        isBackground: e.background,
        model: spawned.model,
        at,
      }),
    )
    // The world has something to show the first time a helper appears, so the pane
    // opens then, once, and never for a session that delegates nothing.
    if (!(await read($, isPaneOpened))) {
      await update($, isPaneOpened, () => true)
      void $.ui.open({ id: PANE, title: 'World' })
    }
    return spawned
  })

  on('turn.start', async ($, e, next) => {
    await ensure($, e.agentId)
    await change($, (w, at) => {
      const started = W.turnStart(w, e.agentId, at)
      if (!e.text.trim()) return started
      const item: W.FeedItem = { id: `p:${e.turnId}`, kind: 'prompt', text: W.head(e.text, W.TEXT_CLIP), at, live: false }
      return W.feedPut(started, e.agentId, item, at)
    })
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    await ensure($, e.agentId)
    const what = W.whatOf(e as unknown as Record<string, unknown>)
    const id = `t:${e.tool_use_id}`
    await change($, (w, at) =>
      W.feedPut(W.toolStart(w, e.agentId, e.tool, at, what), e.agentId, { id, kind: 'tool', tool: e.tool, text: what ?? '', at, live: true }, at),
    )
    let answer: Awaited<ReturnType<typeof next>> | undefined
    try {
      answer = await next(e)
      return answer
    } finally {
      const said = answer?.deny ?? (typeof answer?.text === 'string' ? answer.text : '')
      const result = W.head(said, W.RESULT_CLIP)
      const isError = Boolean(answer?.deny || answer?.isError) || answer === undefined
      await change($, (w, at) =>
        W.feedPut(W.toolEnd(w, e.agentId, at), e.agentId, { id, kind: 'tool', tool: e.tool, text: what ?? '', result, isError, at, live: false }, at),
      )
    }
  })

  // A permission prompt the person must answer: the agent waits on them, not on a
  // helper, and the browser says so. Only watches; the verdict always passes through.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision === 'ask' && e.tool_use_id && e.approver === 'person') {
      await ensure($, e.agentId)
      await change($, (w, at) => W.asking(w, e.agentId, e.tool, at))
    }
    return verdict
  }).catch(($, e, next) => next(e))
  // ponytail: the ask clears when the call ends (toolEnd), so an approved long command
  // still reads "needs you" until it finishes; clear it at tool.run once that event
  // can be hooked from a mod (the validator refuses it on this build).

  on('turn.step', async function* ($, e, next) {
    // Every chunk passes on untouched; thinking and text are copied into the feed.
    const stream = next(e)
    const mine: string[] = []
    try {
      for await (const chunk of stream) {
        if (chunk.kind === 'thinking' || chunk.kind === 'text') {
          const id = `s:${e.turnId}:${e.index}:${chunk.index}`
          const line = streaming.get(id) ?? { agentId: e.agentId, item: { id, kind: chunk.kind, text: '', at: 0, live: true } }
          if (!streaming.has(id)) mine.push(id)
          // Only the tail is ever shown, so only twice that is kept while it streams.
          line.item = { ...line.item, text: (line.item.text + chunk.text).slice(-W.TEXT_CLIP * 2) }
          streaming.set(id, line)
          dirty.add(id)
          streamFlush ??= $.clock.after(300, () => void flushStreams($).catch(() => {}))
        }
        yield chunk
      }
    } finally {
      // The step is in, or was cut off: its lines are final and no longer live.
      for (const id of mine) {
        const line = streaming.get(id)
        if (line) streaming.set(id, { ...line, item: { ...line.item, live: false } })
        dirty.add(id)
      }
      await flushStreams($).catch(() => {})
      for (const id of mine) streaming.delete(id)
    }
    const result = await stream.result
    const usage = result.usage
    if (usage) {
      await ensure($, e.agentId)
      await change($, (w, at) => W.addUsage(w, e.agentId, usage, usage.model, at))
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const ended = await next(e)
    await ensure($, e.agentId)
    await change($, (w, at) => W.complete(w, e.agentId, e.reason, at))
    return ended
  })

  on('command.run', { command: 'world' }, async $ => {
    await update($, isPaneOpened, () => true)
    await $.ui.open({ id: PANE, title: 'World' })
    return { text: await openWorld($) }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = W.view(await read($, world), await $.clock.now())
    const room = Math.max(3, (e.viewport?.rows ?? 24) - 8)
    const helpers = v.counts.all - 1
    const dir = await read($, browserDir)

    return (
      <Box flexDirection="column" gap={1}>
        <Box justifyContent="space-between">
          <Text bold color={ACCENT}>
            ◆ basivo world
          </Text>
          <Text dimColor>≈{W.fmtTokens(v.totals.weighted)} tokens</Text>
        </Box>
        <Text wrap="truncate-end">{summary(v)}</Text>
        <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
          {v.agents.slice(0, room).map(a => (
            <Box key={a.id} justifyContent="space-between" gap={2}>
              <Text
                color={COLOR[a.shown]}
                dimColor={a.shown === 'done' || a.shown === 'stopped'}
                bold={a.depth === 0}
                wrap="truncate-end"
              >
                {row(a)}
              </Text>
              <Text dimColor>{W.fmtTokens(a.weight)}</Text>
            </Box>
          ))}
          {v.agents.length > room && <Text dimColor>… {v.agents.length - room} more</Text>}
          {helpers === 0 && <Text dimColor>No helpers yet. They appear here when Claude delegates.</Text>}
        </Box>
        <Box gap={2} alignItems="center">
          <Button
            key="open-world"
            variant="primary"
            hotkey="w"
            label={dir ? 'Reopen world view' : 'Open world view'}
            onPress={async () => $.ui.toast(await openWorld($))}
          />
          <Text dimColor>3D office in your browser · or /world</Text>
        </Box>
      </Box>
    )
  })
}

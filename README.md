# basivo-world

See your Claude Code agents, live. Who spawned whom — at any depth — what each one is
doing right now, and what it is costing you.

![The world, mid-session: main waiting on a reviewer, which waits on a tester, three levels deep](docs/world.png)

When Claude delegates, it spawns helpers, and helpers can spawn their own. In the terminal
all you see is a spinner. basivo-world shows the crew: a live tree in a pane beside your
chat, and a 3D office in your browser. Main is the boss, in a cabin of
its own; helpers doing the same kind of work share a room. A helper takes the job at its
manager's desk, walks through the corridors to its room, works there, and walks the report back.

## Install

```
/plugin marketplace add mohamedabubasith/basivo-plugins
/plugin install basivo-world@basivo
```

Needs Claude Code **2.1.287 or later** (it is a mod). Nothing else: no server, no port,
no Docker, no Python.

## Use

You don't have to do anything. The **pane opens by itself the first time Claude
delegates**, and never in a session that delegates nothing:

```
3 helpers · 2 running · 2 waiting · depth 2 · ≈45k weighted tokens
◐ main  waiting on a helper  21k
├─ ● indexer  Glob  3.2k
└─ ◐ reviewer  waiting on a helper  12k
   └─ ● tester  Bash  9.0k
/world opens the 3D office in your browser.
```

**`/world`** opens the 3D office in your browser. It is a local file that re-reads
the session's state every half-second; it keeps working as long as the session does.

**Try it without a session:** open `web/index.html?demo` in a browser. It plays a scripted
crew, and says so in the corner — demo data is never shown as live.

## Reading the world

| What you see | What it means |
| :- | :- |
| **The glass cabin** | The boss: main, your session, at the big desk with the bookshelf, in a dark suit, white shirt and violet tie. |
| **A room** | A kind of work: Frontend, Tests, Docs, Review… one desk each, a big team as a block of desks, never one long line. Haiku names each new helper's group from its task, in the background a moment after it starts (one small Haiku call per batch of new helpers, billed to your Claude usage like any request). Until it answers, or if it can't, the helper sits with its type. Rooms appear, grow and close as groups come and go. The sign is on the room's back wall, in the team's colour. |
| **The office** | Glass partitions, a carpet per team, a lamp's pool of light over each desk, an oak-floored hallway, a kitchen and a lounge at the front. The windows follow the real time of day in the light theme. |
| A person at a desk | One agent. Same shirt colour for the same agent type, so you learn to spot the reviewer. |
| **Screen on, typing**, tool in the bubble | Working, and on what: search, edit, shell, web, a helper, an MCP tool. Zoom in and the screen shows the tool too, in its colour. |
| **Hand up, orange ring**, "needs you" | A permission prompt is waiting on your yes or no. The stats bar and the tab title count them, and a soft chime rings (the bell button mutes it). |
| **Hourglass**, screen off | Waiting on helpers it spawned. Not busy — blocked. |
| **Clock** in the bubble | Quiet for 90s or more. Usually one long request thinking; not necessarily stuck. |
| **Walking in with a paper** ("brief") | Just spawned: it took the job at its manager's desk and is walking the corridors to its own. |
| **Walking back with a paper** ("report") | Done (or ✗ failed): it hands the report in at its manager's desk, and the paper joins the stack there. |
| **Coffee, a chat, the sofa, ping-pong** | Idle or finished, on a break, in the hallway, a colleague's desk or the lounge along the front. Nobody who is working or waiting leaves their desk. |
| **Bar under the name** | How full its context window is: green, amber past 60%, red past 85%. |
| **The whiteboard** | The session's numbers, live: needs you, running, waiting, done, failed. The wall clock beside it keeps real time. |
| **Paper on a desk** | Cost: one sheet per ×10 cost-weighted tokens. The second stack on a manager's desk is reports in. |
| `bg` on the name tag | A background helper, which doesn't block its manager. |
| `?` on the name tag | Its spawner was never seen (say, it started before a reload). It reports to no one, never a guessed manager. |

Drag to turn the building. Zoom with the wheel (toward the pointer), the + and −
buttons or keys, or a two-finger pinch; Shift-drag, right-drag or two fingers move the
view; the corners button, `0` or a double-click shows the whole office again. The
sun/moon button switches day and night, and the page remembers your choice; until you
choose, it follows your system.

**Find** (`/`) any agent by name, type or job: pick one and the camera flies to it and
follows it. **Replay**: the slider at the bottom steps back through everything the page
has seen since it opened; play runs it forward, "Back to live" returns. The history
lives in the tab, so a reload starts it again.

**Click anyone** and a panel opens on the right and follows them live, the way Claude
Code shows its own work: the prompt they were given (`>`), their thinking as it streams
(`✻`), what they write and each tool call (`⏺ Bash(npm test)`), and each tool's result
under it (`⎿`). Above the feed: what they are doing right now; below it, who they report
to, the helpers they spawned (click one to follow it), and their tokens. Escape closes it.
Hover for a quick card.

![Clicking the tester: the panel shows what it runs now, its recent tool calls, its manager and helpers](docs/world-detail.png)

## Why it is built this way

**It sees every depth.** Every other tool for watching Claude Code agents is built on
settings hooks — and in our test those never fired for a helper's helper: a nested
subagent produced no `SubagentStart` and no `SubagentStop` at all, though the session's
own event stream showed it running. basivo-world is a mod,
so it reads the engine's own `agentId` and `parentAgentId` on every event and polls the
engine's roster of agents. Nested helpers appear where they belong.

**It is honest about what it doesn't know.** A parent it never saw is drawn as unknown,
not invented. Usage from the engine's own internal work, such as compaction, is counted
in the totals but never drawn as an agent that doesn't exist. A snapshot that has gone
stale says "no events for 2m" rather than "live".

**Waiting is not working.** A parent blocked on a helper sits with its monitor off and an hourglass, not busy.
That's the difference between "four agents working" and "one agent working while three
wait on it", which is what you usually want to know.

**It is read-only.** It never holds, changes, or answers a tool call or a permission
prompt. If its own code fails, Claude carries on as if it weren't installed.

**Cost without a price list.** Tokens are weighted by Anthropic's published ratios
(output 5×, cache write 1.25×, cache read 0.1× of fresh input). That ranks who is
expensive without quoting dollars from a price table that would quietly go stale.

## What it writes, and where

Only after you run `/world`, and only on your machine:

```
~/.claude/basivo-world/<session id>/
  index.html  world.js  demo.js  three.min.js   the page
  state.js                                      the agent tree, rewritten as it changes
```

`state.js` holds agent types, **the task each helper was given**, tool names, **each agent's
recent activity**: the prompt it was given, its thinking and writing, its tool calls and
their results (the last 30 lines per agent, each clipped, with values after words like
`token`, `key` or `password` blanked), models and token counts. Task descriptions can contain whatever you asked Claude to do, so treat the
folder as you would your session transcripts. Nothing is sent anywhere. Delete the folder
whenever you like.

## Limits, plainly

- **Not yet run in a live interactive session.** It is verified against the engine's own
  test harness, type-checked against this Claude Code build's full API, and its browser
  view is tested in Chromium against the real model's output. The first real session is
  still the real test — please open an issue with what you see.
- **Mods are early access.** The API it is built on may change between Claude Code
  releases.
- **Where it draws:** the pane appears in the terminal, the Desktop app and VS Code. In
  `claude -p` and cloud sessions its hooks run but nothing draws, and the browser view
  needs a browser on the same machine.
- **"Quiet" is not "stuck."** One long request with deep thinking has no events inside
  it. The clock appears after 90 seconds of silence and means exactly that.
- Up to 150 agents are kept; past that, the oldest finished ones are dropped first.

## Tests

```bash
claude plugin validate .                 # the manifest and what the mod hooks and calls
claude plugin test .                     # the mod, driven through the engine's harness
node tests-browser/demo.cjs              # the page in Chromium: 3 sizes, 2 themes
node tests-browser/live.cjs              # the page against the real model's snapshots
```

The browser tests need Playwright.

## Licence

MIT. `web/three.min.js` is [three.js](https://threejs.org) r149, MIT, by the three.js authors.

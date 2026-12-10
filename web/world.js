// basivo-world: a Claude Code session as a 3D office. Main is the boss, at a big desk
// in a glass cabin. Helpers doing like work share a room, one desk each. A new helper
// takes its brief at its manager's desk and walks the corridors to its own; when it
// is done it walks the report back, and the paper lands on the manager's desk.
// Reads window.__BASIVO_WORLD__, which the mod rewrites in state.js beside this page,
// by re-loading that script on a timer: no server, no port, nothing listening.
'use strict'
;(() => {
  const POLL_MS = 500
  // Matches STALL_MS in hooks/world.ts.
  const STALL_MS = 90_000
  const QUIET_MS = 60_000
  const BRIEF_MS = 700 // at the manager's desk, taking the job
  const HAND_MS = 900 // at the manager's desk, handing the report in
  const WALK = 4.5 // metres a second, at the least
  const LEG_S = 2.2 // no single walk takes longer than this
  const STROLL = 1.8 // metres a second, on a break: nobody hurries to the coffee
  const REST_MS = 2500 // at the least, sat idle this long before getting up
  const BREAK_MS = 3500 // at the least, this long at the coffee, a colleague or the shelf
  const CARRY = new Set(['brief', 'in', 'report']) // legs walked with a paper in hand
  // The floor plan, in metres.
  const HALL = 2.4 // the hallway down the left side
  const CORR = 2.6 // the corridor in front of each row of rooms
  const DEPTH = 5.4 // a room, back wall to front
  const COL = 2.7 // one desk's width of floor
  const ROWD = 3.0 // one more row of desks, front to back
  const LOUNGE = 3.6 // the lounge along the front of the building, front to back
  const PAD = 1.1 // floor either side of a room's desks
  const BOSS_W = 8
  const WALL_H = 2.6 // the building's outer back and left walls
  const PART_H = 1.05 // partitions between rooms, low so the camera sees over them
  const isDemo = new URLSearchParams(location.search).has('demo')
  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  const darkQuery = matchMedia('(prefers-color-scheme: dark)')

  const el = id => document.getElementById(id)
  const hud = { bar: el('hud'), stats: el('stats'), status: el('status'), empty: el('empty'), summary: el('summary'), legend: el('legend') }
  const tip = el('tip')
  const panel = el('panel')
  const panelBody = el('panel-body')
  const labels = el('labels')
  const canvas = el('world')

  let view = null
  let mode = isDemo ? 'demo' : 'connecting'
  let hasLoaded = false
  let pulls = 0
  const actors = new Map()
  const signs = new Map()
  const inboxCount = new Map()
  let hovered = null
  let pinned = null
  let pointer = null
  let drag = null
  let plan = { rooms: [], seats: new Map(), W: BOSS_W + HALL + 1, D: DEPTH + CORR, key: '' }
  // Replay: every state this page received, oldest first. replayAt is the one shown, or
  // null for live. ponytail: kept in this tab's memory from when it opened, capped at
  // HISTORY; write a history file from the mod if replays must survive a reload.
  const HISTORY = 3000
  const history = []
  let latest = null
  let replayAt = null
  let playing = null
  // An agent picked in Find: the camera flies to it on the next frame.
  let focusId = null
  let builtKey = ''
  let boxes = []

  // ---- renderer, camera, light --------------------------------------------

  // Colours below are written as sRGB, the way a designer picks them.
  THREE.ColorManagement.legacyMode = false
  let renderer = null
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  } catch {
    el('nogl').hidden = false
  }
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 400)
  const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8070, 1)
  const sun = new THREE.DirectionalLight(0xffffff, 1)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.bias = -0.0005
  scene.add(hemi, sun, sun.target)
  const building = new THREE.Group()
  const furniture = new THREE.Group()
  const people = new THREE.Group()
  scene.add(building, furniture, people)
  // A ring on the floor under whoever the panel follows.
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.55, 40), new THREE.MeshBasicMaterial({ color: 0x8b5cf6, transparent: true, opacity: 0.85 }))
  ring.rotation.x = -Math.PI / 2
  ring.visible = false
  scene.add(ring)
  const alertGeo = new THREE.RingGeometry(0.5, 0.72, 40)
  if (renderer) {
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.outputEncoding = THREE.sRGBEncoding
  }

  // Camera: a fixed tilt, a yaw you can drag, a zoom (wheel, pinch, buttons) and a pan
  // (Shift- or right-drag, two fingers), in the camera's own units.
  let yaw = Math.PI / 4
  let zoom = 1
  const pan = [0, 0]
  let lastFit = null // the fit the camera was last framed with, so a zoom can keep a point still
  const TILT = 0.6

  // ---- palette: day in light mode, night in dark mode ----------------------

  const SHIRTS = ['#e0b15c', '#6aa88b', '#d07a8c', '#6c8fd6', '#d9925b', '#9a83c9', '#4fa7b5', '#b88d6a', '#7fb069', '#c96b5b']
  const HAIRS = ['#2b2420', '#5a3d2b', '#8a5a35', '#c9a66b', '#1c1c24', '#7a2e1f']
  const SKINS = ['#f2d0b1', '#e6bc93', '#c9946b', '#9a6a48', '#6b4630']

  function palette(isDark) {
    return isDark
      ? {
          isDark,
          bg: 0x0b0e14,
          ground: '#1a1e27', corridor: '#232834', wall: '#2c3240', cap: '#3b4354', partition: '#2f3545',
          wood: '#5b4130', woodDark: '#4a3527', glass: '#6d8fbf', frame: '#a3adbf', rug: '#6d28d9',
          desk: '#6e5442', leg: '#2a2420', chair: '#1d2230', monitor: '#14171d', screenOn: '#38bdf8', screenOff: '#11151c',
          paper: '#e6e2d8', paperLit: '#a78bfa', plant: '#3e8e5a', plantDark: '#2b6a41', pot: '#8a5a3c', shelf: '#4a3526',
          window: '#1e3a5f', trousers: '#2b3240', violet: '#8b5cf6', gold: '#f5c542', carpetL: 22, carpetS: 18,
          hemi: [0x9fb4ff, 0x1a1410, 0.55], sun: [0xbfd0ff, 0.55], exposure: 1,
        }
      : {
          isDark,
          bg: 0xe8edf2,
          ground: '#d6d0c4', corridor: '#e7e1d5', wall: '#f4f0e8', cap: '#cfc5b4', partition: '#efe9de',
          wood: '#c79b6c', woodDark: '#b5895c', glass: '#bfe1ff', frame: '#5d6676', rug: '#8b5cf6',
          desk: '#cfa77c', leg: '#5f5146', chair: '#3d4556', monitor: '#272b33', screenOn: '#38bdf8', screenOff: '#1f2530',
          paper: '#fbfaf6', paperLit: '#a78bfa', plant: '#4f9d69', plantDark: '#3b7d51', pot: '#b5734a', shelf: '#7c5a3c',
          window: '#a9d8f5', trousers: '#3b4252', violet: '#7c3aed', gold: '#f2b705', carpetL: 80, carpetS: 42,
          hemi: [0xffffff, 0x8a7a66, 1.0], sun: [0xfff2dd, 0.95], exposure: 1,
        }
  }
  // Light or dark: the switch's choice, remembered in this browser, else the system's.
  const THEME_KEY = 'basivo-world-theme'
  let chosen = null
  try {
    chosen = localStorage.getItem(THEME_KEY)
  } catch {}
  const wantsDark = () => (chosen ? chosen === 'dark' : darkQuery.matches)
  let pal = palette(wantsDark())
  function markTheme() {
    const root = document.documentElement
    if (chosen) root.dataset.theme = chosen
    else delete root.dataset.theme
    root.dataset.dark = pal.isDark ? '1' : ''
    el('theme').setAttribute('aria-label', pal.isDark ? 'Switch to light mode' : 'Switch to dark mode')
  }
  markTheme()

  function applyLight() {
    hemi.color.set(pal.hemi[0])
    hemi.groundColor.set(pal.hemi[1])
    hemi.intensity = pal.hemi[2]
    sun.color.set(pal.sun[0])
    sun.intensity = pal.sun[1]
  }
  applyLight()

  function applyTheme() {
    pal = palette(wantsDark())
    markTheme()
    applyLight()
    mats.clear()
    for (const actor of actors.values()) rebuildActor(actor)
    builtKey = ''
  }
  darkQuery.addEventListener('change', () => {
    if (!chosen) applyTheme()
  })

  // The switch: a snapshot of the old scene sits on top and shrinks into the button
  // as a closing circle, so the new light spreads out from where you clicked.
  const fade = el('fade')
  let fading = null
  el('theme').addEventListener('click', () => {
    chosen = pal.isDark ? 'light' : 'dark'
    try {
      localStorage.setItem(THEME_KEY, chosen)
    } catch {}
    let shot = null
    if (renderer && !calm.matches) {
      try {
        // Flattened onto the old background, so nothing of the new one shows through
        // the canvas's see-through pixels while it shrinks away.
        renderer.render(scene, camera)
        const flat = document.createElement('canvas')
        flat.width = canvas.width
        flat.height = canvas.height
        const g = flat.getContext('2d')
        g.fillStyle = getComputedStyle(document.body).backgroundColor
        g.fillRect(0, 0, flat.width, flat.height)
        g.drawImage(canvas, 0, 0)
        shot = flat.toDataURL('image/jpeg', 0.92)
      } catch {}
    }
    applyTheme()
    if (!shot) return
    const r = el('theme').getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
    fading?.cancel()
    fade.src = shot
    fade.hidden = false
    fading = fade.animate([{ clipPath: `circle(${far}px at ${x}px ${y}px)` }, { clipPath: `circle(0px at ${x}px ${y}px)` }], {
      duration: 900,
      easing: 'cubic-bezier(0.65, 0, 0.35, 1)',
    })
    fading.onfinish = () => {
      fade.hidden = true
      fading = null
    }
  })

  // ---- shared geometry and materials ---------------------------------------

  const geos = new Map()
  const geo = (key, make) => {
    if (!geos.has(key)) geos.set(key, make())
    return geos.get(key)
  }
  const box = (w, h, d) => geo(`b${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d))
  const mats = new Map()
  const mat = (color, extra = {}) => {
    const key = `${color}|${JSON.stringify(extra)}`
    if (!mats.has(key)) mats.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra }))
    return mats.get(key)
  }

  function mesh(g, m, x = 0, y = 0, z = 0, parent = null) {
    const n = new THREE.Mesh(g, m)
    n.position.set(x, y, z)
    n.castShadow = true
    n.receiveShadow = true
    if (parent) parent.add(n)
    return n
  }

  // ---- small helpers -------------------------------------------------------

  function hash(text) {
    let x = 2166136261
    for (let i = 0; i < text.length; i += 1) {
      x ^= text.charCodeAt(i)
      x = Math.imul(x, 16777619)
    }
    return x >>> 0
  }
  const hueOf = type => (hash(type) % 12) * 30 + 10
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1)
  const nameOf = a => (a.id === 'main' ? 'Boss' : a.label || a.type)
  const short = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
  const h = (tag, cls, text) => {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined) n.textContent = text
    return n
  }

  function fmt(n) {
    if (!(n > 0)) return '0'
    if (n < 1000) return String(Math.round(n))
    if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
    return `${(n / 1_000_000).toFixed(1)}M`
  }

  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000))
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`
  }

  function blocksFor(weight) {
    if (!(weight > 0)) return 0
    return Math.max(0, Math.min(6, Math.floor(Math.log10(weight)) - 1))
  }

  // Lucide icons, static markup only.
  const ICONS = {
    read: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    bash: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
    web: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    agent: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    plug: '<path d="M12 22v-5M9 8V2M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
    think: '<path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2Z"/>',
    dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    wait: '<path d="M5 22h14M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    done: '<path d="M20 6 9 17l-5-5"/>',
    fail: '<path d="M18 6 6 18M6 6l12 12"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
    coffee: '<path d="M10 2v2"/><path d="M14 2v2"/><path d="M6 2v2"/><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/>',
    chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8M16 17H8M10 9H8"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  }
  function icon(name) {
    const t = document.createElement('template')
    t.innerHTML = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ICONS.dots}</svg>`
    return t.content.firstChild
  }
  function iconFor(tool) {
    if (!tool) return 'think'
    if (/^(Read|Grep|Glob|LS)$/.test(tool)) return 'read'
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return 'edit'
    if (/^(Bash|BashOutput|KillShell|Monitor)$/.test(tool)) return 'bash'
    if (/^Web/.test(tool)) return 'web'
    if (/^(Agent|Task)$/.test(tool)) return 'agent'
    if (/^mcp__/.test(tool)) return 'plug'
    return 'dots'
  }

  // ---- data ----------------------------------------------------------------

  function pull() {
    const script = document.createElement('script')
    script.src = `state.js?n=${(pulls += 1)}`
    script.onload = () => {
      script.remove()
      const next = window.__BASIVO_WORLD__
      hasLoaded = true
      if (next && (!latest || next.updatedAt !== latest.updatedAt)) source(next)
      setMode('live')
    }
    script.onerror = () => {
      script.remove()
      setMode(hasLoaded ? 'lost' : 'connecting')
    }
    document.head.appendChild(script)
  }

  // Every new state is kept for replay; it is drawn unless a replay is showing.
  function source(next) {
    latest = next
    // The live feed is the heavy part and a replay has no panel to show it in full.
    history.push({ ...next, agents: next.agents.map(({ feed, recent, ...a }) => a) })
    if (history.length > HISTORY) {
      history.shift()
      if (replayAt !== null) replayAt = Math.max(0, replayAt - 1)
    }
    if (replayAt === null) apply(next)
    syncReplay()
  }

  const replay = { bar: el('replay'), range: el('replay-range'), time: el('replay-time'), play: el('replay-play'), live: el('replay-live') }
  const clockOf = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  function syncReplay() {
    replay.bar.hidden = history.length < 2
    const max = history.length - 1
    replay.range.max = String(max)
    replay.range.value = String(replayAt ?? max)
    replay.bar.classList.toggle('replaying', replayAt !== null)
    replay.time.textContent = replayAt === null ? 'Live' : clockOf(history[replayAt].updatedAt)
    replay.play.setAttribute('aria-label', playing ? 'Pause the replay' : 'Play the session back')
    replay.play.classList.toggle('is-playing', Boolean(playing))
    replay.live.hidden = replayAt === null
    renderStatus()
  }
  function showAt(i) {
    if (i >= history.length - 1) return goLive()
    replayAt = Math.max(0, i)
    apply(history[replayAt])
    syncReplay()
  }
  function goLive() {
    stopPlay()
    replayAt = null
    if (latest) apply(latest)
    syncReplay()
  }
  function stopPlay() {
    clearInterval(playing)
    playing = null
  }
  replay.range.addEventListener('input', () => {
    stopPlay()
    showAt(Number(replay.range.value))
  })
  replay.play.addEventListener('click', () => {
    if (playing) {
      stopPlay()
      syncReplay()
      return
    }
    if (replayAt === null) showAt(0)
    playing = setInterval(() => showAt((replayAt ?? 0) + 1), 200)
    syncReplay()
  })
  replay.live.addEventListener('click', goLive)

  // ---- find: any agent, by name, type or job -------------------------------

  const find = { q: el('find-q'), list: el('find-list') }
  let findPick = 0
  function findMatches() {
    const q = find.q.value.trim().toLowerCase()
    if (!q || !view) return []
    return view.agents
      .filter(a => [a.label, a.type, a.id === 'main' ? 'boss main' : a.id].some(s => s && s.toLowerCase().includes(q)))
      .slice(0, 8)
  }
  function renderFind() {
    const found = findMatches()
    findPick = Math.min(findPick, Math.max(0, found.length - 1))
    find.list.hidden = !find.q.value.trim()
    find.list.replaceChildren(
      ...(found.length
        ? found.map((a, i) => {
            const li = h('li', i === findPick ? 'on' : '')
            li.setAttribute('role', 'option')
            li.setAttribute('aria-selected', String(i === findPick))
            const s = stateOf(a, Date.now())
            li.append(h('span', 'nm', a.id === 'main' ? 'Boss' : nameOf(a)), h('span', `st ${s?.cls ?? ''}`, s?.text ?? a.shown))
            li.addEventListener('pointerdown', e => {
              e.preventDefault()
              pickFound(a.id)
            })
            return li
          })
        : [h('li', 'none', 'Nobody by that name')]),
    )
  }
  function pickFound(id) {
    follow(id)
    focusId = id
    find.q.value = ''
    find.list.hidden = true
    find.q.blur()
  }
  find.q.addEventListener('input', () => {
    findPick = 0
    renderFind()
  })
  find.q.addEventListener('blur', () => setTimeout(() => (find.list.hidden = true), 100))
  find.q.addEventListener('keydown', e => {
    const found = findMatches()
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      findPick = (findPick + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % Math.max(1, found.length)
      renderFind()
    } else if (e.key === 'Enter' && found[findPick]) {
      pickFound(found[findPick].id)
    } else if (e.key === 'Escape') {
      find.q.value = ''
      find.list.hidden = true
      find.q.blur()
      e.stopPropagation()
    }
  })

  // Fly to the agent picked in Find: zoom in on it, then bring it to the middle.
  function flyToFocus() {
    const actor = focusId ? actors.get(focusId) : null
    focusId = null
    if (!actor || !lastFit) return
    const p = actor.person.g.position
    const s = toScreen(p.x, 1, p.z)
    zoomAt(Math.max(zoom, 2.2) / zoom, s[0], s[1])
    const c = stageCentre()
    panBy(c[0] - s[0], c[1] - s[1])
    fitCamera()
  }

  // The status line changes the moment the mode does, not on the next second's tick.
  function setMode(next) {
    if (mode === next) return
    mode = next
    renderStatus()
  }

  const isActive = a => a.shown === 'running' || a.shown === 'waiting'
  const isReported = a => a.shown === 'done' || a.shown === 'failed'

  // Places, looked up every frame so a walker still arrives after a re-layout: behind
  // an agent's own chair, and in front of a manager's desk, where a visitor stands.
  const homeOf = id => () => {
    const s = plan.seats.get(id)
    return s ? { x: s.x, z: s.stand, room: s.room, lane: s.lane } : null
  }
  const visitOf = id => () => {
    const s = plan.seats.get(id)
    return s ? { x: s.x + s.visit[0], z: s.visit[1], room: s.room, lane: s.lane, face: [s.x, s.deskZ] } : null
  }

  // Break spots. The coffee corner of a row is in the hallway, against the outer wall,
  // level with that row's corridor; it is a place of its own, so routes leave the room.
  const coffeeOf = id => () => {
    const s = plan.seats.get(id)
    if (!s) return null
    const c = s.room.corr
    return { x: 0.95, z: c, room: { door: HALL / 2, aisle: c, corr: c, row: s.room.row }, face: [0, c] }
  }
  // The boss stays in the cabin: the bookshelf, or the window in the far corner.
  const cabinSpot = which => () => {
    const s = plan.seats.get('main')
    if (!s) return null
    const r = s.room
    return which ? { x: r.x + 1.2, z: r.z + 1.15, room: r, face: [r.x + 1.2, r.z] } : { x: r.x + r.w - 1.7, z: r.z + 1.0, room: r, face: [r.x + r.w - 1.3, r.z] }
  }

  // An agent with nothing to do does what people in an office do: it gets up, has a
  // coffee or a word with a colleague, and comes back. Working and waiting agents stay
  // at their desks, so a walk never hides what the session is doing.
  function maybeBreak(actor, now) {
    const a = actor.agent
    if (calm.matches || actor.legs.length || isActive(a) || !plan.seats.has(a.id)) {
      actor.breakAt = null
      return
    }
    actor.breaks ??= 0
    actor.breakAt ??= now + REST_MS + (hash(`${a.id}:${actor.breaks}`) % 5000)
    if (now < actor.breakAt) return
    actor.breakAt = null
    actor.breaks += 1
    const pick = hash(`${a.id}/${actor.breaks}`)
    const seat = plan.seats.get(a.id)
    const home = homeOf(a.id)
    const hold = BREAK_MS + (pick % 3000)
    if (seat.isBoss) {
      const to = cabinSpot(pick % 2)
      actor.legs.push({ kind: 'stroll', from: home, to, hold, direct: true }, { kind: 'back', from: to, to: home, hold: 0, direct: true })
      return
    }
    const mates = seat.room.members.filter(id => id !== a.id && actors.has(id))
    const isChat = mates.length > 0 && pick % 3 === 0
    // One break in three (not chats) is in the lounge: a sofa, or a game of ping-pong.
    const spots = loungeSpots()
    if (!isChat && pick % 3 === 1 && spots.length) {
      const i = (pick >>> 4) % spots.length
      const to = () => loungeSpots()[i] ?? null
      actor.legs.push({ kind: spots[i].kind, from: home, to, hold: hold + 2000 }, { kind: 'back', from: to, to: home, hold: 0 })
      return
    }
    const to = isChat ? visitOf(mates[(pick >>> 3) % mates.length]) : coffeeOf(a.id)
    actor.legs.push({ kind: isChat ? 'chat' : 'coffee', from: home, to, hold }, { kind: 'back', from: to, to: home, hold: 0 })
  }

  function apply(next) {
    const now = performance.now()
    const byId = new Map(next.agents.map(a => [a.id, a]))
    // A helper reports to its spawner. One whose spawner was never seen sits in the
    // main office and reports to no one: there is no manager we can honestly name.
    const managerOf = a => (a.id !== 'main' && a.parentId && !a.isOrphan && byId.has(a.parentId) ? a.parentId : null)
    const seen = new Set()
    for (const a of next.agents) {
      seen.add(a.id)
      const boss = managerOf(a)
      let actor = actors.get(a.id)
      if (!actor) {
        actor = { agent: a, legs: [], phase: (hash(a.id) % 1000) / 160 }
        actors.set(a.id, actor)
        rebuildActor(actor)
        // On first load everyone is already at their desk, and reports already in
        // are on the managers' desks. Later, a newcomer walks in from its manager.
        if (view && boss && actors.has(boss)) {
          actor.legs.push(
            { kind: 'brief', from: visitOf(boss), to: visitOf(boss), hold: BRIEF_MS },
            { kind: 'in', from: visitOf(boss), to: homeOf(a.id), hold: 0 },
          )
        } else if (!view && boss && isReported(a)) {
          inboxCount.set(boss, (inboxCount.get(boss) ?? 0) + 1)
        }
      } else if (!isReported(actor.agent) && isReported(a) && boss) {
        // The one real conversation between agents: a helper handing its result back.
        actor.legs.push(
          { kind: 'report', from: homeOf(a.id), to: visitOf(boss), hold: HAND_MS, deliver: boss },
          { kind: 'home', from: visitOf(boss), to: homeOf(a.id), hold: 0 },
        )
      }
      actor.agent = a
    }
    for (const [id, actor] of actors) {
      if (seen.has(id)) continue
      dropActor(actor)
      actors.delete(id)
    }
    view = next
    plan = layout(next.agents, managerOf)
    renderHud()
  }

  // ---- the floor plan ------------------------------------------------------

  // The boss's cabin first; then each manager's helpers share a room, in the order the
  // managers were spawned. A big team sits in rows of desks, a block about as wide as
  // it is deep, never one long line. Rooms flow into rows like words into lines, at
  // whatever row width lets the building fill the screen best.
  const colsFor = n => (n <= 4 ? n : Math.ceil(Math.sqrt(n)))
  const depthOf = r => DEPTH + (Math.ceil(r.members.length / r.cols) - 1) * ROWD
  const rowDepth = list => Math.max(...list.map(depthOf))
  function layout(agents, managerOf) {
    const byId = new Map(agents.map(a => [a.id, a]))
    const teams = new Map()
    // One room per group of like work. The mod asks Haiku for an agent's group from its
    // task; until it answers (or if it cannot), the agent's type stands in.
    for (const a of agents) {
      if (a.id === 'main') continue
      const g = a.group || cap(a.type || 'team')
      teams.set(g, [...(teams.get(g) ?? []), a.id])
    }
    const all = [{ id: 'main', kind: 'boss', members: ['main'], cols: 1, w: BOSS_W }]
    for (const [g, ids] of teams) {
      const cols = colsFor(ids.length)
      all.push({ id: `g:${g}`, label: g, kind: 'team', members: ids, cols, w: cols * COL + PAD * 2 })
    }

    const pack = cap => {
      const rows = [[]]
      let used = 0
      for (const r of all) {
        if (rows[rows.length - 1].length && used + r.w > cap) {
          rows.push([])
          used = 0
        }
        rows[rows.length - 1].push(r)
        used += r.w
      }
      return rows
    }
    // Score a packing by how large the building would be drawn on this screen.
    const aspect = Math.max(0.4, innerWidth / Math.max(1, innerHeight - 140))
    const total = all.reduce((s, r) => s + r.w, 0)
    let rows = null
    let best = -1
    for (let cap = Math.max(...all.map(r => r.w)); cap <= total + 0.01; cap += 1) {
      const packed = pack(cap)
      const W = HALL + Math.max(...packed.map(list => list.reduce((s, r) => s + r.w, 0))) + 0.6
      const D = packed.reduce((s, list) => s + rowDepth(list) + CORR, 0) + LOUNGE
      const sw = (W + D) * 0.71
      const sh = (W + D) * 0.71 * Math.sin(TILT) + WALL_H
      const score = Math.min(aspect / sw, 1 / sh)
      if (score > best) {
        best = score
        rows = packed
      }
    }
    const widest = Math.max(...rows.map(list => list.reduce((s, r) => s + r.w, 0)))
    const W = HALL + widest + 0.6
    // The lounge takes the strip in front of the last corridor.
    const lounge = rows.reduce((s, list) => s + rowDepth(list) + CORR, 0)
    const D = lounge + LOUNGE
    const rooms = []
    const seats = new Map()
    let z = 0
    rows.forEach((list, f) => {
      let x = HALL + (widest - list.reduce((s, r) => s + r.w, 0)) / 2
      // Every room in a row is as deep as the deepest, so they share one corridor.
      const depth = rowDepth(list)
      for (const room of list) {
        Object.assign(room, {
          x,
          z,
          depth,
          row: f,
          door: x + room.w / 2,
          aisle: z + depth - 1.0,
          corr: z + depth + CORR / 2,
          name: room.kind === 'boss' ? "Boss's cabin" : room.label,
          hue: room.kind === 'boss' ? 265 : hueOf(room.label),
        })
        room.members.forEach((id, i) => {
          if (room.kind === 'boss') {
            // The boss faces the door, desk between it and its visitors.
            const sx = x + room.w / 2
            seats.set(id, { x: sx, deskZ: z + 2.5, chairZ: z + 1.65, stand: z + 1.0, facing: 0, visit: [0.9, z + 3.6], room, isBoss: true })
          } else {
            // Helpers face the back wall, so their screens face you. Rows of desks fill
            // from the back; walkers use the gap beside the desk (the lane) to get past
            // the rows in front.
            const sx = x + PAD + COL * ((i % room.cols) + 0.5)
            const dz = z + Math.floor(i / room.cols) * ROWD
            seats.set(id, { x: sx, lane: sx + COL / 2, deskZ: dz + 1.8, chairZ: dz + 2.6, stand: dz + 3.3, facing: Math.PI, visit: [1.05, dz + 2.75], room, isBoss: false })
          }
        })
        rooms.push(room)
        x += room.w
      }
      z += depth + CORR
    })
    const key = rooms.map(r => `${r.id}:${r.x.toFixed(2)},${r.z},${r.w},${r.depth}`).join('|') + `|${W}|${D}`
    return { rooms, seats, W, D, key, lounge }
  }

  // Everything that does not move: the slab, outer walls with windows, each room's
  // floor and partitions, the boss's glass cabin, rug, bookshelf and plants.
  function build() {
    building.clear()
    const { W, D, rooms } = plan
    // The plot the building stands on, then an oak-plank floor for the halls.
    mesh(box(W + 2.4, 0.3, D + 2.4), mat(pal.isDark ? '#141821' : '#cdc6b8'), W / 2, -0.36, D / 2, building)
    const planks = plankTexture()
    planks.repeat.set(W / 3, D / 3)
    mesh(box(W, 0.2, D), new THREE.MeshStandardMaterial({ map: planks, roughness: 0.7 }), W / 2, -0.1, D / 2, building)
    // The outer back and left walls, full height, with windows.
    mesh(box(W, WALL_H, 0.2), mat(pal.wall), W / 2, WALL_H / 2, -0.1, building)
    mesh(box(0.2, WALL_H, D), mat(pal.wall), -0.1, WALL_H / 2, D / 2, building)
    mesh(box(W + 0.2, 0.08, 0.24), mat(pal.cap), W / 2 - 0.1, WALL_H + 0.04, -0.1, building)
    mesh(box(0.24, 0.08, D), mat(pal.cap), -0.1, WALL_H + 0.04, D / 2, building)
    // Windows show the sky at this hour: dawn, day, dusk or night.
    const sky = skyNow()
    const glow = { emissive: sky, emissiveIntensity: pal.isDark || isNight() ? 0.7 : 0.25 }
    const frameM = mat(pal.frame)
    // The back wall's right end holds the clock and the whiteboard, not windows.
    for (let x = 1.6; x < W - 5.6; x += 3.2) {
      mesh(box(1.8, 1.2, 0.05), mat(sky, glow), x, 1.55, 0.02, building)
      mesh(box(0.05, 1.2, 0.08), frameM, x, 1.55, 0.04, building)
      mesh(box(1.9, 0.06, 0.16), frameM, x, 0.93, 0.06, building)
    }
    for (let z = 1.6; z < D - 1; z += 3.2) {
      mesh(box(0.05, 1.2, 1.8), mat(sky, glow), 0.02, 1.55, z, building)
      mesh(box(0.08, 1.2, 0.05), frameM, 0.04, 1.55, z, building)
      mesh(box(0.16, 0.06, 1.9), frameM, 0.06, 0.93, z, building)
    }
    // The low outer front and right walls: a cutaway, so you can see in.
    mesh(box(W, 0.3, 0.15), mat(pal.cap), W / 2, 0.15, D, building)
    mesh(box(0.15, 0.3, D), mat(pal.cap), W, 0.15, D / 2, building)

    // A coffee corner per row, in the hallway against the outer wall.
    for (const c of new Set(rooms.map(r => r.corr))) coffeeCorner(c)
    if (plan.lounge !== undefined) {
      loungeArea(plan.lounge, W)
      kitchen(plan.lounge, W)
    }
    whiteboard(W)
    wallClock(W)
    for (const r of rooms) {
      const cx = r.x + r.w / 2
      const cz = r.z + r.depth / 2
      if (r.kind === 'boss') {
        mesh(box(r.w - 0.1, 0.04, r.depth - 0.1), mat(pal.wood), cx, 0.02, cz, building)
        for (let z = r.z + 0.6; z < r.z + r.depth; z += 0.6) mesh(box(r.w - 0.1, 0.045, 0.02), mat(pal.woodDark), cx, 0.02, z, building)
        const rug = mesh(box(3.6, 0.02, 2.6), mat(pal.rug, { transparent: true, opacity: 0.35 }), cx, 0.05, r.z + 2.3, building)
        rug.castShadow = false
        glassWalls(r)
        bookshelf(r.x + 1.2, r.z + 0.35)
        plant(r.x + 0.6, r.z + r.depth - 0.6)
        plant(r.x + r.w - 0.6, r.z + 0.6)
        sofa(r.x + r.w - 1.0, r.z + 3.6)
      } else {
        // The team's carpet, a darker border round it, its sign on the back wall and a
        // pool of light over every desk.
        const edge = `hsl(${r.hue}, ${pal.carpetS + 10}%, ${pal.carpetL - (pal.isDark ? 6 : 14)}%)`
        const carpet = `hsl(${r.hue}, ${pal.carpetS}%, ${pal.carpetL}%)`
        mesh(box(r.w - 0.1, 0.04, r.depth - 0.1), mat(edge), cx, 0.02, cz, building)
        mesh(box(r.w - 0.6, 0.045, r.depth - 0.6), mat(carpet), cx, 0.022, cz, building)
        partitions(r)
        roomSign(r)
        r.members.forEach((id, i) => lightPool(r.x + PAD + COL * ((i % r.cols) + 0.5), r.z + Math.floor(i / r.cols) * ROWD + 2.2))
        plant(r.x + r.w - 0.55, r.z + r.depth - 0.55)
        plant(r.x + 0.55, r.z + 0.55)
      }
    }
    // Light and shadow that cover the whole building.
    const span = Math.max(W, D) * 0.9 + 6
    sun.position.set(W / 2 + span * 0.5, span, D / 2 + span * 0.35)
    sun.target.position.set(W / 2, 0, D / 2)
    Object.assign(sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 0.5, far: span * 4 })
    sun.shadow.camera.updateProjectionMatrix()
    builtKey = plan.key
    syncSigns()
  }

  // A room's walls: back and sides as low partitions with a cap, the front lower still
  // and broken by the door.
  function partitions(r) {
    const base = mat(pal.partition)
    const rail = mat(pal.frame)
    const glass = mat(pal.glass, { transparent: true, opacity: 0.2, roughness: 0.1, depthWrite: false })
    const band = mat(`hsl(${r.hue}, 60%, ${pal.isDark ? 50 : 58}%)`, { transparent: true, opacity: 0.6, depthWrite: false })
    const H = PART_H + 0.35
    const wall = (w, d, x, z) => {
      mesh(box(w, 0.42, d), base, x, 0.21, z, building)
      const g = mesh(box(w, H - 0.42, d * 0.4), glass, x, 0.42 + (H - 0.42) / 2, z, building)
      g.castShadow = false
      const b = mesh(box(w, 0.1, d * 0.5), band, x, 0.98, z, building)
      b.castShadow = false
      mesh(box(w + 0.02, 0.04, d + 0.02), rail, x, H, z, building)
    }
    const low = (w, d, x, z) => {
      mesh(box(w, 0.42, d), base, x, 0.21, z, building)
      mesh(box(w + 0.02, 0.04, d + 0.02), rail, x, 0.44, z, building)
    }
    if (r.z > 0) wall(r.w, 0.1, r.x + r.w / 2, r.z)
    wall(0.1, r.depth, r.x, r.z + r.depth / 2)
    wall(0.1, r.depth, r.x + r.w, r.z + r.depth / 2)
    const d0 = r.door - 0.75
    const d1 = r.door + 0.75
    low(d0 - r.x, 0.1, (r.x + d0) / 2, r.z + r.depth)
    low(r.x + r.w - d1, 0.1, (d1 + r.x + r.w) / 2, r.z + r.depth)
    for (const [x, z] of [[r.x, r.z], [r.x + r.w, r.z], [r.x, r.z + r.depth], [r.x + r.w, r.z + r.depth]]) mesh(box(0.07, H, 0.07), rail, x, H / 2, z, building)
  }

  // The team's name on its back wall, in its colour.
  function roomSign(r) {
    const c = document.createElement('canvas')
    c.width = 512
    c.height = 96
    const g = c.getContext('2d')
    g.fillStyle = `hsl(${r.hue}, 55%, ${pal.isDark ? 38 : 46}%)`
    g.beginPath()
    g.roundRect(0, 0, 512, 96, 18)
    g.fill()
    g.fillStyle = '#ffffff'
    g.font = '700 52px system-ui, -apple-system, sans-serif'
    g.textBaseline = 'middle'
    g.fillText(r.name, 28, 50)
    g.font = '500 30px system-ui, -apple-system, sans-serif'
    g.textAlign = 'right'
    g.globalAlpha = 0.8
    g.fillText(`${r.members.length}`, 484, 52)
    const tex = new THREE.CanvasTexture(c)
    tex.encoding = THREE.sRGBEncoding
    tex.anisotropy = 4
    const w = Math.min(r.w - 0.8, 2.6)
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 96 / 512), new THREE.MeshBasicMaterial({ map: tex, transparent: true }))
    face.position.set(r.x + 0.4 + w / 2, 1.25, r.z + 0.09)
    building.add(face)
  }

  // A soft warm pool of light on the floor, as from a lamp overhead.
  const poolTex = (() => {
    const c = document.createElement('canvas')
    c.width = c.height = 128
    const g = c.getContext('2d')
    const r = g.createRadialGradient(64, 64, 0, 64, 64, 64)
    r.addColorStop(0, 'rgba(255,226,170,1)')
    r.addColorStop(1, 'rgba(255,226,170,0)')
    g.fillStyle = r
    g.fillRect(0, 0, 128, 128)
    return new THREE.CanvasTexture(c)
  })()
  function lightPool(x, z) {
    const m = new THREE.Mesh(geo('pool', () => new THREE.PlaneGeometry(2.6, 2.6)), new THREE.MeshBasicMaterial({ map: poolTex, transparent: true, opacity: pal.isDark ? 0.3 : 0.08, blending: THREE.AdditiveBlending, depthWrite: false }))
    m.rotation.x = -Math.PI / 2
    m.position.set(x, 0.06, z)
    building.add(m)
  }

  function plankTexture() {
    const c = document.createElement('canvas')
    c.width = c.height = 256
    const g = c.getContext('2d')
    const base = pal.isDark ? [52, 44, 38] : [226, 214, 196]
    for (let row = 0; row < 8; row += 1) {
      for (let k = -1; k < 3; k += 1) {
        const v = ((row * 7 + k * 13) % 5) * (pal.isDark ? 3 : 5) - 8
        g.fillStyle = `rgb(${base[0] + v},${base[1] + v},${base[2] + v})`
        const x = k * 128 + (row % 2) * 64
        g.fillRect(x, row * 32, 128, 32)
        g.fillStyle = pal.isDark ? 'rgba(0,0,0,0.35)' : 'rgba(90,60,30,0.18)'
        g.fillRect(x, row * 32, 2, 32)
      }
      g.fillStyle = pal.isDark ? 'rgba(0,0,0,0.4)' : 'rgba(90,60,30,0.22)'
      g.fillRect(0, row * 32, 256, 2)
    }
    const t = new THREE.CanvasTexture(c)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.encoding = THREE.sRGBEncoding
    return t
  }

  const hourNow = () => new Date().getHours() + new Date().getMinutes() / 60
  const isNight = () => hourNow() < 6 || hourNow() >= 19.5
  function skyNow() {
    if (pal.isDark) return '#1e3a5f'
    const h = hourNow()
    if (isNight()) return '#27406b'
    if (h < 8) return '#f6c39a'
    if (h < 17) return '#a9d8f5'
    return '#f4a582'
  }

  // A kitchen at the right end of the lounge: counter with a sink and a coffee machine,
  // a fridge, and stools.
  function kitchen(z0, W) {
    const x = W - 0.55
    const z = z0 + 1.9
    const white = mat(pal.isDark ? '#3a4150' : '#f4f2ee')
    mesh(box(0.7, 0.9, 2.4), white, x, 0.45, z, building)
    mesh(box(0.76, 0.05, 2.46), mat(pal.woodDark), x, 0.92, z, building)
    mesh(box(0.4, 0.02, 0.5), mat('#9ca3af', { metalness: 0.6, roughness: 0.3 }), x, 0.95, z - 0.5, building)
    mesh(box(0.3, 0.38, 0.28), mat('#1f2937'), x + 0.05, 1.14, z + 0.55, building)
    mesh(box(0.05, 0.05, 0.05), mat('#f59e0b', { emissive: '#f59e0b', emissiveIntensity: 0.9 }), x - 0.11, 1.25, z + 0.55, building)
    mesh(box(0.75, 1.85, 0.75), mat('#cbd5e1', { metalness: 0.4, roughness: 0.35 }), x, 0.925, z0 + 0.45, building)
    mesh(box(0.03, 0.6, 0.04), mat('#64748b'), x - 0.39, 1.2, z0 + 0.7, building)
    for (const dz of [-0.6, 0.1, 0.8]) {
      mesh(geo('stoolTop', () => new THREE.CylinderGeometry(0.2, 0.2, 0.06, 16)), mat(pal.chair), x - 0.85, 0.72, z + dz, building)
      mesh(geo('stoolLeg', () => new THREE.CylinderGeometry(0.03, 0.05, 0.7, 8)), mat(pal.leg), x - 0.85, 0.35, z + dz, building)
    }
  }

  // The boss's cabin: glass on every side, framed, with a door at the front.
  function glassWalls(r) {
    const glass = mat(pal.glass, { transparent: true, opacity: 0.22, roughness: 0.1, depthWrite: false })
    const frame = mat(pal.frame)
    const H = 2.3
    const pane = (w, d, x, z) => {
      const p = mesh(box(w, H, d), glass, x, H / 2, z, building)
      p.castShadow = false
      mesh(box(w + 0.04, 0.06, d + 0.04), frame, x, H, z, building)
      mesh(box(w + 0.04, 0.06, d + 0.04), frame, x, 0.03, z, building)
    }
    if (r.z > 0) pane(r.w, 0.06, r.x + r.w / 2, r.z)
    pane(0.06, r.depth, r.x, r.z + r.depth / 2)
    pane(0.06, r.depth, r.x + r.w, r.z + r.depth / 2)
    const d0 = r.door - 0.8
    const d1 = r.door + 0.8
    pane(d0 - r.x, 0.06, (r.x + d0) / 2, r.z + r.depth)
    pane(r.x + r.w - d1, 0.06, (d1 + r.x + r.w) / 2, r.z + r.depth)
    for (const [x, z] of [[r.x, r.z], [r.x + r.w, r.z], [r.x, r.z + r.depth], [r.x + r.w, r.z + r.depth], [d0, r.z + r.depth], [d1, r.z + r.depth]]) {
      mesh(box(0.08, H, 0.08), frame, x, H / 2, z, building)
    }
  }

  function coffeeCorner(z) {
    mesh(box(0.55, 0.9, 1.5), mat(pal.desk), 0.32, 0.45, z, building)
    mesh(box(0.6, 0.04, 1.56), mat(pal.woodDark), 0.32, 0.92, z, building)
    mesh(box(0.34, 0.46, 0.34), mat(pal.monitor), 0.3, 1.17, z - 0.35, building)
    mesh(box(0.05, 0.08, 0.12), mat(pal.screenOn, { emissive: pal.screenOn, emissiveIntensity: 0.8 }), 0.48, 1.25, z - 0.35, building)
    const cup = geo('cup', () => new THREE.CylinderGeometry(0.05, 0.04, 0.1, 10))
    for (const [dz, c] of [[0.1, '#fbfaf6'], [0.3, '#d07a8c'], [0.45, '#6c8fd6']]) mesh(cup, mat(c), 0.38, 0.99, z + dz, building)
    // A water cooler beside it.
    mesh(geo('cooler', () => new THREE.CylinderGeometry(0.17, 0.17, 0.9, 14)), mat(pal.wall), 0.3, 0.45, z + 1.05, building)
    mesh(geo('bottle', () => new THREE.CylinderGeometry(0.14, 0.14, 0.38, 14)), mat(pal.glass, { transparent: true, opacity: 0.6, roughness: 0.1 }), 0.3, 1.09, z + 1.05, building)
  }

  function plant(x, z) {
    mesh(geo('pot', () => new THREE.CylinderGeometry(0.2, 0.15, 0.35, 12)), mat(pal.pot), x, 0.175, z, building)
    mesh(geo('leaf1', () => new THREE.IcosahedronGeometry(0.34, 0)), mat(pal.plant, { flatShading: true }), x, 0.62, z, building)
    mesh(geo('leaf2', () => new THREE.IcosahedronGeometry(0.24, 0)), mat(pal.plantDark, { flatShading: true }), x + 0.1, 0.9, z - 0.05, building)
  }

  function bookshelf(x, z) {
    mesh(box(1.6, 1.9, 0.35), mat(pal.shelf), x, 0.95, z, building)
    for (let s = 0; s < 4; s += 1) {
      for (let b = 0; b < 7; b += 1) {
        const hgt = 0.26 + ((b * 7 + s * 3) % 3) * 0.04
        mesh(box(0.16, hgt, 0.24), mat(SHIRTS[(b + s * 3) % SHIRTS.length]), x - 0.62 + b * 0.2, 0.18 + s * 0.45 + hgt / 2, z + 0.06, building)
      }
    }
  }

  // A sofa along z, its back on the +x side (flip: on the -x side).
  function sofa(x, z, flip = false) {
    const m = mat(pal.isDark ? '#3b3f58' : '#8e9ab5')
    mesh(box(0.8, 0.4, 1.8), m, x, 0.2, z, building)
    mesh(box(0.2, 0.75, 1.8), m, x + (flip ? -0.3 : 0.3), 0.375, z, building)
    mesh(box(0.8, 0.55, 0.2), m, x, 0.275, z - 0.9, building)
    mesh(box(0.8, 0.55, 0.2), m, x, 0.275, z + 0.9, building)
  }

  // The lounge along the front: two sofas round a low table, a ping-pong table, plants.
  // Idle agents come here on a break (loungeSpots says where they sit and stand).
  const loungeAt = (z0, W) => ({ sofaA: HALL + 1.3, table: HALL + 2.6, sofaB: HALL + 3.9, z: z0 + 2.2, pong: Math.min(W - 4.4, HALL + 8) })
  function loungeArea(z0, W) {
    const L = loungeAt(z0, W)
    const rug = mesh(box(4.2, 0.02, 2.8), mat(pal.rug, { transparent: true, opacity: 0.3 }), L.table, 0.03, L.z, building)
    rug.castShadow = false
    sofa(L.sofaA, L.z, true)
    sofa(L.sofaB, L.z)
    mesh(box(0.9, 0.36, 1.3), mat(pal.woodDark), L.table, 0.18, L.z, building)
    mesh(box(0.18, 0.12, 0.18), mat('#d07a8c'), L.table - 0.15, 0.42, L.z - 0.3, building)
    if (L.pong > L.sofaB + 3) {
      mesh(box(2.74, 0.06, 1.52), mat('#2f6f5e'), L.pong, 0.76, L.z, building)
      mesh(box(2.74, 0.065, 0.03), mat('#f5f5f4'), L.pong, 0.765, L.z, building)
      mesh(box(0.03, 0.16, 1.6), mat('#e7e5e4', { transparent: true, opacity: 0.8 }), L.pong, 0.86, L.z, building)
      for (const [dx, dz] of [[-1.2, -0.6], [1.2, -0.6], [-1.2, 0.6], [1.2, 0.6]]) mesh(box(0.06, 0.74, 0.06), mat(pal.leg), L.pong + dx, 0.37, L.z + dz, building)
    }
    plant(HALL + 0.5, z0 + 3.1)
    plant(W - 0.6, z0 + 3.1)
  }
  // Where a break in the lounge is taken: a seat on a sofa, or an end of the table.
  function loungeSpots() {
    if (plan.lounge === undefined) return []
    const L = loungeAt(plan.lounge, plan.W)
    // The walk line runs just in front of the last corridor, clear of the furniture.
    const room = z => ({ door: HALL / 2, aisle: z, corr: z, row: 'lounge' })
    const seat = (x, z, faceX) => ({ kind: 'sofa', x, z, room: room(plan.lounge + 0.5), face: [faceX, z] })
    const spots = [seat(L.sofaA + 0.05, L.z - 0.45, L.table), seat(L.sofaA + 0.05, L.z + 0.45, L.table), seat(L.sofaB - 0.05, L.z - 0.45, L.table), seat(L.sofaB - 0.05, L.z + 0.45, L.table)]
    if (L.pong > L.sofaB + 3) {
      spots.push({ kind: 'pong', x: L.pong - 1.75, z: L.z, room: room(plan.lounge + 0.5), face: [L.pong, L.z] })
      spots.push({ kind: 'pong', x: L.pong + 1.75, z: L.z, room: room(plan.lounge + 0.5), face: [L.pong, L.z] })
    }
    return spots
  }

  // The whiteboard on the back wall: the session's live numbers, in marker.
  const boardCanvas = document.createElement('canvas')
  boardCanvas.width = 512
  boardCanvas.height = 256
  const boardTex = new THREE.CanvasTexture(boardCanvas)
  boardTex.encoding = THREE.sRGBEncoding
  function whiteboard(W) {
    const x = W - 2.1
    mesh(box(2.9, 1.5, 0.06), mat('#cbd5e1'), x, 1.6, 0.05, building)
    const face = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 1.4), new THREE.MeshBasicMaterial({ map: boardTex }))
    face.position.set(x, 1.6, 0.085)
    building.add(face)
    mesh(box(2.4, 0.05, 0.1), mat('#94a3b8'), x, 0.83, 0.1, building)
    drawBoard()
  }
  function drawBoard() {
    const g = boardCanvas.getContext('2d')
    g.fillStyle = '#fbfbf9'
    g.fillRect(0, 0, 512, 256)
    g.font = '600 30px ui-rounded, "Comic Sans MS", system-ui, sans-serif'
    g.fillStyle = '#1e293b'
    g.fillText('Today', 24, 44)
    const c = view?.counts ?? { running: 0, waiting: 0, done: 0, failed: 0 }
    const asks = view?.agents.filter(isAsking).length ?? 0
    const rows = [['needs you', asks, '#ea580c'], ['running', c.running, '#16a34a'], ['waiting', c.waiting, '#b45309'], ['done', c.done, '#7c3aed'], ['failed', c.failed, '#dc2626']]
    const most = Math.max(1, ...rows.map(r => r[1]))
    g.font = '500 21px ui-rounded, "Comic Sans MS", system-ui, sans-serif'
    rows.forEach(([name, n, colour], i) => {
      const y = 82 + i * 34
      g.fillStyle = '#334155'
      g.fillText(name, 24, y)
      g.fillStyle = colour
      g.fillRect(150, y - 16, Math.max(4, (n / most) * 250), 18)
      g.fillStyle = '#1e293b'
      g.fillText(String(n), 410, y)
    })
    g.font = '500 18px ui-monospace, Menlo, monospace'
    g.fillStyle = '#64748b'
    g.fillText(`≈${fmt(view?.totals.weighted ?? 0)} weighted tokens`, 24, 245)
    boardTex.needsUpdate = true
  }

  // A wall clock beside the whiteboard, keeping real time.
  const clockHands = { hour: null, minute: null }
  function wallClock(W) {
    const g = new THREE.Group()
    g.position.set(W - 4.45, 1.85, 0.06)
    const disc = mesh(geo('clock', () => new THREE.CylinderGeometry(0.36, 0.36, 0.05, 32)), mat('#f8fafc'), 0, 0, 0, g)
    disc.rotation.x = Math.PI / 2
    const rim = mesh(geo('clockRim', () => new THREE.TorusGeometry(0.37, 0.03, 8, 32)), mat(pal.frame), 0, 0, 0.02, g)
    rim.castShadow = false
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * Math.PI * 2
      mesh(box(0.025, i % 3 ? 0.04 : 0.07, 0.01), mat('#334155'), Math.sin(a) * 0.29, Math.cos(a) * 0.29, 0.03, g).rotation.z = -a
    }
    const hand = (len, wid) => {
      const pivot = new THREE.Group()
      pivot.position.z = 0.04
      mesh(box(wid, len, 0.012), mat('#0f172a'), 0, len / 2 - 0.03, 0, pivot)
      g.add(pivot)
      return pivot
    }
    clockHands.hour = hand(0.18, 0.035)
    clockHands.minute = hand(0.27, 0.022)
    building.add(g)
  }
  function tickClock() {
    if (!clockHands.hour) return
    const d = new Date()
    const m = d.getMinutes() + d.getSeconds() / 60
    clockHands.minute.rotation.z = -(m / 60) * Math.PI * 2
    clockHands.hour.rotation.z = -(((d.getHours() % 12) + m / 60) / 12) * Math.PI * 2
  }

  // ---- desks and people ----------------------------------------------------

  // What a working agent's monitor shows: its tool in a coloured bar, lines of work
  // under it. Off when it is not at its desk working.
  const TOOL_HUE = { Read: '#38bdf8', Grep: '#a78bfa', Glob: '#a78bfa', Edit: '#34d399', Write: '#34d399', Bash: '#fbbf24', WebFetch: '#fb923c', Agent: '#f472b6' }
  function drawScreen(actor, tool) {
    const key = tool ?? 'off'
    if (actor.screenKey === key) return
    actor.screenKey = key
    const d = actor.desk
    if (!tool) {
      d.screen.material = mat(pal.screenOff)
      return
    }
    const g = d.screenCanvas.getContext('2d')
    g.fillStyle = '#0f172a'
    g.fillRect(0, 0, 128, 72)
    g.fillStyle = TOOL_HUE[tool] ?? '#94a3b8'
    g.fillRect(0, 0, 128, 16)
    g.fillStyle = '#0f172a'
    g.font = 'bold 12px ui-monospace, Menlo, monospace'
    g.fillText(tool, 5, 12)
    const n = hash(actor.agent.id + key)
    for (let i = 0; i < 6; i += 1) {
      g.fillStyle = i % 3 === 0 ? (TOOL_HUE[tool] ?? '#94a3b8') : '#64748b'
      g.fillRect(6 + ((n >>> i) % 3) * 8, 22 + i * 8, 24 + ((n >>> (i * 3)) % 72), 4)
    }
    d.screenTex.needsUpdate = true
    d.screen.material = d.screenMat
  }

  function makeDesk(a, isBoss) {
    const g = new THREE.Group()
    const w = isBoss ? 2.2 : 1.5
    const d = isBoss ? 1.0 : 0.75
    mesh(box(w, 0.06, d), mat(pal.desk), 0, 0.75, 0, g)
    // A modesty panel on the side away from the chair, so the desk reads as a desk.
    mesh(box(w - 0.1, 0.55, 0.04), mat(pal.desk), 0, 0.42, -d / 2 + 0.06, g)
    for (const sx of [-1, 1]) mesh(box(0.06, 0.72, d - 0.05), mat(pal.leg), sx * (w / 2 - 0.05), 0.36, 0, g)
    // The monitor faces the chair; its screen lights while its owner works.
    mesh(box(0.12, 0.2, 0.1), mat(pal.monitor), 0.25, 0.88, -0.15, g)
    mesh(box(0.7, 0.42, 0.05), mat(pal.monitor), 0.25, 1.15, -0.2, g)
    const screenCanvas = document.createElement('canvas')
    screenCanvas.width = 128
    screenCanvas.height = 72
    const screenTex = new THREE.CanvasTexture(screenCanvas)
    screenTex.encoding = THREE.sRGBEncoding
    const screenMat = new THREE.MeshBasicMaterial({ map: screenTex })
    const screen = mesh(geo('screen', () => new THREE.PlaneGeometry(0.64, 0.36)), mat(pal.screenOff), 0.25, 1.15, -0.172, g)
    // A keyboard, a mug and a lamp.
    mesh(box(0.46, 0.02, 0.15), mat(pal.monitor), 0.25, 0.79, 0.12, g)
    mesh(geo('mug', () => new THREE.CylinderGeometry(0.045, 0.04, 0.1, 12)), mat(SHIRTS[hash(a.id) % SHIRTS.length]), w / 2 - 0.3, 0.83, 0.15, g)
    mesh(geo('lampArm', () => new THREE.CylinderGeometry(0.015, 0.015, 0.42, 6)), mat(pal.leg), w / 2 - 0.15, 0.99, -0.25, g)
    mesh(geo('lampHead', () => new THREE.ConeGeometry(0.09, 0.12, 14)), mat('#fde68a', { emissive: '#fcd34d', emissiveIntensity: pal.isDark ? 0.9 : 0.4 }), w / 2 - 0.15, 1.2, -0.2, g)
    // The chair, on the near side.
    const chair = new THREE.Group()
    mesh(box(0.5, 0.08, 0.5), mat(pal.chair), 0, 0.48, 0, chair)
    mesh(box(0.5, 0.6, 0.08), mat(isBoss ? pal.violet : pal.chair), 0, 0.82, 0.25, chair)
    mesh(geo('pole', () => new THREE.CylinderGeometry(0.03, 0.03, 0.44, 8)), mat(pal.leg), 0, 0.22, 0, chair)
    mesh(geo('base', () => new THREE.CylinderGeometry(0.25, 0.25, 0.04, 12)), mat(pal.leg), 0, 0.02, 0, chair)
    chair.position.z = 0.85
    g.add(chair)
    // The cost: a stack of paper. On the boss's desk, a second stack: reports in.
    const papers = new THREE.Group()
    papers.position.set(-w / 2 + 0.3, 0.78, -0.05)
    g.add(papers)
    const tray = new THREE.Group()
    tray.position.set(-w / 2 + 0.75, 0.78, 0.05)
    g.add(tray)
    return { g, screen, screenCanvas, screenTex, screenMat, papers, tray, chair }
  }

  // A person, jointed like one: hips and knees, shoulders and elbows, a neck, hands
  // and shoes. Every limb is a pivot group, so a pose is a few angles. The boss wears
  // a dark suit, white shirt and a tie; the rest wear their team's colour.
  function makePerson(a) {
    const g = new THREE.Group()
    const t = hash(a.type)
    const p = hash(a.id)
    const isMain = a.id === 'main'
    const suit = pal.isDark ? '#262c3d' : '#2c3446'
    const top = mat(isMain ? suit : SHIRTS[t % SHIRTS.length], { roughness: 0.9 })
    const skin = mat(SKINS[p % SKINS.length], { roughness: 0.6 })
    const hairM = mat(HAIRS[(p >>> 4) % HAIRS.length], { roughness: 0.7 })
    const trousers = mat(isMain ? suit : pal.trousers, { roughness: 0.9 })
    const shoe = mat(isMain ? '#0d0f14' : '#2a2320', { roughness: 0.35, metalness: 0.1 })
    const cap = (r, len) => geo(`cap${r},${len}`, () => new THREE.CapsuleGeometry(r, len, 4, 10).translate(0, -len / 2 - r * 0.4, 0))
    const ball = r => geo(`ball${r}`, () => new THREE.SphereGeometry(r, 14, 10))

    // Legs: a hip pivot, the thigh, a knee pivot, the shin and a shoe.
    const legs = []
    const knees = []
    for (const x of [-0.1, 0.1]) {
      const hip = new THREE.Group()
      hip.position.set(x, 0.92, 0)
      g.add(hip)
      mesh(cap(0.08, 0.3), trousers, 0, 0, 0, hip)
      const knee = new THREE.Group()
      knee.position.y = -0.44
      hip.add(knee)
      mesh(cap(0.066, 0.3), trousers, 0, 0, 0, knee)
      mesh(box(0.12, 0.08, 0.25), shoe, 0, -0.43, 0.05, knee)
      legs.push(hip)
      knees.push(knee)
    }
    mesh(box(0.36, 0.18, 0.21), trousers, 0, 0.95, 0, g)
    // The torso, a little flat front to back, and the neck.
    const torso = mesh(geo('torso2', () => new THREE.CapsuleGeometry(0.19, 0.3, 4, 14)), top, 0, 1.22, 0, g)
    torso.scale.set(1.05, 1, 0.74)
    mesh(geo('neck', () => new THREE.CylinderGeometry(0.06, 0.07, 0.12, 10)), skin, 0, 1.55, 0, g)
    if (isMain) {
      // Shirt and tie down the front of the jacket, and the lapels either side.
      mesh(box(0.13, 0.3, 0.02), mat('#f4f5f7'), 0, 1.33, 0.135, g)
      mesh(box(0.045, 0.27, 0.025), mat(pal.violet, { roughness: 0.5 }), 0, 1.3, 0.148, g)
      mesh(box(0.06, 0.06, 0.03), mat(pal.violet, { roughness: 0.5 }), 0, 1.45, 0.148, g)
      for (const sx of [-1, 1]) {
        const lapel = mesh(box(0.07, 0.3, 0.02), mat(pal.isDark ? '#1b2030' : '#222a3a'), sx * 0.085, 1.33, 0.142, g)
        lapel.rotation.z = sx * 0.28
      }
      mesh(box(0.05, 0.05, 0.02), mat('#f4f5f7'), 0.12, 1.33, 0.14, g).rotation.z = 0.3
    }
    // Arms: a shoulder pivot, the upper arm, an elbow pivot, the forearm and a hand.
    const arms = []
    const elbows = []
    for (const x of [-0.27, 0.27]) {
      const shoulder = new THREE.Group()
      shoulder.position.set(x, 1.43, 0)
      g.add(shoulder)
      mesh(cap(0.058, 0.2), top, 0, 0, 0, shoulder)
      const elbow = new THREE.Group()
      elbow.position.y = -0.29
      shoulder.add(elbow)
      mesh(cap(0.05, 0.19), top, 0, 0, 0, elbow)
      if (isMain) mesh(geo('cuff', () => new THREE.CylinderGeometry(0.052, 0.052, 0.04, 10)), mat('#f4f5f7'), 0, -0.25, 0, elbow)
      mesh(ball(0.052), skin, 0, -0.29, 0, elbow)
      arms.push(shoulder)
      elbows.push(elbow)
    }
    // The head: a face with eyes, brows, a nose and ears, and one of a few haircuts.
    const head = new THREE.Group()
    head.position.y = 1.74
    g.add(head)
    mesh(ball(0.16), skin, 0, 0, 0, head).scale.set(0.95, 1.1, 1)
    for (const x of [-0.055, 0.055]) {
      mesh(ball(0.021), mat('#1a1a1f'), x, 0.02, 0.145, head)
      mesh(box(0.06, 0.013, 0.012), hairM, x, 0.075, 0.148, head)
    }
    mesh(ball(0.026), skin, 0, -0.02, 0.162, head)
    for (const x of [-0.152, 0.152]) mesh(ball(0.034), skin, x, 0, 0, head).scale.set(0.5, 1, 0.8)
    mesh(box(0.06, 0.012, 0.01), mat('#9a4f4f'), 0, -0.075, 0.148, head)
    const style = (p >>> 9) % 4
    mesh(geo('hairCap', () => new THREE.SphereGeometry(0.168, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2.05)), hairM, 0, 0.03, -0.012, head).scale.set(1, style === 3 ? 0.8 : 1.05, 1.02)
    if (style === 1) mesh(box(0.3, 0.3, 0.08), hairM, 0, -0.06, -0.12, head) // long, to the shoulders
    if (style === 2) mesh(ball(0.075), hairM, 0, 0.1, -0.16, head) // a bun
    if (style === 0) mesh(box(0.26, 0.06, 0.08), hairM, 0, 0.11, 0.1, head).rotation.x = 0.4 // a fringe
    // The paper it carries: its brief going in, its report coming back.
    const paper = mesh(box(0.24, 0.02, 0.3), mat(pal.paper), 0, 1.05, 0.38, g)
    paper.rotation.x = -0.35
    paper.visible = false
    return { g, legs, knees, arms, elbows, head, paper }
  }

  function rebuildActor(actor) {
    dropActor(actor)
    const a = actor.agent
    const isBoss = a.id === 'main'
    actor.desk = makeDesk(a, isBoss)
    actor.person = makePerson(a)
    furniture.add(actor.desk.g)
    people.add(actor.person.g)
    actor.tag = h('div', `tag${isBoss ? ' boss' : ''}`)
    actor.tagName = h('div', 'n')
    actor.tagDetail = h('div', 'd')
    // How full the context window is, as a thin bar under the name.
    actor.tagCtx = h('div', 'ctx')
    actor.tagCtxFill = h('i')
    actor.tagCtx.append(actor.tagCtxFill)
    actor.tag.append(actor.tagName, actor.tagDetail, actor.tagCtx)
    // A pulsing orange ring on the floor while it waits on the person.
    actor.alert = new THREE.Mesh(alertGeo, new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.9, depthWrite: false }))
    actor.alert.rotation.x = -Math.PI / 2
    actor.alert.visible = false
    people.add(actor.alert)
    actor.bubble = h('div', 'bubble')
    labels.append(actor.tag, actor.bubble)
    actor.papersShown = -1
    actor.trayShown = -1
    actor.screenKey = null
    actor.bubbleKey = null
    actor.placed = false
  }

  function dropActor(actor) {
    if (actor.desk) furniture.remove(actor.desk.g)
    if (actor.person) people.remove(actor.person.g)
    if (actor.alert) {
      people.remove(actor.alert)
      actor.alert.material.dispose()
    }
    actor.tag?.remove()
    actor.bubble?.remove()
  }

  function stack(group, n, isLit, topColor) {
    group.clear()
    for (let i = 0; i < n; i += 1) {
      const sheet = mesh(box(0.3, 0.03, 0.22), mat(i === n - 1 && isLit ? topColor : pal.paper), 0, 0.015 + i * 0.035, 0, group)
      sheet.rotation.y = ((i * 37) % 9) * 0.03 - 0.12
    }
  }

  function syncSigns() {
    const keep = new Set(plan.rooms.map(r => r.id))
    for (const [id, s] of signs) {
      if (keep.has(id)) continue
      s.remove()
      signs.delete(id)
    }
    for (const r of plan.rooms) {
      let s = signs.get(r.id)
      if (!s) {
        s = h('div', 'sign')
        labels.prepend(s)
        signs.set(r.id, s)
      }
      s.className = `sign${r.kind === 'boss' ? ' boss' : ''}`
      s.textContent = r.name
    }
  }

  // ---- walking -------------------------------------------------------------

  // A walk from one place to another along the building's own paths: to the aisle,
  // through the door, along the corridor, up or down the hallway, and in through the
  // other room's door. Nobody walks through a wall.
  function route(A, B) {
    // A desk in a back row is reached by the lane beside it, past the rows in front.
    const a = A.lane ?? A.x
    const b = B.lane ?? B.x
    const pts = [[A.x, A.z], [a, A.z], [a, A.room.aisle]]
    if (A.room !== B.room) {
      pts.push([A.room.door, A.room.aisle], [A.room.door, A.room.corr])
      if (A.room.row !== B.room.row) pts.push([HALL / 2, A.room.corr], [HALL / 2, B.room.corr])
      pts.push([B.room.door, B.room.corr], [B.room.door, B.room.aisle])
    }
    pts.push([b, B.room.aisle], [b, B.z], [B.x, B.z])
    return pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-6)
  }

  function along(pts, d) {
    for (let i = 1; i < pts.length; i += 1) {
      const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
      if (d <= seg || i === pts.length - 1) {
        const t = seg === 0 ? 1 : Math.max(0, Math.min(1, d / seg))
        return { x: pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, z: pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t, dx: pts[i][0] - pts[i - 1][0], dz: pts[i][1] - pts[i - 1][1] }
      }
      d -= seg
    }
    const last = pts[pts.length - 1]
    return { x: last[0], z: last[1], dx: 0, dz: 1 }
  }

  // One step of an errand. Progress is a distance along the route, and the route is
  // re-read every frame, so a re-layout moves the walker with the building.
  function walk(actor, dt, now) {
    const leg = actor.legs[0]
    if (!leg) return null
    const from = leg.from()
    const to = leg.to()
    if (!from || !to) {
      actor.legs.shift()
      return null
    }
    const pts = leg.direct ? [[from.x, from.z], [to.x, to.z]] : route(from, to)
    let len = 0
    for (let i = 1; i < pts.length; i += 1) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
    // On an errand nobody keeps the boss waiting; a break is taken at a stroll. Called
    // back to work mid-break, the agent heads straight back.
    if (!CARRY.has(leg.kind) && leg.kind !== 'home' && isActive(actor.agent)) leg.hold = 0
    const isErrand = CARRY.has(leg.kind) || leg.kind === 'home'
    const speed = calm.matches ? Infinity : isErrand ? Math.max(WALK, len / LEG_S) : isActive(actor.agent) ? WALK : STROLL
    leg.d = Math.min(len, (leg.d ?? 0) + speed * dt)
    const at = along(pts, leg.d)
    const moving = leg.d < len
    if (!moving) {
      leg.arrivedAt ??= now
      if (now - leg.arrivedAt >= leg.hold) {
        actor.legs.shift()
        if (leg.deliver) deliver(leg.deliver)
      }
    }
    const face = !moving && to.face ? Math.atan2(to.face[0] - at.x, to.face[1] - at.z) : Math.atan2(at.dx, at.dz)
    return { x: at.x, z: at.z, moving, face, kind: leg.kind }
  }

  // Name tags never pile up: bubbles keep their place, then tags in order of need (the
  // agent asking you, then working, waiting, the rest; front rows before back), and a
  // tag that would cover one already placed shrinks to its name.
  function declutter() {
    const placed = []
    const hits = b => placed.some(p => b.x < p.x + p.w && p.x < b.x + b.w && b.y < p.y + p.h && p.y < b.y + b.h)
    const list = [...actors.values()].filter(a => a.tagAt)
    for (const a of list) {
      if (a.bubble.hidden || !a.headAt) continue
      const w = a.bubble.offsetWidth
      const hgt = a.bubble.offsetHeight + 5
      placed.push({ x: a.headAt[0] - w / 2, y: a.headAt[1] - hgt, w, h: hgt })
    }
    list.sort((p, q) => p.rank - q.rank || q.tagAt[1] - p.tagAt[1])
    for (const a of list) {
      const w = a.tag.offsetWidth
      const b = { x: a.tagAt[0] - w / 2, y: a.tagAt[1], w, h: a.tag.offsetHeight }
      const tuck = hits(b)
      a.tag.classList.toggle('tucked', tuck)
      placed.push(tuck ? { ...b, h: 18 } : b)
    }
  }

  function deliver(to) {
    inboxCount.set(to, (inboxCount.get(to) ?? 0) + 1)
  }

  // ---- per frame -----------------------------------------------------------

  const tmp = new THREE.Vector3()
  function toScreen(x, y, z) {
    tmp.set(x, y, z).project(camera)
    return [((tmp.x + 1) / 2) * innerWidth, ((1 - tmp.y) / 2) * innerHeight]
  }

  // Needs you: a tool call of this agent's waits on the person's yes or no.
  const isAsking = a => Boolean(a.asking) && !isReported(a) && a.shown !== 'stopped'
  // The context window an agent's model has: a 1M model says so in its id.
  const windowOf = a => (/\b1m\b|\[1m\]/i.test(a.model ?? '') ? 1_000_000 : 200_000)

  function stateOf(a, wall) {
    if (isAsking(a)) return { cls: 'asking', icon: 'bell', text: `needs you · ${short(a.asking.replace(/^mcp__/, ''), 12)}` }
    if (a.shown === 'running' && wall - a.lastAt > STALL_MS) return { cls: 'quiet', icon: 'clock', text: `quiet ${ago(wall - a.lastAt)}` }
    if (a.shown === 'running') return { cls: 'running', icon: iconFor(a.tool), text: a.tool ? short(a.tool.replace(/^mcp__/, ''), 14) : 'thinking' }
    return (
      {
        waiting: { cls: 'waiting', icon: 'wait', text: 'waiting' },
        done: { cls: 'done', icon: 'done', text: 'done' },
        failed: { cls: 'failed', icon: 'fail', text: 'failed' },
        stopped: { cls: '', icon: 'stop', text: 'stopped' },
      }[a.shown] ?? null
    )
  }

  function animate(actor, dt, now, wall) {
    const a = actor.agent
    const seat = plan.seats.get(a.id)
    if (!seat) return
    const { desk, person } = actor
    // The desk glides to a new place on a re-layout; its owner goes with it.
    const k = actor.placed ? Math.min(1, dt * 10) : 1
    actor.placed = true
    desk.g.position.x += (seat.x - desk.g.position.x) * k
    desk.g.position.z += (seat.deskZ - desk.g.position.z) * k
    desk.g.rotation.y = seat.facing === 0 ? Math.PI : 0
    const isStalled = a.shown === 'running' && wall - a.lastAt > STALL_MS
    const isWorking = a.shown === 'running' && !isStalled
    maybeBreak(actor, now)
    const trip = walk(actor, dt, now)
    const t = now / 1000 + actor.phase

    drawScreen(actor, isWorking && !trip ? (a.tool ?? 'thinking') : null)
    const sheets = blocksFor(a.weight)
    const lit = isActive(a)
    if (actor.papersShown !== sheets * 2 + (lit ? 1 : 0)) {
      stack(desk.papers, sheets, lit, pal.paperLit)
      actor.papersShown = sheets * 2 + (lit ? 1 : 0)
    }
    const reports = Math.min(12, inboxCount.get(a.id) ?? 0)
    if (actor.trayShown !== reports) {
      stack(desk.tray, reports, false, pal.paper)
      actor.trayShown = reports
    }

    const P = person
    const isCarrying = Boolean(trip && CARRY.has(trip.kind))
    P.paper.visible = isCarrying
    const pose = (hips, knees, shoulders, elbows) => {
      P.legs[0].rotation.x = hips[0]
      P.legs[1].rotation.x = hips[1]
      P.knees[0].rotation.x = knees[0]
      P.knees[1].rotation.x = knees[1]
      P.arms[0].rotation.x = shoulders[0]
      P.arms[1].rotation.x = shoulders[1]
      P.elbows[0].rotation.x = elbows[0]
      P.elbows[1].rotation.x = elbows[1]
    }
    if (trip) {
      // On their feet: walking, or standing at a desk, the coffee or a colleague.
      P.g.position.set(trip.x, 0, trip.z)
      P.g.rotation.y = trip.face
      const c = trip.moving ? Math.sin(t * 9) : 0
      // A step: the leg going back bends at the knee; the arms swing against the legs.
      const hips = [c * 0.45, -c * 0.45]
      const knees = [Math.max(0, -c) * 0.7, Math.max(0, c) * 0.7]
      const sip = trip.kind === 'coffee' && !trip.moving ? Math.max(0, Math.sin(t * 1.3)) : 0
      const shoulders = isCarrying ? [-0.45, -0.45] : [-c * 0.4, sip ? -0.35 - sip * 0.25 : c * 0.4]
      const elbows = isCarrying ? [-1.05, -1.05] : [-0.25, sip ? -1.7 - sip * 0.6 : -0.25]
      if (trip.kind === 'chat' && !trip.moving) shoulders[0] = -0.3 + Math.sin(t * 2.4) * 0.15 // talking with a hand
      if (trip.kind === 'pong' && !trip.moving) {
        shoulders[1] = -0.9 + Math.sin(t * 6) * 0.6 // the bat hand swings
        elbows[1] = -0.8
      }
      const isSofa = trip.kind === 'sofa' && !trip.moving
      if (isSofa) pose([-Math.PI / 2, -Math.PI / 2], [Math.PI / 2, Math.PI / 2], [-0.2, -0.2], [-0.9, -0.9])
      else pose(hips, knees, shoulders, elbows)
      P.g.position.y = isSofa ? -0.4 : trip.moving ? Math.abs(Math.cos(t * 9)) * 0.035 : 0
      P.head.rotation.x = sip ? -0.15 * sip : 0
      P.head.rotation.y = trip.kind === 'chat' && !trip.moving ? Math.sin(t * 0.9) * 0.15 : 0
    } else {
      // In the chair: thighs on the seat, shins down, hands on the keyboard while working.
      const chairZ = desk.g.position.z + (seat.chairZ - seat.deskZ)
      P.g.position.set(desk.g.position.x, -0.32, chairZ)
      P.g.rotation.y = seat.facing
      const typing = isWorking ? Math.sin(t * 16) * 0.07 : 0
      const sitHips = [-Math.PI / 2, -Math.PI / 2]
      const sitKnees = [Math.PI / 2, Math.PI / 2]
      if (isAsking(a)) pose(sitHips, sitKnees, [-0.55, -2.9 + Math.sin(t * 5) * 0.12], [-1.05, -0.15]) // a hand up: a question for you
      else if (isWorking) pose(sitHips, sitKnees, [-0.55 + typing, -0.55 - typing], [-1.05, -1.05])
      else if (a.shown === 'waiting') pose(sitHips, sitKnees, [-0.15, -0.6], [-0.5, -1.9]) // chin on a hand
      else pose(sitHips, sitKnees, [-0.2, -0.2], [-0.9, -0.9]) // hands in the lap
      P.head.rotation.x = a.shown === 'waiting' ? -0.2 + Math.sin(t * 1.5) * 0.04 : isWorking ? 0.1 + Math.sin(t * 3) * 0.03 : 0
      P.head.rotation.y = 0
    }

    // Labels: a name tag at the desk, a bubble over whoever is there.
    const tagAt = toScreen(desk.g.position.x, 0, desk.g.position.z + (seat.isBoss ? 0.75 : 1.45))
    const reportsIn = inboxCount.get(a.id) ?? 0
    actor.tagName.textContent = a.id === 'main' ? 'Boss' : short(nameOf(a), 22)
    actor.tagDetail.textContent = `${fmt(a.weight)} tok${a.isBackground ? ' · bg' : ''}${a.isOrphan ? ' · ?' : ''}${reportsIn ? ` · ${reportsIn} report${reportsIn === 1 ? '' : 's'} in` : ''}`
    actor.tag.className = `tag${a.id === 'main' ? ' boss' : ''}${a.shown === 'done' || a.shown === 'stopped' ? ' faded' : ''}${a.shown === 'failed' ? ' failed' : ''}`
    actor.tag.style.transform = `translate(${Math.round(tagAt[0])}px, ${Math.round(tagAt[1])}px) translate(-50%, 0)`
    actor.tagAt = tagAt
    const ctx = a.context > 0 ? Math.min(1, a.context / windowOf(a)) : 0
    const ctxKey = ctx ? Math.round(ctx * 100) : -1
    if (actor.ctxKey !== ctxKey) {
      actor.ctxKey = ctxKey
      actor.tagCtx.hidden = !ctx
      actor.tagCtx.className = `ctx${ctx > 0.85 ? ' hot' : ctx > 0.6 ? ' warm' : ''}`
      actor.tagCtxFill.style.width = `${Math.max(3, ctxKey)}%`
    }
    const asks = isAsking(a)
    actor.alert.visible = asks
    if (asks) {
      actor.alert.position.set(P.g.position.x, 0.07, P.g.position.z)
      actor.alert.scale.setScalar(1 + Math.sin(now / 180) * 0.12)
      actor.alert.material.opacity = 0.55 + Math.sin(now / 180) * 0.35
    }

    const headY = trip ? 2.1 : 1.85
    const headAt = toScreen(P.g.position.x, headY + P.g.position.y, P.g.position.z)
    const s = !trip || trip.kind === 'home' || trip.kind === 'back' || (trip.moving && !CARRY.has(trip.kind))
      ? stateOf(a, wall)
      : trip.kind === 'coffee' ? { cls: 'brief', icon: 'coffee', text: 'coffee' }
      : trip.kind === 'chat' ? { cls: 'brief', icon: 'chat', text: 'chat' }
      : trip.kind === 'stroll' ? { cls: 'brief', icon: 'book', text: 'break' }
      : trip.kind === 'sofa' ? { cls: 'brief', icon: 'coffee', text: 'lounge' }
      : trip.kind === 'pong' ? { cls: 'brief', icon: 'dots', text: 'ping-pong' }
      : { cls: trip.kind === 'report' ? (a.shown === 'failed' ? 'failed' : 'report') : 'brief', icon: trip.kind === 'report' && a.shown === 'failed' ? 'fail' : 'file', text: trip.kind === 'report' ? 'report' : 'brief' }
    const bubbleKey = s ? `${s.cls}|${s.icon}|${s.text}` : ''
    if (actor.bubbleKey !== bubbleKey) {
      actor.bubbleKey = bubbleKey
      actor.bubble.hidden = !s
      if (s) {
        actor.bubble.className = `bubble ${s.cls}`
        actor.bubble.replaceChildren(icon(s.icon), s.text)
      }
    }
    actor.bubble.style.transform = `translate(${Math.round(headAt[0])}px, ${Math.round(headAt[1])}px) translate(-50%, -100%)`
    actor.headAt = headAt
    actor.rank = asks ? 0 : a.shown === 'running' ? 1 : a.shown === 'waiting' ? 2 : a.id === 'main' ? 2 : 3

    // The hit box: the person and the desk together, on screen.
    // While walking it is the person alone, so a walker is picked where they are.
    const feet = toScreen(P.g.position.x, 0, P.g.position.z)
    const pts = trip
      ? [headAt, feet, [feet[0] - 16, feet[1]], [feet[0] + 16, feet[1]]]
      : [headAt, feet, toScreen(desk.g.position.x - 1, 0.8, desk.g.position.z), toScreen(desk.g.position.x + 1, 0.8, desk.g.position.z), [tagAt[0], tagAt[1] + 30]]
    const xs = pts.map(q => q[0])
    const ys = pts.map(q => q[1])
    boxes.push({ id: a.id, x: Math.min(...xs) - 4, y: Math.min(...ys) - 4, w: Math.max(...xs) - Math.min(...xs) + 8, h: Math.max(...ys) - Math.min(...ys) + 8 })
  }

  function fitCamera() {
    const W = plan.W
    const D = plan.D
    const center = new THREE.Vector3(W / 2, 0.8, D / 2)
    const dir = new THREE.Vector3(Math.sin(yaw) * Math.cos(TILT), Math.sin(TILT), Math.cos(yaw) * Math.cos(TILT))
    camera.position.copy(center).addScaledVector(dir, 120)
    camera.up.set(0, 1, 0)
    camera.lookAt(center)
    camera.updateMatrixWorld()
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const x of [0, W]) {
      for (const y of [0, WALL_H]) {
        for (const z of [0, D]) {
          tmp.set(x, y, z).applyMatrix4(camera.matrixWorldInverse)
          minX = Math.min(minX, tmp.x)
          maxX = Math.max(maxX, tmp.x)
          minY = Math.min(minY, tmp.y)
          maxY = Math.max(maxY, tmp.y)
        }
      }
    }
    const top = hud.bar.offsetHeight + 8
    // The replay bar and zoom buttons sit just above the legend, whatever it wraps to.
    const above = `${hud.legend.offsetHeight + 24}px`
    if (replay.bar.style.bottom !== above) {
      replay.bar.style.bottom = above
      el('zoom').style.bottom = above
    }
    const bottom = hud.legend.offsetHeight + 28 + (replay.bar.hidden ? 0 : replay.bar.offsetHeight + 8)
    // An open panel on the right takes its width out of the stage.
    const side = !panel.hidden && innerWidth > 560 ? panel.offsetWidth : 0
    const avail = innerWidth - side
    const roomW = avail - 24
    const roomH = Math.max(100, innerHeight - top - bottom)
    const base = Math.min(roomW / (maxX - minX), roomH / (maxY - minY))
    const scale = base * zoom
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    lastFit = { base, cx, cy, avail, mid: top + roomH / 2, w: maxX - minX, h: maxY - minY }
    clampPan()
    camera.left = cx + pan[0] - avail / 2 / scale
    camera.right = camera.left + innerWidth / scale
    camera.top = cy + pan[1] + (top + roomH / 2) / scale
    camera.bottom = camera.top - innerHeight / scale
    camera.updateProjectionMatrix()
  }

  let previous = performance.now()

  // One clock for everything: errands are stamped with performance.now(), so the frame
  // reads the same clock rather than the timestamp rAF hands in.
  function frame() {
    const now = performance.now()
    const dt = Math.min(0.1, (now - previous) / 1000)
    previous = now
    if (isDemo) {
      const next = Demo.at(Date.now())
      if (!latest || next.updatedAt !== latest.updatedAt) source(next)
    }
    if (renderer) {
      const size = renderer.getSize(new THREE.Vector2())
      if (size.x !== innerWidth || size.y !== innerHeight) renderer.setSize(innerWidth, innerHeight, false)
      renderer.setClearColor(pal.bg, 0)
    }
    if (builtKey !== plan.key) build()
    fitCamera()
    if (focusId) flyToFocus()
    boxes = []
    const wall = Date.now()
    for (const actor of actors.values()) animate(actor, dt, now, wall)
    declutter()
    tickClock()
    for (const r of plan.rooms) {
      const s = signs.get(r.id)
      if (!s) continue
      // Zoomed in, a team's sign on its wall reads by itself: the floating one goes.
      s.hidden = r.kind !== 'boss' && zoom >= 1.6
      const at = toScreen(r.x + r.w / 2, r.kind === 'boss' ? 2.45 : PART_H + 0.25, r.z + 0.05)
      s.style.transform = `translate(${Math.round(at[0])}px, ${Math.round(at[1])}px) translate(-50%, -100%)`
    }
    const followed = pinned ? actors.get(pinned) : null
    ring.visible = Boolean(followed)
    if (followed) {
      ring.position.set(followed.person.g.position.x, 0.06, followed.person.g.position.z)
      ring.material.color.set(pal.violet)
      ring.scale.setScalar(1 + Math.sin(now / 300) * 0.06)
    }
    if (renderer) renderer.render(scene, camera)
    // Hover is re-judged every frame, so a desk that glides under a still pointer counts.
    if (pointer && !drag) hovered = hitAt(...pointer)
    updateTip()
    renderPanel()
    requestAnimationFrame(frame)
  }

  // ---- HUD, tooltip, summary -----------------------------------------------

  // ---- sound: a chime when an agent needs you ------------------------------

  const SOUND_KEY = 'basivo-world-sound'
  let isSoundOn = localStorage.getItem(SOUND_KEY) !== 'off'
  let audio = null
  let askedBefore = new Set()
  function markSound() {
    el('sound').setAttribute('aria-pressed', String(isSoundOn))
    el('sound').setAttribute('aria-label', isSoundOn ? 'Mute the needs-you chime' : 'Turn on the needs-you chime')
  }
  // Browsers let a page make sound only after a click or key, so the chime wakes then.
  const wake = () => {
    audio ??= new (window.AudioContext || window.webkitAudioContext)()
    if (audio.state === 'suspended') void audio.resume()
  }
  addEventListener('pointerdown', wake, { once: true })
  addEventListener('keydown', wake, { once: true })
  function chime() {
    if (!isSoundOn || !audio || audio.state !== 'running' || isDemo) return
    const t = audio.currentTime
    for (const [i, f] of [880, 1320].entries()) {
      const o = audio.createOscillator()
      const g = audio.createGain()
      o.frequency.value = f
      g.gain.setValueAtTime(0.0001, t + i * 0.16)
      g.gain.exponentialRampToValueAtTime(0.12, t + i * 0.16 + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.16 + 0.5)
      o.connect(g).connect(audio.destination)
      o.start(t + i * 0.16)
      o.stop(t + i * 0.16 + 0.55)
    }
  }
  el('sound').addEventListener('click', () => {
    isSoundOn = !isSoundOn
    localStorage.setItem(SOUND_KEY, isSoundOn ? 'on' : 'off')
    markSound()
    wake()
    chime()
  })
  markSound()

  function renderHud() {
    if (!view) return
    const c = view.counts
    const helpers = c.all - 1
    const asking = view.agents.filter(isAsking)
    const parts = [`${helpers} helper${helpers === 1 ? '' : 's'}`, `${c.running} running`, `${c.waiting} waiting`]
    if (asking.length) parts.unshift(`${asking.length} need${asking.length === 1 ? 's' : ''} you`)
    const title = asking.length ? `(${asking.length}) needs you · basivo world` : 'basivo world'
    if (document.title !== title) document.title = title
    // A soft chime when someone new raises a hand, only for live data, never in a replay.
    const askIds = new Set(asking.map(a => a.id))
    if (replayAt === null && [...askIds].some(id => !askedBefore.has(id))) chime()
    askedBefore = askIds
    if (c.done) parts.push(`${c.done} done`)
    if (c.failed) parts.push(`${c.failed} failed`)
    if (c.maxDepth > 1) parts.push(`depth ${c.maxDepth}`)
    parts.push(`≈${fmt(view.totals.weighted)} weighted tokens`)
    const text = parts.join(' · ')
    if (hud.stats.dataset.text !== text) {
      hud.stats.dataset.text = text
      drawBoard()
      hud.stats.replaceChildren(
        ...parts.map(p => {
          const [num, ...rest] = p.split(' ')
          const chip = h('span', / you$/.test(p) ? 'stat ask' : 'stat')
          chip.append(h('b', '', num), rest.join(' '))
          return chip
        }),
      )
    }
    hud.empty.hidden = helpers > 0
    const said = view.agents
      .filter(a => a.id !== 'main')
      .map(a => `${a.label || a.type} ${a.shown === 'running' ? `running ${a.tool ?? ''}`.trim() : a.shown}`)
      .join('. ')
    const sentence = helpers === 0 ? 'No helpers yet.' : `${parts.join(', ')}. ${said}.`
    if (hud.summary.textContent !== sentence) hud.summary.textContent = sentence
  }

  function renderStatus() {
    const s = hud.status
    s.dataset.mode = mode
    if (replayAt !== null && history[replayAt]) s.textContent = `Replay · ${clockOf(history[replayAt].updatedAt)}`
    else if (mode === 'demo') s.textContent = 'Demo · sample data, not a live session'
    else if (mode === 'connecting') s.textContent = 'Waiting for Claude Code · run /world in your session'
    else if (mode === 'lost') s.textContent = 'Lost the session’s state file'
    else if (view) {
      const quiet = Date.now() - view.updatedAt
      const isBusy = view.agents.some(isActive)
      s.textContent = isBusy && quiet > QUIET_MS ? `Live · no events for ${ago(quiet)}` : `Live · updated ${ago(quiet)} ago`
    }
  }

  function updateTip() {
    const id = hovered && hovered !== pinned ? hovered : null
    const actor = id ? actors.get(id) : null
    const b = id ? boxes.find(x => x.id === id) : null
    if (!actor || !b) {
      tip.hidden = true
      return
    }
    const a = actor.agent
    const parent = a.parentId ? view?.agents.find(p => p.id === a.parentId) : null
    const wall = Date.now()
    const isStalled = a.shown === 'running' && wall - a.lastAt > STALL_MS
    const rows = [
      ['', a.id === 'main' ? 'Boss · main session' : a.label || a.type],
      ['', a.type],
      [
        'state',
        `${a.shown}${isStalled ? ` · quiet ${ago(wall - a.lastAt)}` : ''}${a.shown === 'waiting' ? ' on a helper' : ''}${a.isBackground ? ' · background' : ''}`,
      ],
      ['doing', a.shown === 'running' ? (a.tool ?? 'thinking') : '—'],
      ['room', plan.seats.get(a.id)?.room.name ?? '—'],
      ['model', a.model ?? '—'],
      ['context', a.context > 0 ? `${fmt(a.context)} of ${fmt(windowOf(a))} (${Math.round((a.context / windowOf(a)) * 100)}%)` : '—'],
      ['reports to', a.isOrphan ? 'not seen' : parent ? nameOf(parent) : '—'],
      ['reports in', String(inboxCount.get(a.id) ?? 0)],
      ['tools', String(a.toolCalls)],
      ['tokens', `${fmt(a.tokens.input)} in · ${fmt(a.tokens.output)} out`],
      ['cache', `${fmt(a.tokens.cacheRead)} read · ${fmt(a.tokens.cacheWrite)} written`],
      ['weighted', fmt(a.weight)],
      ['for', ago((a.endedAt ?? wall) - a.startedAt)],
    ]
    const key = rows.map(r => r[1]).join('|')
    if (tip.dataset.key !== key) {
      tip.dataset.key = key
      // textContent only: labels come from the session and are never parsed as HTML.
      tip.replaceChildren(
        ...rows.map(([k, v], i) => {
          const row = h('div', i === 0 ? 'tip-title' : i === 1 ? 'tip-label' : 'tip-row')
          if (k) row.append(h('span', '', k))
          row.append(h('span', '', v))
          return row
        }),
      )
    }
    tip.hidden = false
    const w = tip.offsetWidth
    const left = b.x + b.w + w + 12 > innerWidth ? b.x - w - 8 : b.x + b.w + 8
    tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, left))}px`
    tip.style.top = `${Math.max(8, Math.min(innerHeight - tip.offsetHeight - 8, b.y))}px`
  }

  // ---- the detail panel ----------------------------------------------------

  // Click anyone: a panel on the right follows them, with what they are running now,
  // their last few tool calls, their manager and helpers, and what they have cost.
  function follow(id) {
    pinned = id && actors.has(id) ? id : null
    panel.hidden = !pinned
    document.body.classList.toggle('panel-open', Boolean(pinned))
    panel.dataset.key = ''
  }

  function nowLine(a, wall) {
    if (isAsking(a)) return { icon: 'bell', head: `Needs you: may it run ${a.asking.replace(/^mcp__/, '')}?`, sub: a.what ?? 'Answer the permission prompt in your Claude Code session.', isCode: Boolean(a.what) }
    if (a.shown === 'running' && wall - a.lastAt > STALL_MS) return { icon: 'clock', head: `Quiet for ${ago(wall - a.lastAt)}`, sub: 'One long request, most likely: thinking, not stuck.' }
    if (a.shown === 'running') return a.tool ? { icon: iconFor(a.tool), head: a.tool.replace(/^mcp__/, ''), sub: a.what ?? '', isCode: true } : { icon: 'think', head: 'Thinking', sub: 'Between tool calls: the model is writing.' }
    const kids = view?.agents.filter(k => k.parentId === a.id && isActive(k) && !k.isBackground) ?? []
    if (a.shown === 'waiting') return { icon: 'wait', head: `Waiting on ${kids.length || 'a'} helper${kids.length === 1 ? '' : 's'}`, sub: kids.map(nameOf).join(', ') }
    if (a.shown === 'done') return { icon: 'done', head: 'Done', sub: 'Its report is handed in.' }
    if (a.shown === 'failed') return { icon: 'fail', head: 'Failed', sub: 'It handed in what it had.' }
    if (a.shown === 'stopped') return { icon: 'stop', head: 'Stopped', sub: '' }
    return { icon: 'coffee', head: 'Idle', sub: a.id === 'main' ? 'Waiting for your next prompt.' : '' }
  }

  function renderPanel() {
    const actor = pinned ? actors.get(pinned) : null
    if (!actor) {
      if (!panel.hidden) follow(null)
      return
    }
    const a = actor.agent
    const wall = Date.now()
    const parent = a.parentId && !a.isOrphan ? view?.agents.find(p => p.id === a.parentId) : null
    const kids = view?.agents.filter(k => k.parentId === a.id) ?? []
    const now = nowLine(a, wall)
    const away = actor.legs[0]?.kind
    const data = {
      name: a.id === 'main' ? 'Boss' : nameOf(a),
      type: a.id === 'main' ? 'main session' : a.type,
      shown: a.shown,
      model: a.model ?? '—',
      since: [a.startedAt, a.endedAt],
      now,
      away: away === 'coffee' ? 'at the coffee corner' : away === 'chat' ? 'talking to a colleague' : away === 'stroll' ? 'stretching their legs' : away === 'brief' ? 'taking the brief' : away === 'report' ? 'handing in the report' : '',
      task: a.id === 'main' ? '' : a.label,
      parent: parent ? [parent.id, nameOf(parent), parent.shown] : a.isOrphan ? ['', 'not seen', ''] : null,
      kids: kids.map(k => [k.id, nameOf(k), k.shown]),
      cost: [fmt(a.tokens.input), fmt(a.tokens.output), fmt(a.tokens.cacheRead), fmt(a.tokens.cacheWrite), fmt(a.weight), String(a.toolCalls)],
      room: plan.seats.get(a.id)?.room.name ?? '—',
    }
    // Rebuilt only when what it says changes, never just because a second passed, so a
    // click inside it is never lost to a rebuild. The times tick in place.
    const key = JSON.stringify(data)
    if (panel.dataset.key !== key) {
      panel.dataset.key = key
      buildPanel(data)
    }
    const box = panelBody.querySelector('.p-feed')
    if (box) renderFeed(box, feedOf(a))
    for (const n of panelBody.querySelectorAll('[data-at]')) {
      const text = n.dataset.end ? ago(Number(n.dataset.end) - Number(n.dataset.at)) : `${ago(wall - Number(n.dataset.at))}${n.dataset.suffix ?? ''}`
      if (n.textContent !== text) n.textContent = text
    }
  }

  const ticking = (cls, at, end, suffix) => {
    const n = h('span', cls)
    n.dataset.at = String(at)
    if (end) n.dataset.end = String(end)
    if (suffix) n.dataset.suffix = suffix
    return n
  }

  function buildPanel(data) {
    const now = data.now

    // textContent only, all of it: tasks and commands come from the session.
    const sect = (title, ...kids2) => {
      const s2 = h('section', 'p-sec')
      s2.append(h('h3', '', title), ...kids2)
      return s2
    }
    const person = ([id, name, shown]) => {
      const b = h('button', `p-person ${shown}`)
      b.type = 'button'
      if (id) b.dataset.id = id
      else b.disabled = true
      b.append(h('span', 'dot'), h('span', 'nm', name), h('span', 'st', shown))
      return b
    }
    const head = h('header', 'p-head')
    const title = h('div', 'p-title')
    title.append(h('h2', '', data.name), h('div', 'p-sub', `${data.type} · ${data.model} · ${data.room}`))
    const close = h('button', 'p-close')
    close.type = 'button'
    close.dataset.close = '1'
    close.setAttribute('aria-label', 'Close the panel')
    close.append(icon('fail'))
    head.append(title, close)

    const pill = h('div', `p-pill ${data.shown}`)
    pill.append(h('span', 'dot'), `${data.shown} · `, ticking('', data.since[0], data.since[1]))
    const nowBox = h('div', `p-now ${data.shown}`)
    const nowHead = h('div', 'p-now-head')
    nowHead.append(icon(now.icon), now.head)
    nowBox.append(nowHead)
    if (now.sub) nowBox.append(h('div', now.isCode ? 'p-now-sub code' : 'p-now-sub', now.sub))
    if (data.away) nowBox.append(h('div', 'p-away', `Away from the desk: ${data.away}`))

    const parts = [head, pill, sect('Now', nowBox)]
    if (data.task) parts.push(sect('Task', h('p', 'p-task', data.task)))
    // The live activity: filled by renderFeed, line by line, so it never jumps.
    // The feed box outlives a rebuild of the panel around it, lines, scroll and all, so
    // the agent changing tool never throws the reader back to the top. A new agent gets
    // a fresh box.
    let feedBox = panelBody.querySelector('.p-feed')
    if (!feedBox || feedBox._agent !== pinned) {
      feedBox = h('div', 'p-feed')
      feedBox.setAttribute('role', 'log')
      feedBox.setAttribute('aria-live', 'off')
      feedBox.tabIndex = 0
      feedBox._agent = pinned
      feedBox._stick = true
      // Following the newest line is the reader's call: scrolling up stops it, scrolling
      // back to the bottom starts it again.
      feedBox.addEventListener('scroll', () => {
        if (Math.abs(feedBox.scrollTop - (feedBox._autoTop ?? -9)) < 2) return
        feedBox._stick = feedBox.scrollHeight - feedBox.scrollTop - feedBox.clientHeight < 24
      })
    }
    const feedScroll = feedBox.scrollTop
    parts.push(sect('Live activity', feedBox))
    const team = h('div', 'p-team')
    if (data.parent) team.append(h('div', 'p-k', 'Reports to'), person(data.parent))
    if (data.kids.length) team.append(h('div', 'p-k', `Its helpers (${data.kids.length})`), ...data.kids.map(person))
    if (data.parent || data.kids.length) parts.push(sect('Team', team))
    const grid = h('dl', 'p-cost')
    for (const [k, v] of [['input', data.cost[0]], ['output', data.cost[1]], ['cache read', data.cost[2]], ['cache written', data.cost[3]], ['weighted', data.cost[4]], ['tool calls', data.cost[5]]]) {
      grid.append(h('dt', '', k), h('dd', '', v))
    }
    parts.push(sect('Cost', grid))
    // Moving an element in the page loses its scroll position: both are put back.
    const panelScroll = panel.scrollTop
    panelBody.replaceChildren(...parts)
    panel.scrollTop = panelScroll
    setScroll(feedBox, feedBox._stick ? feedBox.scrollHeight : feedScroll)
  }

  // An agent's activity, as Claude Code shows it. A state file from before the feed
  // existed has only the recent tool calls: those are shown, without results.
  function feedOf(a) {
    if (a.feed?.length) return a.feed
    return (a.recent ?? []).map((st, i) => ({ id: `r${i}:${st.at}`, kind: 'tool', tool: st.tool, text: st.what ?? '', at: st.at, live: false }))
  }

  // Lines are kept by id and only their changed words are rewritten, so a thought
  // that streams in grows in place. The box follows the newest line unless you have
  // scrolled up to read an older one.
  function renderFeed(box, items) {
    const nodes = (box._nodes ??= new Map())
    // Sitting at the very bottom means following, whichever event said so first.
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 2) box._stick = true
    const tall = box.scrollHeight
    const keep = new Set()
    items.forEach((it, i) => {
      keep.add(it.id)
      let n = nodes.get(it.id)
      if (!n) {
        n = h('div', `f ${it.kind}`)
        nodes.set(it.id, n)
      }
      const sig = `${it.text}|${it.result ?? ''}|${it.live}|${it.isError}`
      if (n.dataset.sig !== sig) {
        n.dataset.sig = sig
        fillLine(n, it)
      }
      if (box.children[i] !== n) box.insertBefore(n, box.children[i] ?? null)
    })
    for (const [id, n] of nodes) {
      if (keep.has(id)) continue
      n.remove()
      nodes.delete(id)
    }
    if (!items.length && !box.firstChild) box.append(h('p', 'p-none', 'Nothing yet.'))
    else if (items.length) box.querySelector(':scope > .p-none')?.remove()
    // Down to the newest line only when there is something new, and only if following.
    if (box._stick && box.scrollHeight !== tall) setScroll(box, box.scrollHeight)
  }

  // A scroll the page makes itself. Its position is remembered, so the scroll event it
  // raises is not taken for the reader scrolling.
  function setScroll(box, top) {
    if (Math.abs(box.scrollTop - top) < 1) return
    box.scrollTop = top
    box._autoTop = box.scrollTop
  }

  // One line, in Claude Code's own marks: > the prompt, ✻ a thought, ⏺ a tool call or
  // what the agent wrote, and ⎿ a tool's result under its call.
  function fillLine(n, it) {
    n.className = `f ${it.kind}${it.live ? ' live' : ''}${it.isError ? ' error' : ''}`
    const mark = { prompt: '>', thinking: '✻', text: '⏺', tool: '⏺' }[it.kind] ?? '·'
    const top = h('div', 'f-top')
    top.append(h('span', 'f-mark', mark))
    if (it.kind === 'tool') {
      const call = h('span', 'f-call')
      call.append(h('b', '', (it.tool ?? '').replace(/^mcp__/, '')), it.text ? `(${it.text})` : '')
      top.append(call)
    } else if (it.kind === 'thinking') {
      top.append(h('span', 'f-label', it.live ? 'Thinking…' : 'Thought'))
    } else {
      top.append(h('span', 'f-body', it.text))
    }
    const parts = [top]
    if (it.kind === 'thinking' && it.text) parts.push(h('div', 'f-thought', it.text))
    if (it.kind === 'tool') {
      const res = h('div', 'f-result')
      res.append(h('span', 'f-elbow', '⎿'), h('span', 'f-out', it.live ? 'Running…' : it.result || (it.isError ? 'Failed' : '(no output)')))
      parts.push(res)
    }
    n.replaceChildren(...parts)
  }

  // One listener for the panel: its content is rebuilt as the agent changes.
  panel.addEventListener('click', e => {
    if (e.target.closest('[data-close]')) return follow(null)
    const to = e.target.closest('[data-id]')
    if (to) follow(to.dataset.id)
  })

  // The agent under the pointer: of the boxes it is in, the one whose centre is nearest.
  function hitAt(x, y) {
    let best = null
    let bestD = Infinity
    for (const b of boxes) {
      if (x < b.x || x > b.x + b.w || y < b.y || y > b.y + b.h) continue
      const d = Math.hypot(x - (b.x + b.w / 2), y - (b.y + b.h / 2))
      if (d < bestD) {
        bestD = d
        best = b.id
      }
    }
    return best
  }

  // Zoom by a factor, keeping the point under (px, py) where it is on screen.
  function zoomAt(factor, px, py) {
    const f = lastFit
    const z2 = Math.max(0.6, Math.min(4, zoom * factor))
    if (!f) {
      zoom = z2
      return
    }
    const s1 = f.base * zoom
    const s2 = f.base * z2
    const u = f.cx + pan[0] - f.avail / 2 / s1 + px / s1
    const v = f.cy + pan[1] + f.mid / s1 - py / s1
    pan[0] = u - f.cx + (f.avail / 2 - px) / s2
    pan[1] = v - f.cy - (f.mid - py) / s2
    zoom = z2
    clampPan()
  }
  // Move the view by a drag of (dx, dy) pixels.
  function panBy(dx, dy) {
    if (!lastFit) return
    const s = lastFit.base * zoom
    pan[0] -= dx / s
    pan[1] += dy / s
    clampPan()
  }
  // Never lose the building: the further in, the further you may move; at the full
  // view, none.
  function clampPan() {
    const f = lastFit
    if (!f) return
    const k = Math.max(0, 1 - 1 / zoom)
    pan[0] = Math.max(-f.w / 2 * k, Math.min(f.w / 2 * k, pan[0]))
    pan[1] = Math.max(-f.h / 2 * k, Math.min(f.h / 2 * k, pan[1]))
  }
  function resetView() {
    yaw = Math.PI / 4
    zoom = 1
    pan[0] = pan[1] = 0
  }
  const stageCentre = () => [(lastFit?.avail ?? innerWidth) / 2, lastFit?.mid ?? innerHeight / 2]

  // Fingers on the canvas, for a two-finger pinch and move.
  const touches = new Map()
  let pinch = null
  const pinchOf = () => {
    const [a, b] = [...touches.values()]
    return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }
  }

  canvas.addEventListener('contextmenu', e => e.preventDefault())
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId)
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, [e.clientX, e.clientY])
      if (touches.size === 2) {
        drag = null
        pinch = pinchOf()
        return
      }
    }
    const moving = e.shiftKey || e.button === 1 || e.button === 2
    drag = { x: e.clientX, y: e.clientY, yaw, moved: false, pan: moving }
  })
  canvas.addEventListener('pointermove', e => {
    if (touches.has(e.pointerId)) touches.set(e.pointerId, [e.clientX, e.clientY])
    if (pinch && touches.size === 2) {
      const now = pinchOf()
      if (pinch.d > 0) zoomAt(now.d / pinch.d, now.x, now.y)
      panBy(now.x - pinch.x, now.y - pinch.y)
      pinch = now
      return
    }
    if (drag?.pan) {
      const dx = e.clientX - drag.x
      const dy = e.clientY - drag.y
      if (Math.hypot(dx, dy) > 3) drag.moved = true
      if (drag.moved) {
        canvas.classList.add('dragging')
        panBy(dx, dy)
        drag.x = e.clientX
        drag.y = e.clientY
      }
      return
    }
    if (drag) {
      const dx = e.clientX - drag.x
      if (Math.abs(dx) > 3) drag.moved = true
      if (drag.moved) {
        canvas.classList.add('dragging')
        yaw = drag.yaw - dx * 0.008
        return
      }
    }
    pointer = [e.clientX, e.clientY]
    hovered = hitAt(...pointer)
  })
  const lift = e => {
    touches.delete(e.pointerId)
    if (touches.size < 2 && pinch) {
      pinch = null
      drag = null
      return true
    }
    return false
  }
  canvas.addEventListener('pointercancel', e => {
    lift(e)
    drag = null
    canvas.classList.remove('dragging')
  })
  canvas.addEventListener('pointerup', e => {
    if (lift(e)) return
    const wasDrag = drag?.moved
    drag = null
    canvas.classList.remove('dragging')
    if (wasDrag) return
    const id = hitAt(e.clientX, e.clientY)
    follow(id && id !== pinned ? id : null)
  })
  canvas.addEventListener('pointerleave', () => {
    if (drag) return
    pointer = null
    hovered = null
  })
  canvas.addEventListener(
    'wheel',
    e => {
      e.preventDefault()
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY)
    },
    { passive: false },
  )
  canvas.addEventListener('dblclick', resetView)
  el('zoom-in').addEventListener('click', () => zoomAt(1.4, ...stageCentre()))
  el('zoom-out').addEventListener('click', () => zoomAt(1 / 1.4, ...stageCentre()))
  el('zoom-fit').addEventListener('click', resetView)
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      follow(null)
      hovered = null
    }
    if (e.target.closest?.('input, textarea, [contenteditable]')) return
    if (e.key === '/') {
      e.preventDefault()
      find.q.focus()
    }
    if (e.key === '+' || e.key === '=') zoomAt(1.4, ...stageCentre())
    if (e.key === '-' || e.key === '_') zoomAt(1 / 1.4, ...stageCentre())
    if (e.key === '0') resetView()
  })

  // ---- start ---------------------------------------------------------------

  if (isDemo) {
    mode = 'demo'
  } else {
    pull()
    setInterval(pull, POLL_MS)
  }
  setInterval(() => {
    renderStatus()
    renderHud()
  }, 1000)
  renderStatus()
  requestAnimationFrame(frame)

  // What the page holds, for tests and for anyone embedding it. Read-only.
  window.__BASIVO_WORLD_INSPECT__ = () => ({
    mode,
    actors: [...actors.values()].map(a => ({ id: a.agent.id, shown: a.agent.shown, depth: a.agent.depth })),
    // Each agent's box on screen, person and desk together, in CSS pixels.
    boxes: boxes.map(b => ({ ...b })),
    // Who is away from their desk, and why: brief, in, report or home.
    trips: [...actors.values()].filter(a => a.legs.length).map(a => ({ id: a.agent.id, kind: a.legs[0].kind, to: a.agent.parentId })),
    rooms: plan.rooms.filter(r => r.kind !== 'boss').map(r => ({ id: r.id, title: r.name, desks: r.members.length })),
    inbox: inboxCount.get('main') ?? 0,
    // Whom the detail panel follows, if anyone.
    panel: panel.hidden ? null : pinned,
    theme: pal.isDark ? 'dark' : 'light',
    gl: Boolean(renderer),
    stats: hud.stats.dataset.text ?? '',
    status: hud.status.textContent,
  })
})()

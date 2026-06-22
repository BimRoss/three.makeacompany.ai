import * as THREE from 'three'
import { World, CHUNK_SIZE } from './world'
import { Player } from './player'
import { Sky } from './sky'
import { NPCManager } from './npcs'
import { isTouchDevice, installTouchControls } from './touch'
import { Multiplayer } from './multiplayer'

const RENDER_DISTANCE = 6 // chunks in each direction
const CHUNKS_PER_FRAME = 2 // amortise chunk build cost

const container = document.getElementById('app') as HTMLDivElement
const overlay = document.getElementById('click-to-play') as HTMLDivElement

const scene = new THREE.Scene()
scene.background = new THREE.Color(0xF7F7F7)
scene.fog = new THREE.Fog(0xF7F7F7, RENDER_DISTANCE * CHUNK_SIZE * 0.55, RENDER_DISTANCE * CHUNK_SIZE * 1.15)

const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 1000)

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
renderer.setSize(window.innerWidth, window.innerHeight)
container.appendChild(renderer.domElement)

const sun = new THREE.DirectionalLight(0xffffff, 0.95)
sun.position.set(0.7, 1, 0.4).normalize()
scene.add(sun)
scene.add(new THREE.AmbientLight(0xffffff, 0.7))

const world = new World(scene)
const player = new Player()

// Seed initial chunks before spawning so the ground exists.
world.getOrGenerateChunk(0, 0)
player.spawn(world)

const sky = new Sky(scene, player.position)
sky.populate()

const npcs = new NPCManager(scene, player.position)
npcs.spawn(world)

const params = new URLSearchParams(window.location.search)
const room = params.get('room') ?? 'lobby'
const STORED_NAME_KEY = 'three-mac.name'
const urlName = params.get('name')
const storedName = (() => { try { return localStorage.getItem(STORED_NAME_KEY) } catch { return null } })()
const playerName = (urlName ?? storedName ?? `guest-${Math.floor(Math.random() * 9999)}`).slice(0, 24)
if (urlName) { try { localStorage.setItem(STORED_NAME_KEY, playerName) } catch { /* ignore */ } }
else if (!storedName) { try { localStorage.setItem(STORED_NAME_KEY, playerName) } catch { /* ignore */ } }
const multiplayer = new Multiplayer(scene, player, playerName)
multiplayer.connect(room)

const buildQueue: { cx: number; cz: number; d: number }[] = []
function refreshBuildQueue() {
  const pcx = Math.floor(player.position.x / CHUNK_SIZE)
  const pcz = Math.floor(player.position.z / CHUNK_SIZE)
  const seen = new Set<string>()
  buildQueue.length = 0
  for (let dz = -RENDER_DISTANCE; dz <= RENDER_DISTANCE; dz++) {
    for (let dx = -RENDER_DISTANCE; dx <= RENDER_DISTANCE; dx++) {
      const cx = pcx + dx
      const cz = pcz + dz
      const k = `${cx},${cz}`
      seen.add(k)
      const c = world.getChunk(cx, cz)
      if (c && c.mesh && !c.dirty) continue
      const d = dx * dx + dz * dz
      buildQueue.push({ cx, cz, d })
    }
  }
  buildQueue.sort((a, b) => a.d - b.d)
  // Unload chunks well outside render distance.
  const unloadDist = (RENDER_DISTANCE + 2)
  for (const c of [...world.chunks.values()]) {
    const dx = c.cx - pcx
    const dz = c.cz - pcz
    if (Math.abs(dx) > unloadDist || Math.abs(dz) > unloadDist) {
      world.unloadChunk(c.cx, c.cz)
    }
  }
}
refreshBuildQueue()

const canvas = renderer.domElement
const touch = isTouchDevice()

let keys = new Set<string>()
const input = { active: false }
const touchState = touch ? installTouchControls(player, canvas, overlay) : null
if (touchState) {
  keys = touchState.keys
}

if (!touch) {
  window.addEventListener('keydown', (e) => {
    keys.add(e.code)
    if (e.code === 'Space') e.preventDefault()
  })
  window.addEventListener('keyup', (e) => keys.delete(e.code))
  window.addEventListener('blur', () => keys.clear())

  overlay.addEventListener('click', () => canvas.requestPointerLock())
  canvas.addEventListener('click', () => { if (!input.active) canvas.requestPointerLock() })
  document.addEventListener('pointerlockchange', () => {
    input.active = document.pointerLockElement === canvas
    overlay.classList.toggle('hidden', input.active)
  })

  document.addEventListener('mousemove', (e) => {
    if (!input.active) return
    player.applyMouse(e.movementX, e.movementY)
  })
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(window.innerWidth, window.innerHeight)
})

const hudPos = document.getElementById('hud-pos') as HTMLSpanElement | null
const hudRoomLabel = document.getElementById('hud-room-label') as HTMLSpanElement | null
const hudPeers = document.getElementById('hud-peers') as HTMLDivElement | null
const hudShare = document.getElementById('hud-share') as HTMLButtonElement | null

if (hudRoomLabel) hudRoomLabel.textContent = `room: ${room} · you: ${playerName}`

if (hudShare) {
  hudShare.addEventListener('click', async () => {
    const url = new URL(window.location.href)
    url.searchParams.set('room', room)
    url.searchParams.delete('name')
    const link = url.toString()
    const original = hudShare.textContent
    let ok = false
    try {
      await navigator.clipboard.writeText(link)
      ok = true
    } catch {
      const ta = document.createElement('textarea')
      ta.value = link
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      try { ok = document.execCommand('copy') } catch { /* ignore */ }
      document.body.removeChild(ta)
    }
    hudShare.textContent = ok ? 'copied!' : 'copy failed'
    window.setTimeout(() => { hudShare.textContent = original ?? 'share room link' }, 1400)
  })
}

let lastPeerList = ''
function refreshPeerList() {
  if (!hudPeers) return
  const names = multiplayer.peerNames()
  const list = names.length === 0 ? '' : names.map((n) => `· ${n}`).join('<br/>')
  if (list !== lastPeerList) {
    hudPeers.innerHTML = list
    lastPeerList = list
  }
}

let last = performance.now()
let lastChunkRefresh = 0
let lastPlayerChunkX = NaN
let lastPlayerChunkZ = NaN

function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000)
  last = now

  const active = touchState ? touchState.active : input.active
  if (active) {
    player.update(dt, keys, world)
  }
  player.applyToCamera(camera)

  const pcx = Math.floor(player.position.x / CHUNK_SIZE)
  const pcz = Math.floor(player.position.z / CHUNK_SIZE)
  if (pcx !== lastPlayerChunkX || pcz !== lastPlayerChunkZ || now - lastChunkRefresh > 500) {
    refreshBuildQueue()
    lastPlayerChunkX = pcx
    lastPlayerChunkZ = pcz
    lastChunkRefresh = now
  }

  let built = 0
  while (buildQueue.length > 0 && built < CHUNKS_PER_FRAME) {
    const next = buildQueue.shift()!
    world.buildMeshFor(next.cx, next.cz)
    built++
  }

  // Recover from falling out of the world.
  if (player.position.y < -10) {
    player.spawn(world)
  }

  sky.update(dt, now)
  npcs.update(dt, world)
  multiplayer.update(dt, now)

  renderer.render(scene, camera)

  if (hudPos) {
    hudPos.textContent = `xyz ${player.position.x.toFixed(1)} ${player.position.y.toFixed(1)} ${player.position.z.toFixed(1)} · ${multiplayer.hudLabel()}`
  }
  refreshPeerList()

  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

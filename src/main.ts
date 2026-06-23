import * as THREE from 'three'
import { World, CHUNK_SIZE } from './world'
import { Player } from './player'
import { Sky } from './sky'
import { NPCManager } from './npcs'
import { isTouchDevice, installTouchControls } from './touch'
import { Multiplayer } from './multiplayer'
import { Projectiles } from './projectiles'

const RENDER_DISTANCE = 6 // chunks in each direction
const CHUNKS_PER_FRAME = 2 // amortise chunk build cost

const container = document.getElementById('app') as HTMLDivElement
const overlay = document.getElementById('click-to-play') as HTMLDivElement

const scene = new THREE.Scene()

const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 4000)

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
renderer.setSize(window.innerWidth, window.innerHeight)
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFSoftShadowMap
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1.05
renderer.outputColorSpace = THREE.SRGBColorSpace
container.appendChild(renderer.domElement)

const world = new World(scene)
const player = new Player()

world.getOrGenerateChunk(0, 0)
player.spawn(world)

const sky = new Sky(scene, player.position)
sky.populate()
const skyCfg = sky.config()

// Soft horizon haze tied to sky color.
scene.fog = new THREE.Fog(skyCfg.horizonColor, RENDER_DISTANCE * CHUNK_SIZE * 0.65, RENDER_DISTANCE * CHUNK_SIZE * 1.35)

// Hemisphere fill: warm-sky over cool-ground for soft ambient that respects shape.
const hemi = new THREE.HemisphereLight(0xDCE6F1, 0x3A3A3A, 0.55)
scene.add(hemi)

// Sun: a directional caster placed along the Sky's sun direction.
const sun = new THREE.DirectionalLight(0xFFF1D0, 1.35)
sun.position.copy(skyCfg.sunDirection).multiplyScalar(140)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
sun.shadow.bias = -0.0005
sun.shadow.normalBias = 0.04
const SHADOW_EXTENT = 90
sun.shadow.camera.left = -SHADOW_EXTENT
sun.shadow.camera.right = SHADOW_EXTENT
sun.shadow.camera.top = SHADOW_EXTENT
sun.shadow.camera.bottom = -SHADOW_EXTENT
sun.shadow.camera.near = 1
sun.shadow.camera.far = 400
scene.add(sun)
scene.add(sun.target)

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

const projectiles = new Projectiles(scene)
let lastFireAt = 0
const FIRE_COOLDOWN_MS = 140
function tryFire() {
  const now = performance.now()
  if (now - lastFireAt < FIRE_COOLDOWN_MS) return
  lastFireAt = now
  const cp = Math.cos(player.pitch)
  const dir = new THREE.Vector3(
    -Math.sin(player.yaw) * cp,
    Math.sin(player.pitch),
    -Math.cos(player.yaw) * cp,
  )
  const origin = new THREE.Vector3(player.position.x, player.position.y + 1.5, player.position.z)
    .addScaledVector(dir, 0.8)
  projectiles.fire(origin, dir, now)
}

let keys = new Set<string>()
const input = { active: false }
const touchState = touch ? installTouchControls(player, canvas, overlay, { onFire: tryFire }) : null
if (touchState) {
  keys = touchState.keys
}

if (!touch) {
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyF' && !e.repeat) {
      player.toggleFly()
      return
    }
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

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !input.active) return
    tryFire()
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
let lastRegenAt = 0
let lastPlayerChunkX = NaN
let lastPlayerChunkZ = NaN
const regenPositions: THREE.Vector3[] = []

function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000)
  last = now

  const active = touchState ? touchState.active : input.active
  if (active) {
    player.update(dt, keys, world)
  }
  player.applyToCamera(camera)

  // Sun moves with the player so the shadow camera stays aimed at the active scene.
  sun.position.set(
    player.position.x + skyCfg.sunDirection.x * 140,
    player.position.y + skyCfg.sunDirection.y * 140,
    player.position.z + skyCfg.sunDirection.z * 140,
  )
  sun.target.position.set(player.position.x, player.position.y, player.position.z)
  sun.target.updateMatrixWorld()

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

  if (player.position.y < -10) {
    player.spawn(world)
  }

  sky.update(dt, now)
  npcs.update(dt, world)
  multiplayer.update(dt, now)
  projectiles.update(dt, now, world)

  if (now - lastRegenAt > 1500) {
    regenPositions.length = 0
    regenPositions.push(player.position)
    multiplayer.collectPeerPositions(regenPositions)
    world.tickRegen(now, regenPositions)
    lastRegenAt = now
  }

  renderer.render(scene, camera)

  if (hudPos) {
    hudPos.textContent = `xyz ${player.position.x.toFixed(1)} ${player.position.y.toFixed(1)} ${player.position.z.toFixed(1)} · ${multiplayer.hudLabel()}`
  }
  refreshPeerList()

  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

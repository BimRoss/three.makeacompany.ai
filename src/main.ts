import * as THREE from 'three'

const PLANET_RADIUS = 60
const EYE_HEIGHT = 1.7
const WALK_SPEED = 6
const RUN_MULTIPLIER = 2.2
const MOUSE_SENSITIVITY = 0.0022
const MAX_PITCH = Math.PI / 2 - 0.05

const container = document.getElementById('app') as HTMLDivElement
const overlay = document.getElementById('click-to-play') as HTMLDivElement

const scene = new THREE.Scene()
scene.background = new THREE.Color(0x000000)

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 5000)

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
renderer.setSize(window.innerWidth, window.innerHeight)
container.appendChild(renderer.domElement)

const sun = new THREE.DirectionalLight(0xffffff, 1.15)
sun.position.set(120, 200, 80)
scene.add(sun)
scene.add(new THREE.AmbientLight(0xffffff, 0.18))

const planetMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 })
const planet = new THREE.Mesh(new THREE.SphereGeometry(PLANET_RADIUS, 96, 64), planetMat)
scene.add(planet)

const gridGeom = new THREE.SphereGeometry(PLANET_RADIUS * 1.0005, 48, 24)
const grid = new THREE.LineSegments(
  new THREE.WireframeGeometry(gridGeom),
  new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.08 }),
)
scene.add(grid)

const cityAnchor = new THREE.Vector3(0, 1, 0)
buildCity(cityAnchor, 110)

function buildCity(anchor: THREE.Vector3, count: number) {
  const rng = mulberry32(0xC0B838)
  const tangentBasis = orthonormalBasis(anchor)
  const buildingMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 })
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x000000 })

  for (let i = 0; i < count; i++) {
    const r = Math.sqrt(rng()) * 0.55
    const theta = rng() * Math.PI * 2
    const u = Math.cos(theta) * r
    const v = Math.sin(theta) * r
    const surfaceDir = new THREE.Vector3()
      .copy(anchor)
      .addScaledVector(tangentBasis.right, u)
      .addScaledVector(tangentBasis.forward, v)
      .normalize()

    const w = 3 + rng() * 5
    const d = 3 + rng() * 5
    const h = 4 + rng() * rng() * 28

    const geom = new THREE.BoxGeometry(w, h, d)
    const box = new THREE.Mesh(geom, buildingMat)
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geom), edgeMat)
    box.add(edges)

    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), surfaceDir)
    box.quaternion.copy(q)
    const center = surfaceDir.clone().multiplyScalar(PLANET_RADIUS + h / 2 - 0.05)
    box.position.copy(center)

    const yaw = rng() * Math.PI * 2
    box.rotateOnAxis(new THREE.Vector3(0, 1, 0), yaw)

    scene.add(box)
  }
}

function orthonormalBasis(up: THREE.Vector3) {
  const u = up.clone().normalize()
  const ref = Math.abs(u.y) < 0.95 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const right = new THREE.Vector3().crossVectors(ref, u).normalize()
  const forward = new THREE.Vector3().crossVectors(u, right).normalize()
  return { up: u, right, forward }
}

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6D2B79F5) | 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const player = {
  position: cityAnchor.clone().multiplyScalar(PLANET_RADIUS),
  forward: new THREE.Vector3(1, 0, 0),
  pitch: 0,
}
{
  const basis = orthonormalBasis(player.position)
  player.forward.copy(basis.forward)
  player.position.copy(basis.up).multiplyScalar(PLANET_RADIUS)
  player.position.add(basis.right.clone().multiplyScalar(8))
  player.position.normalize().multiplyScalar(PLANET_RADIUS)
}

const keys = new Set<string>()
window.addEventListener('keydown', (e) => keys.add(e.code))
window.addEventListener('keyup', (e) => keys.delete(e.code))
window.addEventListener('blur', () => keys.clear())

let pointerLocked = false
const canvas = renderer.domElement
overlay.addEventListener('click', () => canvas.requestPointerLock())
canvas.addEventListener('click', () => { if (!pointerLocked) canvas.requestPointerLock() })
document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === canvas
  overlay.classList.toggle('hidden', pointerLocked)
})

let yawDelta = 0
let pitchDelta = 0
document.addEventListener('mousemove', (e) => {
  if (!pointerLocked) return
  yawDelta -= e.movementX * MOUSE_SENSITIVITY
  pitchDelta -= e.movementY * MOUSE_SENSITIVITY
})

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(window.innerWidth, window.innerHeight)
})

let last = performance.now()
function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000)
  last = now
  update(dt)
  renderer.render(scene, camera)
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

function update(dt: number) {
  const up = player.position.clone().normalize()

  player.forward.addScaledVector(up, -player.forward.dot(up)).normalize()

  if (yawDelta !== 0) {
    player.forward.applyAxisAngle(up, yawDelta)
    yawDelta = 0
  }
  player.pitch = clamp(player.pitch + pitchDelta, -MAX_PITCH, MAX_PITCH)
  pitchDelta = 0

  const right = new THREE.Vector3().crossVectors(player.forward, up).normalize()

  let mx = 0
  let mz = 0
  if (keys.has('KeyW')) mz += 1
  if (keys.has('KeyS')) mz -= 1
  if (keys.has('KeyD')) mx += 1
  if (keys.has('KeyA')) mx -= 1

  if (mx !== 0 || mz !== 0) {
    const speed = WALK_SPEED * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? RUN_MULTIPLIER : 1)
    const dir = new THREE.Vector3()
      .addScaledVector(player.forward, mz)
      .addScaledVector(right, mx)
      .normalize()
    const axis = new THREE.Vector3().crossVectors(dir, up).normalize()
    const angle = (speed * dt) / PLANET_RADIUS
    player.position.applyAxisAngle(axis, -angle)
    player.position.normalize().multiplyScalar(PLANET_RADIUS)
    player.forward.applyAxisAngle(axis, -angle)
  }

  const newUp = player.position.clone().normalize()
  player.forward.addScaledVector(newUp, -player.forward.dot(newUp)).normalize()

  const eye = player.position.clone().addScaledVector(newUp, EYE_HEIGHT)
  const newRight = new THREE.Vector3().crossVectors(player.forward, newUp).normalize()
  const lookDir = player.forward
    .clone()
    .applyAxisAngle(newRight, player.pitch)
  const target = eye.clone().add(lookDir)

  camera.position.copy(eye)
  camera.up.copy(newUp)
  camera.lookAt(target)
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v))
}

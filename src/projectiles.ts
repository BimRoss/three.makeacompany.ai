import * as THREE from 'three'
import { World, CHUNK_HEIGHT } from './world'

const BALL_RADIUS = 0.22
const BALL_SPEED = 38
const BALL_GRAVITY = -10
const BALL_LIFETIME_MS = 4000
const COLLISION_SUBSTEP = 0.35
const EXPLOSION_RADIUS = 2.4
const DEBRIS_PER_BLAST = 22
const DEBRIS_LIFETIME_MS = 1300
const DEBRIS_GRAVITY = -22

const BALL_PALETTE = [0xE63946, 0xFFD23F, 0x2EC4F1, 0xFF6FB3]

interface Projectile {
  pos: THREE.Vector3
  vel: THREE.Vector3
  mesh: THREE.Mesh
  bornAt: number
  radiusScale: number
  isRemote: boolean
}

export interface BlastEvent {
  hit: THREE.Vector3
  radius: number
  local: boolean
  voxels: Array<[number, number, number, number]>
}

interface Debris {
  pos: THREE.Vector3
  vel: THREE.Vector3
  mesh: THREE.Mesh
  bornAt: number
}

export class Projectiles {
  private scene: THREE.Scene
  private projectiles: Projectile[] = []
  private debris: Debris[] = []
  private ballGeo = new THREE.IcosahedronGeometry(BALL_RADIUS, 1)
  private debrisGeo = new THREE.BoxGeometry(0.32, 0.32, 0.32)
  private debrisMatCache = new Map<string, THREE.MeshLambertMaterial>()
  private ballMatCache = new Map<number, THREE.MeshLambertMaterial>()

  constructor(scene: THREE.Scene) {
    this.scene = scene
  }

  private debrisMaterial(rgb: [number, number, number]): THREE.MeshLambertMaterial {
    const key = `${(rgb[0] * 255) | 0}-${(rgb[1] * 255) | 0}-${(rgb[2] * 255) | 0}`
    let m = this.debrisMatCache.get(key)
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color: new THREE.Color(rgb[0], rgb[1], rgb[2]) })
      this.debrisMatCache.set(key, m)
    }
    return m
  }

  private ballMaterial(color: number): THREE.MeshLambertMaterial {
    let m = this.ballMatCache.get(color)
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.45 })
      this.ballMatCache.set(color, m)
    }
    return m
  }

  fire(origin: THREE.Vector3, direction: THREE.Vector3, now: number, radiusScale = 1, color?: number): number {
    const ballColor = color ?? BALL_PALETTE[Math.floor(Math.random() * BALL_PALETTE.length)]
    const mat = this.ballMaterial(ballColor)
    const mesh = new THREE.Mesh(this.ballGeo, mat)
    mesh.castShadow = true
    mesh.scale.setScalar(radiusScale)
    mesh.position.copy(origin)
    this.scene.add(mesh)
    const vel = direction.clone().normalize().multiplyScalar(BALL_SPEED)
    this.projectiles.push({ pos: origin.clone(), vel, mesh, bornAt: now, radiusScale, isRemote: false })
    return ballColor
  }

  // Remote-fired projectile: same physics, but on hit it silently despawns. The
  // server-broadcast blast event drives the destruction visuals separately.
  fireRemote(origin: THREE.Vector3, direction: THREE.Vector3, now: number, radiusScale: number, color: number) {
    const mat = this.ballMaterial(color)
    const mesh = new THREE.Mesh(this.ballGeo, mat)
    mesh.castShadow = true
    mesh.scale.setScalar(radiusScale)
    mesh.position.copy(origin)
    this.scene.add(mesh)
    const vel = direction.clone().normalize().multiplyScalar(BALL_SPEED)
    this.projectiles.push({ pos: origin.clone(), vel, mesh, bornAt: now, radiusScale, isRemote: true })
  }

  // Most-recent blast (if any) this frame; main loop reads + clears for hit-flash etc.
  lastBlast: BlastEvent | null = null

  activeProjectiles(): { position: THREE.Vector3 }[] {
    return this.projectiles.map((p) => ({ position: p.pos }))
  }

  update(dt: number, now: number, world: World) {
    this.lastBlast = null
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i]
      if (now - p.bornAt > BALL_LIFETIME_MS) { this.killBall(i); continue }
      p.vel.y += BALL_GRAVITY * dt
      const move = p.vel.clone().multiplyScalar(dt)
      const dist = move.length()
      const steps = Math.max(1, Math.ceil(dist / COLLISION_SUBSTEP))
      const step = move.divideScalar(steps)
      let hit = false
      for (let s = 0; s < steps; s++) {
        p.pos.add(step)
        if (p.pos.y < 0 || p.pos.y >= CHUNK_HEIGHT) { hit = false; break }
        if (world.isSolid(Math.floor(p.pos.x), Math.floor(p.pos.y), Math.floor(p.pos.z))) {
          hit = true
          break
        }
      }
      p.mesh.position.copy(p.pos)
      if (hit) {
        if (!p.isRemote) this.detonate(world, p.pos, now, p.radiusScale)
        this.killBall(i)
      }
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i]
      const age = now - d.bornAt
      if (age > DEBRIS_LIFETIME_MS) { this.killDebris(i); continue }
      d.vel.y += DEBRIS_GRAVITY * dt
      d.pos.x += d.vel.x * dt
      d.pos.y += d.vel.y * dt
      d.pos.z += d.vel.z * dt
      d.mesh.position.copy(d.pos)
      d.mesh.rotation.x += dt * 7
      d.mesh.rotation.y += dt * 4
      const t = 1 - age / DEBRIS_LIFETIME_MS
      d.mesh.scale.setScalar(0.4 + t * 0.9)
    }
  }

  // External callers (multiplayer.onRemoteBlast) trigger this to apply the
  // destruction + visuals without spawning a local projectile.
  detonateAt(world: World, hit: THREE.Vector3, radius: number, now: number, local: boolean) {
    this.detonateInternal(world, hit, now, radius, local)
  }

  private detonate(world: World, hit: THREE.Vector3, now: number, radiusScale: number) {
    const radius = EXPLOSION_RADIUS * radiusScale
    this.detonateInternal(world, hit, now, radius, true)
  }

  private detonateInternal(world: World, hit: THREE.Vector3, now: number, radius: number, local: boolean) {
    const colors = world.applyBlast(hit, radius, now)
    this.lastBlast = { hit: hit.clone(), radius, local, voxels: world.lastBlastVoxels.slice() }
    const radiusScale = radius / EXPLOSION_RADIUS
    const fallback: [number, number, number] = [0.95, 0.95, 0.95]
    const count = Math.round(DEBRIS_PER_BLAST * radiusScale)
    for (let i = 0; i < count; i++) {
      const col = colors.length ? colors[i % colors.length] : fallback
      const mat = this.debrisMaterial(col)
      const mesh = new THREE.Mesh(this.debrisGeo, mat)
      mesh.castShadow = true
      mesh.scale.setScalar(radiusScale)
      mesh.position.copy(hit)
      this.scene.add(mesh)
      const dir = randomUnit().multiplyScalar(5 + Math.random() * 7)
      dir.y += 4
      this.debris.push({ pos: hit.clone(), vel: dir, mesh, bornAt: now })
    }
  }

  private killBall(idx: number) {
    const p = this.projectiles[idx]
    this.scene.remove(p.mesh)
    // material is pooled — do not dispose
    this.projectiles.splice(idx, 1)
  }

  private killDebris(idx: number) {
    const d = this.debris[idx]
    this.scene.remove(d.mesh)
    // material is pooled — do not dispose
    this.debris.splice(idx, 1)
  }
}

function randomUnit(): THREE.Vector3 {
  const z = Math.random() * 2 - 1
  const phi = Math.random() * Math.PI * 2
  const s = Math.sqrt(Math.max(0, 1 - z * z))
  return new THREE.Vector3(s * Math.cos(phi), z, s * Math.sin(phi))
}

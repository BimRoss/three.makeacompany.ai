import * as THREE from 'three'
import { World, CHUNK_HEIGHT } from './world'

const GRAVITY = -32
const TERMINAL = -36
const MAX_ACTIVE = 256
const MAX_CASCADE_HEIGHT = 40
const TUMBLE_RATE = 4
const LANDING_DUST_SCALE = 1.6

interface FallingBlock {
  wx: number
  wz: number
  py: number
  vy: number
  block: number
  mesh: THREE.Mesh
  bornAt: number
  tumbleAxis: THREE.Vector3
}

interface PendingColumn {
  wx: number
  wz: number
  startY: number
  count: number
}

export class FallingBlocks {
  private scene: THREE.Scene
  private boxGeo = new THREE.BoxGeometry(1, 1, 1)
  private matCache = new Map<number, THREE.MeshLambertMaterial>()
  private active: FallingBlock[] = []
  private pending: PendingColumn[] = []

  constructor(scene: THREE.Scene) {
    this.scene = scene
  }

  update(dt: number, now: number, world: World) {
    // Pull any new carved columns from the world.
    for (const c of world.consumeCarvedColumns()) {
      this.pending.push({ wx: c.wx, wz: c.wz, startY: c.topY + 1, count: 0 })
    }
    // Pull any blocks left floating after a blast (Jenga collapse) and spawn each as a
    // tumbling falling-block.
    const collapse = world.consumeCollapseQueue()
    if (collapse.length > 0) {
      const dirty = new Set<string>()
      let spawned = 0
      const slotsAvailable = MAX_ACTIVE - this.active.length
      for (const item of collapse) {
        if (spawned >= slotsAvailable) {
          // Defer overflow to the next tick by routing through pending columns; the
          // column draining path handles slot pressure for us.
          this.pending.push({ wx: item.wx, wz: item.wz, startY: item.wy, count: 0 })
          continue
        }
        // Block may already be air (covered by column cascade); skip safely.
        if (world.getBlock(item.wx, item.wy, item.wz) === 0) continue
        this.spawn(item.wx, item.wz, item.wy, item.block, world, dirty, now)
        spawned++
      }
      world.rebuildDirtyKeys(dirty)
    }
    this.drainPending(world, now)

    // Process lowest-first so a stack of falling blocks resolves cleanly (lower one snaps
    // into the voxel grid before the one above checks collision).
    this.active.sort((a, b) => a.py - b.py)

    const dirty = new Set<string>()
    for (let i = 0; i < this.active.length; i++) {
      const f = this.active[i]
      f.vy += GRAVITY * dt
      if (f.vy < TERMINAL) f.vy = TERMINAL
      const nextY = f.py + f.vy * dt

      if (nextY < -2) {
        this.scene.remove(f.mesh)
        this.active[i] = null as unknown as FallingBlock
        continue
      }

      const cellBelow = Math.floor(nextY)
      if (world.isSolid(f.wx, cellBelow, f.wz)) {
        const restY = cellBelow + 1
        if (restY < CHUNK_HEIGHT) {
          world.setCellDirect(f.wx, restY, f.wz, f.block, dirty)
        }
        this.scene.remove(f.mesh)
        this.active[i] = null as unknown as FallingBlock
        continue
      }

      f.py = nextY
      f.mesh.position.set(f.wx + 0.5, f.py, f.wz + 0.5)
      const age = (now - f.bornAt) * 0.001
      f.mesh.rotation.x = age * TUMBLE_RATE * f.tumbleAxis.x
      f.mesh.rotation.y = age * TUMBLE_RATE * f.tumbleAxis.y
      f.mesh.rotation.z = age * TUMBLE_RATE * f.tumbleAxis.z
    }

    this.active = this.active.filter((f) => f !== null)
    world.rebuildDirtyKeys(dirty)
  }

  private drainPending(world: World, now: number) {
    if (this.pending.length === 0) return
    // Process pending columns: for each, walk upward from startY converting
    // each solid block into a falling entity, until air or cap reached.
    const remaining: PendingColumn[] = []
    const dirty = new Set<string>()
    let createdThisFrame = 0
    const slotsAvailable = MAX_ACTIVE - this.active.length

    for (const col of this.pending) {
      if (createdThisFrame >= slotsAvailable) { remaining.push(col); continue }
      let y = col.startY + col.count
      let done = false
      while (col.count < MAX_CASCADE_HEIGHT && y < CHUNK_HEIGHT) {
        if (createdThisFrame >= slotsAvailable) break
        const block = world.getBlock(col.wx, y, col.wz)
        if (block === 0) { done = true; break }
        // Convert to falling entity.
        this.spawn(col.wx, col.wz, y, block, world, dirty, now)
        col.count++
        createdThisFrame++
        y++
      }
      if (!done && col.count < MAX_CASCADE_HEIGHT && y < CHUNK_HEIGHT) {
        // We hit the per-frame slot cap; finish next frame.
        remaining.push(col)
      }
    }
    this.pending = remaining
    world.rebuildDirtyKeys(dirty)
  }

  private spawn(wx: number, wz: number, wy: number, block: number, world: World, dirty: Set<string>, now: number) {
    world.setCellDirect(wx, wy, wz, 0, dirty)
    const mat = this.materialFor(block, world)
    const mesh = new THREE.Mesh(this.boxGeo, mat)
    mesh.castShadow = true
    mesh.receiveShadow = false
    mesh.position.set(wx + 0.5, wy + 0.5, wz + 0.5)
    this.scene.add(mesh)
    this.active.push({
      wx, wz, py: wy + 0.5, vy: 0, block,
      mesh, bornAt: now,
      tumbleAxis: new THREE.Vector3(
        (Math.random() - 0.5) * 0.6,
        (Math.random() - 0.5) * 0.6,
        (Math.random() - 0.5) * 0.6,
      ).normalize().multiplyScalar(LANDING_DUST_SCALE),
    })
  }

  private materialFor(block: number, world: World): THREE.MeshLambertMaterial {
    const cached = this.matCache.get(block)
    if (cached) return cached
    const rgb = world.topColorOf(block)
    const color = rgb ? new THREE.Color(rgb[0], rgb[1], rgb[2]) : new THREE.Color(0xCCCCCC)
    const mat = new THREE.MeshLambertMaterial({ color })
    this.matCache.set(block, mat)
    return mat
  }

  activeCount(): number {
    return this.active.length
  }

  pendingCount(): number {
    let n = 0
    for (const c of this.pending) n += MAX_CASCADE_HEIGHT - c.count
    return n
  }
}

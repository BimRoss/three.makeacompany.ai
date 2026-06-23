import * as THREE from 'three'
import { fbm2D, hash01 } from './noise'

export const AIR = 0
export const GRASS = 1
export const DIRT = 2
export const STONE = 3
export const SAND = 4
export const WOOD = 5
export const LEAVES = 6
export const FLOWER_RED = 7
export const FLOWER_YELLOW = 8
export const FLOWER_CYAN = 9
export const FLOWER_PINK = 10
export const CONCRETE_LIGHT = 11
export const CONCRETE_DARK = 12
export const GLASS_DARK = 13
export const GLASS_LIT_YELLOW = 14
export const GLASS_LIT_CYAN = 15
export const GLASS_LIT_PINK = 16
export const ROOF = 17
export const ROAD = 18
export const ROAD_LINE = 19
export const LAMP_POST = 20
export const LAMP_BULB = 21

export const CHUNK_SIZE = 16
export const CHUNK_HEIGHT = 96
export const SEED = 0xC0B838

const SEA_LEVEL = 26
const BASE_HEIGHT = 32
const HEIGHT_AMPLITUDE = 26
const NOISE_SCALE = 0.014
const RIDGE_SCALE = 0.006
const RIDGE_AMP = 18

// top, side, bottom (linear sRGB hex)
// Monochrome palette — makeacompany.ai brand: white/black with color splashes via flowers and lit windows.
const COLORS: Record<number, [number, number, number]> = {
  [GRASS]:  [0xF4F4F4, 0xBDBDBD, 0x7A7A7A],
  [DIRT]:   [0x6E6E6E, 0x6E6E6E, 0x4A4A4A],
  [STONE]:  [0x3A3A3A, 0x2E2E2E, 0x1F1F1F],
  [SAND]:   [0xEDE6D6, 0xDDD3BC, 0xC7BC9F],
  [WOOD]:   [0x111111, 0x1C1C1C, 0x111111],
  [LEAVES]: [0xE8E8E8, 0xD0D0D0, 0xBABABA],
  [FLOWER_RED]:    [0xE63946, 0xE63946, 0xE63946],
  [FLOWER_YELLOW]: [0xFFD23F, 0xFFD23F, 0xFFD23F],
  [FLOWER_CYAN]:   [0x2EC4F1, 0x2EC4F1, 0x2EC4F1],
  [FLOWER_PINK]:   [0xFF6FB3, 0xFF6FB3, 0xFF6FB3],
  [CONCRETE_LIGHT]: [0xF2F2F2, 0xE6E6E6, 0xCFCFCF],
  [CONCRETE_DARK]:  [0x1B1B1B, 0x141414, 0x0D0D0D],
  [GLASS_DARK]:     [0x202428, 0x202428, 0x202428],
  [GLASS_LIT_YELLOW]: [0xFFD23F, 0xFFD23F, 0xFFD23F],
  [GLASS_LIT_CYAN]:   [0x2EC4F1, 0x2EC4F1, 0x2EC4F1],
  [GLASS_LIT_PINK]:   [0xFF6FB3, 0xFF6FB3, 0xFF6FB3],
  [ROOF]:    [0x0F0F0F, 0x161616, 0x0A0A0A],
  [ROAD]:    [0x1A1A1A, 0x1A1A1A, 0x141414],
  [ROAD_LINE]: [0xF4F4F4, 0xF4F4F4, 0xF4F4F4],
  [LAMP_POST]: [0x111111, 0x111111, 0x111111],
  [LAMP_BULB]: [0xFFE9A8, 0xFFE9A8, 0xFFE9A8],
}

const EMISSIVE: Set<number> = new Set([
  GLASS_LIT_YELLOW, GLASS_LIT_CYAN, GLASS_LIT_PINK, LAMP_BULB,
])

// Blocks that count as "built" structure for Jenga-style collapse. Terrain blocks
// (stone/dirt/grass/sand) are excluded so floating islands don't dissolve when grazed.
const STRUCTURAL_BLOCKS: Set<number> = new Set([
  CONCRETE_LIGHT, CONCRETE_DARK,
  GLASS_DARK, GLASS_LIT_YELLOW, GLASS_LIT_CYAN, GLASS_LIT_PINK,
  ROOF, WOOD,
])

const FLOWER_BLOCKS = [FLOWER_RED, FLOWER_YELLOW, FLOWER_CYAN, FLOWER_PINK]
const LIT_WINDOWS = [GLASS_LIT_YELLOW, GLASS_LIT_CYAN, GLASS_LIT_PINK]

function isFlower(b: number): boolean {
  return b >= FLOWER_RED && b <= FLOWER_PINK
}

function isTransparent(b: number): boolean {
  return b === AIR || b === LEAVES || isFlower(b) || b === LAMP_POST || b === LAMP_BULB
}

export class Chunk {
  blocks: Uint8Array
  cx: number
  cz: number
  mesh: THREE.Mesh | null = null
  dirty = true

  constructor(cx: number, cz: number) {
    this.cx = cx
    this.cz = cz
    this.blocks = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * CHUNK_HEIGHT)
  }

  idx(lx: number, ly: number, lz: number) {
    return (ly * CHUNK_SIZE + lz) * CHUNK_SIZE + lx
  }

  get(lx: number, ly: number, lz: number): number {
    if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) return AIR
    if (ly < 0 || ly >= CHUNK_HEIGHT) return AIR
    return this.blocks[this.idx(lx, ly, lz)]
  }

  set(lx: number, ly: number, lz: number, v: number) {
    if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) return
    if (ly < 0 || ly >= CHUNK_HEIGHT) return
    this.blocks[this.idx(lx, ly, lz)] = v
  }
}

interface Scar {
  wx: number
  wy: number
  wz: number
  originalBlock: number
  destroyedAt: number
}

const REGEN_DELAY_MS = 25000
const REGEN_MAX_PER_TICK = 16
const MAX_SCARS = 2000

export class World {
  chunks = new Map<string, Chunk>()
  scene: THREE.Scene
  material: THREE.Material
  scars: Scar[] = []
  // Server-owned regen when connected to multiplayer. Disables local scar/regen.
  serverRegenMode = false
  // Overrides delivered for chunks not yet generated. Drained inside getOrGenerateChunk.
  pendingOverrides = new Map<string, Array<[number, number, number, number]>>()

  constructor(scene: THREE.Scene) {
    this.scene = scene
    this.material = new THREE.MeshLambertMaterial({
      vertexColors: true,
      // Use an emissive map driven by per-vertex emissive baked into color attribute alpha?
      // Simpler approach: a small fragment chunk wins it via onBeforeCompile, see below.
    })
    patchEmissiveShader(this.material as THREE.MeshLambertMaterial)
  }

  // RGB triplet (0..1) for the top face of a block — used to color blast debris.
  topColorOf(block: number): [number, number, number] | null {
    const cols = COLORS[block]
    if (!cols) return null
    const hex = cols[0]
    return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255]
  }

  // After applyBlast, columns where any voxel was carved get a (wx, wz, highestCarvedY)
  // entry pushed here. Falling-block cascade reads + clears this list.
  carvedColumns: { wx: number; wz: number; topY: number }[] = []

  // After applyBlast, any structural block left floating (no path through structural
  // neighbors to a terrain-grounded one) gets queued here. The falling-block module
  // drains it and tips the whole upper structure over Jenga-style.
  collapseQueue: Array<{ wx: number; wy: number; wz: number; block: number }> = []

  // Last applyBlast also leaves the per-voxel list here so the caller can ship
  // (wx, wy, wz, original) tuples to the multiplayer worker.
  lastBlastVoxels: Array<[number, number, number, number]> = []

  applyBlast(hit: THREE.Vector3, radius: number, now: number): [number, number, number][] {
    this.lastBlastVoxels = []
    const minX = Math.floor(hit.x - radius)
    const maxX = Math.floor(hit.x + radius)
    const minY = Math.max(0, Math.floor(hit.y - radius))
    const maxY = Math.min(CHUNK_HEIGHT - 1, Math.floor(hit.y + radius))
    const minZ = Math.floor(hit.z - radius)
    const maxZ = Math.floor(hit.z + radius)
    const r2 = radius * radius
    const colors: [number, number, number][] = []
    const dirty = new Set<string>()
    const columnTop = new Map<string, number>() // "wx,wz" -> highest carved y
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          const dx = x + 0.5 - hit.x
          const dy = y + 0.5 - hit.y
          const dz = z + 0.5 - hit.z
          if (dx * dx + dy * dy + dz * dz > r2) continue
          const block = this.getBlock(x, y, z)
          if (block === AIR) continue
          const col = this.topColorOf(block)
          if (col) colors.push(col)
          if (!this.serverRegenMode) {
            this.scars.push({ wx: x, wy: y, wz: z, originalBlock: block, destroyedAt: now })
          }
          this.lastBlastVoxels.push([x, y, z, block])
          this.markDirty(x, y, z, AIR, dirty)
          const k = `${x},${z}`
          const prev = columnTop.get(k)
          if (prev === undefined || y > prev) columnTop.set(k, y)
        }
      }
    }
    for (const [k, top] of columnTop) {
      const [sx, sz] = k.split(',')
      this.carvedColumns.push({ wx: parseInt(sx, 10), wz: parseInt(sz, 10), topY: top })
    }
    if (this.scars.length > MAX_SCARS) {
      // Drop oldest beyond the cap. They lose regen, but unbounded growth is worse.
      this.scars.splice(0, this.scars.length - MAX_SCARS)
    }
    // Jenga collapse: anything structural that lost its support tips over.
    this.queueStructuralCollapse(minX, maxX, minZ, maxZ)
    this.rebuildDirty(dirty)
    return colors
  }

  // After a blast, sweep a bbox around the carve site and queue any structural
  // block (concrete, glass, roof, wood) that no longer reaches terrain through a
  // chain of structural neighbors. The falling module drains the queue and
  // tumbles them down so towers topple when you knock the base out.
  private queueStructuralCollapse(minX: number, maxX: number, minZ: number, maxZ: number) {
    const expand = 10
    const x0 = minX - expand, x1 = maxX + expand
    const z0 = minZ - expand, z1 = maxZ + expand
    const y0 = 1, y1 = CHUNK_HEIGHT - 1

    // Collect structural blocks in bbox.
    const cells = new Map<number, number>() // packed key -> block
    const pack = (x: number, y: number, z: number) =>
      ((x - x0) * (z1 - z0 + 1) + (z - z0)) * CHUNK_HEIGHT + y
    const unpack = (k: number) => {
      const y = k % CHUNK_HEIGHT
      const rest = Math.floor(k / CHUNK_HEIGHT)
      const dz = rest % (z1 - z0 + 1)
      const dx = Math.floor(rest / (z1 - z0 + 1))
      return [x0 + dx, y, z0 + dz] as const
    }

    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const b = this.getBlock(x, y, z)
          if (STRUCTURAL_BLOCKS.has(b)) cells.set(pack(x, y, z), b)
        }
      }
    }
    if (cells.size === 0) return

    // BFS seeds: structural blocks whose neighbor below is terrain (grounded), or
    // whose outside-bbox neighbor is structural (treat as grounded via external chain).
    const grounded = new Set<number>()
    const stack: number[] = []
    for (const k of cells.keys()) {
      const [x, y, z] = unpack(k)
      const below = this.getBlock(x, y - 1, z)
      if (below !== AIR && !STRUCTURAL_BLOCKS.has(below) && this.isSolid(x, y - 1, z)) {
        grounded.add(k); stack.push(k); continue
      }
      if (x === x0 || x === x1 || z === z0 || z === z1) {
        let nb = AIR
        if (x === x0) nb = this.getBlock(x - 1, y, z)
        else if (x === x1) nb = this.getBlock(x + 1, y, z)
        else if (z === z0) nb = this.getBlock(x, y, z - 1)
        else nb = this.getBlock(x, y, z + 1)
        if (STRUCTURAL_BLOCKS.has(nb)) { grounded.add(k); stack.push(k) }
      }
    }

    // Flood through structural neighbors.
    const dirs: [number, number, number][] = [
      [1, 0, 0], [-1, 0, 0],
      [0, 1, 0], [0, -1, 0],
      [0, 0, 1], [0, 0, -1],
    ]
    while (stack.length > 0) {
      const k = stack.pop()!
      const [x, y, z] = unpack(k)
      for (const [dx, dy, dz] of dirs) {
        const nx = x + dx, ny = y + dy, nz = z + dz
        if (nx < x0 || nx > x1 || nz < z0 || nz > z1 || ny < y0 || ny > y1) continue
        const nk = pack(nx, ny, nz)
        if (!cells.has(nk) || grounded.has(nk)) continue
        grounded.add(nk); stack.push(nk)
      }
    }

    // Whatever wasn't reached -> collapse.
    for (const [k, b] of cells) {
      if (grounded.has(k)) continue
      const [x, y, z] = unpack(k)
      this.collapseQueue.push({ wx: x, wy: y, wz: z, block: b })
    }
  }

  consumeCollapseQueue(): Array<{ wx: number; wy: number; wz: number; block: number }> {
    const out = this.collapseQueue
    this.collapseQueue = []
    return out
  }

  // Public helpers the falling-block module uses to mutate voxels and rebuild meshes.
  setCellDirect(wx: number, wy: number, wz: number, value: number, dirty: Set<string>) {
    this.markDirty(wx, wy, wz, value, dirty)
  }

  rebuildDirtyKeys(dirty: Set<string>) {
    this.rebuildDirty(dirty)
  }

  consumeCarvedColumns(): { wx: number; wz: number; topY: number }[] {
    const out = this.carvedColumns
    this.carvedColumns = []
    return out
  }

  tickRegen(now: number, playerPositions: THREE.Vector3[]) {
    if (this.serverRegenMode) return
    if (this.scars.length === 0) return
    const remaining: Scar[] = []
    const dirty = new Set<string>()
    let restored = 0
    for (const scar of this.scars) {
      if (restored >= REGEN_MAX_PER_TICK) { remaining.push(scar); continue }
      if (now - scar.destroyedAt < REGEN_DELAY_MS) { remaining.push(scar); continue }
      let blocked = false
      for (const p of playerPositions) {
        const dx = p.x - (scar.wx + 0.5)
        const dz = p.z - (scar.wz + 0.5)
        if (Math.abs(dx) < 1.2 && Math.abs(dz) < 1.2 && p.y > scar.wy - 2.0 && p.y < scar.wy + 2.5) {
          blocked = true; break
        }
      }
      if (blocked) { remaining.push(scar); continue }
      const cx = Math.floor(scar.wx / CHUNK_SIZE)
      const cz = Math.floor(scar.wz / CHUNK_SIZE)
      const c = this.getChunk(cx, cz)
      if (!c) { remaining.push(scar); continue }
      const lx = scar.wx - cx * CHUNK_SIZE
      const lz = scar.wz - cz * CHUNK_SIZE
      if (c.get(lx, scar.wy, lz) !== AIR) continue // someone refilled or rebuilt; drop scar
      this.markDirty(scar.wx, scar.wy, scar.wz, scar.originalBlock, dirty)
      restored++
    }
    this.scars = remaining
    this.rebuildDirty(dirty)
  }

  private markDirty(wx: number, wy: number, wz: number, value: number, dirty: Set<string>) {
    const cx = Math.floor(wx / CHUNK_SIZE)
    const cz = Math.floor(wz / CHUNK_SIZE)
    const c = this.getChunk(cx, cz)
    if (!c) return
    const lx = wx - cx * CHUNK_SIZE
    const lz = wz - cz * CHUNK_SIZE
    c.set(lx, wy, lz, value)
    dirty.add(`${cx},${cz}`)
    if (lx === 0) dirty.add(`${cx - 1},${cz}`)
    if (lx === CHUNK_SIZE - 1) dirty.add(`${cx + 1},${cz}`)
    if (lz === 0) dirty.add(`${cx},${cz - 1}`)
    if (lz === CHUNK_SIZE - 1) dirty.add(`${cx},${cz + 1}`)
  }

  private rebuildDirty(dirty: Set<string>) {
    for (const k of dirty) {
      const [sx, sz] = k.split(',')
      const cx = parseInt(sx, 10)
      const cz = parseInt(sz, 10)
      const c = this.getChunk(cx, cz)
      if (!c) continue
      c.dirty = true
      this.buildMeshFor(cx, cz)
    }
  }

  key(cx: number, cz: number) {
    return `${cx},${cz}`
  }

  getOrGenerateChunk(cx: number, cz: number): Chunk {
    const k = this.key(cx, cz)
    let c = this.chunks.get(k)
    if (c) return c
    c = new Chunk(cx, cz)
    generateChunk(c)
    // Drain any overrides delivered before this chunk existed.
    const pending = this.pendingOverrides.get(k)
    if (pending) {
      for (const [lx, ly, lz, v] of pending) c.set(lx, ly, lz, v)
      this.pendingOverrides.delete(k)
    }
    this.chunks.set(k, c)
    return c
  }

  // Single-voxel mutation that respects the pending-override stash when the chunk
  // hasn't been generated yet. Used by remote blast / regen handlers + snapshot replay.
  applyOverride(wx: number, wy: number, wz: number, value: number): boolean {
    if (wy < 0 || wy >= CHUNK_HEIGHT) return false
    const cx = Math.floor(wx / CHUNK_SIZE)
    const cz = Math.floor(wz / CHUNK_SIZE)
    const lx = wx - cx * CHUNK_SIZE
    const lz = wz - cz * CHUNK_SIZE
    const k = this.key(cx, cz)
    const c = this.chunks.get(k)
    if (!c) {
      let list = this.pendingOverrides.get(k)
      if (!list) { list = []; this.pendingOverrides.set(k, list) }
      list.push([lx, wy, lz, value])
      return false
    }
    if (c.get(lx, wy, lz) === value) return false
    const dirty = new Set<string>()
    this.markDirty(wx, wy, wz, value, dirty)
    this.rebuildDirty(dirty)
    return true
  }

  getChunk(cx: number, cz: number): Chunk | null {
    return this.chunks.get(this.key(cx, cz)) ?? null
  }

  getBlock(wx: number, wy: number, wz: number): number {
    if (wy < 0 || wy >= CHUNK_HEIGHT) return AIR
    const cx = Math.floor(wx / CHUNK_SIZE)
    const cz = Math.floor(wz / CHUNK_SIZE)
    const c = this.getChunk(cx, cz)
    if (!c) return AIR
    const lx = wx - cx * CHUNK_SIZE
    const lz = wz - cz * CHUNK_SIZE
    return c.get(lx, wy, lz)
  }

  isSolid(wx: number, wy: number, wz: number): boolean {
    const b = this.getBlock(wx, wy, wz)
    if (b === AIR || b === LEAVES || isFlower(b)) return false
    if (b === LAMP_BULB) return false
    return true
  }

  buildMeshFor(cx: number, cz: number) {
    const c = this.getOrGenerateChunk(cx, cz)
    if (!c.dirty && c.mesh) return
    if (c.mesh) {
      this.scene.remove(c.mesh)
      c.mesh.geometry.dispose()
      c.mesh = null
    }
    // Ensure neighbor chunks exist so face culling at edges is correct.
    this.getOrGenerateChunk(cx + 1, cz)
    this.getOrGenerateChunk(cx - 1, cz)
    this.getOrGenerateChunk(cx, cz + 1)
    this.getOrGenerateChunk(cx, cz - 1)

    const geom = buildChunkGeometry(this, c)
    const mesh = new THREE.Mesh(geom, this.material)
    mesh.position.set(c.cx * CHUNK_SIZE, 0, c.cz * CHUNK_SIZE)
    mesh.frustumCulled = true
    mesh.castShadow = true
    mesh.receiveShadow = true
    this.scene.add(mesh)
    c.mesh = mesh
    c.dirty = false
  }

  unloadChunk(cx: number, cz: number) {
    const k = this.key(cx, cz)
    const c = this.chunks.get(k)
    if (!c) return
    if (c.mesh) {
      this.scene.remove(c.mesh)
      c.mesh.geometry.dispose()
    }
    this.chunks.delete(k)
  }
}

// Bake per-vertex emissive into the color attribute's third "alpha" slot would require a 4-channel
// color attribute. Simpler: write emissive color into vertex color and add a per-vertex
// "isEmissive" attribute (0 or 1). When 1, the fragment shader uses the diffuse color as emissive too.
function patchEmissiveShader(mat: THREE.MeshLambertMaterial) {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float emissive01;\nvarying float vEmissive01;`)
      .replace('#include <color_vertex>', `#include <color_vertex>\nvEmissive01 = emissive01;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vEmissive01;`)
      .replace(
        '#include <opaque_fragment>',
        // Add emissive boost: when vEmissive01 == 1, add the diffuse vertex color as emissive light.
        `#ifdef OPAQUE\ndiffuseColor.a = 1.0;\n#endif\n` +
        `vec3 emissiveExtra = vColor * vEmissive01 * 1.6;\n` +
        `gl_FragColor = vec4(outgoingLight + emissiveExtra, diffuseColor.a);\n`
      )
  }
}

// Ridge-shaped terrain accent: turns smooth FBM into sharper ridges/valleys.
function ridge(x: number, z: number): number {
  const n = fbm2D(x * RIDGE_SCALE, z * RIDGE_SCALE, SEED ^ 0x3D6E, 3)
  const r = 1 - Math.abs(n - 0.5) * 2
  return r * r
}

type WonderKind = 'none' | 'ziggurat' | 'obelisk' | 'arch' | 'megatree' | 'spire'

function wonderForChunk(cx: number, cz: number): WonderKind {
  // ~22% of chunks carry a wonder. Keep deterministic per (cx, cz).
  const roll = hash01(cx, cz, SEED ^ 0xB1D8)
  if (roll > 0.22) return 'none'
  // Pick which kind based on a second hash.
  const pick = hash01(cx, cz, SEED ^ 0x77AA)
  if (pick < 0.22) return 'ziggurat'
  if (pick < 0.46) return 'obelisk'
  if (pick < 0.62) return 'arch'
  if (pick < 0.80) return 'megatree'
  return 'spire'
}

function medianBase(groundY: number[][], lx0: number, lz0: number, w: number, d: number): number {
  const samples: number[] = []
  for (let lx = lx0; lx < lx0 + w; lx++) {
    for (let lz = lz0; lz < lz0 + d; lz++) {
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
      samples.push(groundY[lx][lz])
    }
  }
  if (samples.length === 0) return SEA_LEVEL
  samples.sort((a, b) => a - b)
  return samples[Math.floor(samples.length / 2)]
}

function placeZiggurat(c: Chunk, groundY: number[][]) {
  const cxLocal = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xA001) * 6) // 4..9
  const czLocal = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xA002) * 6)
  const baseW = 12
  const base = medianBase(groundY, cxLocal - baseW / 2, czLocal - baseW / 2, baseW, baseW)
  if (base <= SEA_LEVEL) return
  const tiers = 5
  const tierH = 4
  const dark = hash01(c.cx, c.cz, SEED ^ 0xA003) > 0.5
  const wall = dark ? CONCRETE_DARK : CONCRETE_LIGHT

  for (let t = 0; t < tiers; t++) {
    const half = Math.floor(baseW / 2) - t * 2
    if (half <= 0) break
    const y0 = base + 1 + t * tierH
    for (let dy = 0; dy < tierH; dy++) {
      const y = y0 + dy
      for (let dx = -half; dx <= half; dx++) {
        for (let dz = -half; dz <= half; dz++) {
          const lx = cxLocal + dx, lz = czLocal + dz
          if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
          if (y < 0 || y >= CHUNK_HEIGHT) continue
          // Hollow interior on the top face of each tier — leave a thin shell.
          const isEdge = dx === -half || dx === half || dz === -half || dz === half
          if (dy === tierH - 1) {
            c.set(lx, y, lz, ROOF)
          } else if (isEdge) {
            // Window slits halfway up each tier.
            const lit = (y - y0) === Math.floor(tierH / 2) && ((dx + dz) % 2 === 0)
            if (lit) {
              const pick = LIT_WINDOWS[(t + lx + lz) % LIT_WINDOWS.length]
              c.set(lx, y, lz, pick)
            } else {
              c.set(lx, y, lz, wall)
            }
          } else if (dy === 0) {
            // Floor of this tier — also wall so the structure has continuous internal support.
            c.set(lx, y, lz, wall)
          }
        }
      }
    }
    if (t === tiers - 1) {
      // Capstone: a single lit bulb on top.
      const cap = base + 1 + tiers * tierH
      if (cap < CHUNK_HEIGHT) c.set(cxLocal, cap, czLocal, LAMP_BULB)
    }
  }
}

function placeObelisk(c: Chunk, groundY: number[][]) {
  const cxLocal = 3 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xB001) * 9)
  const czLocal = 3 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xB002) * 9)
  const base = medianBase(groundY, cxLocal - 1, czLocal - 1, 2, 2)
  if (base <= SEA_LEVEL) return
  const height = 28 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xB003) * 14) // 28..41
  const dark = hash01(c.cx, c.cz, SEED ^ 0xB004) > 0.5
  const wall = dark ? CONCRETE_DARK : CONCRETE_LIGHT

  for (let dy = 1; dy <= height; dy++) {
    const y = base + dy
    if (y >= CHUNK_HEIGHT) break
    // 2x2 column most of the way, taper to 1x1 in the top 4.
    const taper = dy > height - 4
    if (taper) {
      c.set(cxLocal, y, czLocal, wall)
    } else {
      for (let ox = 0; ox <= 1; ox++) for (let oz = 0; oz <= 1; oz++) {
        c.set(cxLocal + ox, y, czLocal + oz, wall)
      }
    }
  }
  // Pinnacle lamp.
  const topY = base + height + 1
  if (topY < CHUNK_HEIGHT - 1) {
    c.set(cxLocal, topY, czLocal, LAMP_BULB)
  }
  // A few lit window glints partway up.
  const litColor = LIT_WINDOWS[Math.floor(hash01(c.cx, c.cz, SEED ^ 0xB005) * LIT_WINDOWS.length) % LIT_WINDOWS.length]
  const midY = base + Math.floor(height * 0.55)
  if (midY < CHUNK_HEIGHT - 1) c.set(cxLocal, midY, czLocal, litColor)
}

function placeArch(c: Chunk, groundY: number[][]) {
  const orient = hash01(c.cx, c.cz, SEED ^ 0xC001) > 0.5 ? 'x' : 'z'
  const w = 11 // arch span
  const cxLocal = orient === 'x' ? 2 : 6 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xC002) * 4)
  const czLocal = orient === 'z' ? 2 : 6 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xC003) * 4)
  const dark = hash01(c.cx, c.cz, SEED ^ 0xC004) > 0.5
  const wall = dark ? CONCRETE_DARK : CONCRETE_LIGHT

  // Use ground at the arch's mid-point for the base.
  const midLx = orient === 'x' ? cxLocal + Math.floor(w / 2) : cxLocal
  const midLz = orient === 'z' ? czLocal + Math.floor(w / 2) : czLocal
  if (midLx < 0 || midLx >= CHUNK_SIZE || midLz < 0 || midLz >= CHUNK_SIZE) return
  const base = groundY[midLx][midLz]
  if (base <= SEA_LEVEL) return

  const thickness = 2
  const pierH = 9
  const archH = 6 // semi-circle radius
  // Two piers + a semi-circular bridge.
  for (let i = 0; i < w; i++) {
    const lx = orient === 'x' ? cxLocal + i : cxLocal
    const lz = orient === 'z' ? czLocal + i : czLocal
    if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue

    // Piers at the two ends.
    if (i < thickness || i >= w - thickness) {
      for (let dy = 1; dy <= pierH; dy++) {
        const y = base + dy
        if (y >= CHUNK_HEIGHT) break
        c.set(lx, y, lz, wall)
      }
    }
    // Semi-circle arch overhead.
    const span = w - thickness * 2 - 1
    if (i >= thickness && i <= w - 1 - thickness) {
      const t = (i - thickness) / span
      const u = (t - 0.5) * 2 // -1..1 across span
      const archY = Math.round(base + pierH + archH * Math.sqrt(Math.max(0, 1 - u * u)))
      const slabY = base + pierH + archH
      // Drop a 1-thick slab from archY up to slabY to form a flat top + curved underside.
      for (let y = archY; y <= slabY; y++) {
        if (y >= CHUNK_HEIGHT) break
        c.set(lx, y, lz, wall)
      }
    }
  }
  // Lit windows in each pier.
  const litColor = LIT_WINDOWS[Math.floor(hash01(c.cx, c.cz, SEED ^ 0xC005) * LIT_WINDOWS.length) % LIT_WINDOWS.length]
  const midPierY = base + 4
  if (midPierY < CHUNK_HEIGHT) {
    const lxA = orient === 'x' ? cxLocal : cxLocal
    const lzA = orient === 'z' ? czLocal : czLocal
    const lxB = orient === 'x' ? cxLocal + w - 1 : cxLocal
    const lzB = orient === 'z' ? czLocal + w - 1 : czLocal
    if (lxA >= 0 && lxA < CHUNK_SIZE && lzA >= 0 && lzA < CHUNK_SIZE) c.set(lxA, midPierY, lzA, litColor)
    if (lxB >= 0 && lxB < CHUNK_SIZE && lzB >= 0 && lzB < CHUNK_SIZE) c.set(lxB, midPierY, lzB, litColor)
  }
}

function placeMegaTree(c: Chunk, groundY: number[][]) {
  const cxLocal = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xD001) * 8)
  const czLocal = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xD002) * 8)
  const base = groundY[cxLocal][czLocal]
  if (base <= SEA_LEVEL) return
  const trunkH = 18 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xD003) * 10)
  // 2x2 trunk.
  for (let dy = 1; dy <= trunkH; dy++) {
    const y = base + dy
    if (y >= CHUNK_HEIGHT) break
    for (let ox = 0; ox <= 1; ox++) for (let oz = 0; oz <= 1; oz++) {
      c.set(cxLocal + ox, y, czLocal + oz, WOOD)
    }
  }
  // Big leafy canopy (radius 4, two layers).
  const canopyY = base + trunkH
  for (let dy = -1; dy <= 2; dy++) {
    const y = canopyY + dy
    if (y >= CHUNK_HEIGHT) break
    const r = dy === 2 ? 1 : dy === -1 ? 3 : 4
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const lx = cxLocal + dx, lz = czLocal + dz
        if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
        if (dx * dx + dz * dz > r * r) continue
        if (c.get(lx, y, lz) === AIR) c.set(lx, y, lz, LEAVES)
      }
    }
  }
  // Sprinkle flowers in canopy.
  const fseed = Math.floor(hash01(c.cx, c.cz, SEED ^ 0xD004) * 1000)
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      const lx = cxLocal + dx, lz = czLocal + dz
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
      const fr = hash01(c.cx * 11 + lx, c.cz * 11 + lz, SEED ^ 0xD005)
      if (fr > 0.85 && c.get(lx, canopyY + 1, lz) === LEAVES) {
        c.set(lx, canopyY + 1, lz, FLOWER_BLOCKS[(fseed + lx + lz) % FLOWER_BLOCKS.length])
      }
    }
  }
}

function placeSpire(c: Chunk, groundY: number[][]) {
  const cxLocal = 3 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xE001) * 9)
  const czLocal = 3 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xE002) * 9)
  const base = medianBase(groundY, cxLocal - 2, czLocal - 2, 4, 4)
  if (base <= SEA_LEVEL) return
  const totalH = 36 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xE003) * 14) // 36..49
  const dark = hash01(c.cx, c.cz, SEED ^ 0xE004) > 0.5
  const wall = dark ? CONCRETE_DARK : CONCRETE_LIGHT
  // Telescoping spire: 4x4 -> 3x3 -> 2x2 -> 1x1.
  const sections = [
    { from: 1, to: Math.floor(totalH * 0.45), size: 2 },
    { from: Math.floor(totalH * 0.45) + 1, to: Math.floor(totalH * 0.75), size: 1 },
    { from: Math.floor(totalH * 0.75) + 1, to: totalH, size: 0 },
  ]
  for (const sec of sections) {
    for (let dy = sec.from; dy <= sec.to; dy++) {
      const y = base + dy
      if (y >= CHUNK_HEIGHT) break
      const half = sec.size
      for (let dx = -half; dx <= half; dx++) {
        for (let dz = -half; dz <= half; dz++) {
          const lx = cxLocal + dx, lz = czLocal + dz
          if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
          const isEdge = dx === -half || dx === half || dz === -half || dz === half
          if (sec.size === 0 || isEdge) {
            // Lit windows on the bigger section, plain wall higher up.
            if (sec.size === 2 && (dy % 4 === 1) && (dx === -half || dx === half) && dz === 0) {
              const pick = LIT_WINDOWS[(lx + lz) % LIT_WINDOWS.length]
              c.set(lx, y, lz, pick)
            } else {
              c.set(lx, y, lz, wall)
            }
          }
        }
      }
    }
  }
  // Tip lamp.
  if (base + totalH + 1 < CHUNK_HEIGHT) c.set(cxLocal, base + totalH + 1, czLocal, LAMP_BULB)
}

// Sky archipelago: bigger, more dramatic floating islands at multiple altitudes,
// often topped with a small monument/spire so flight reads "go up and explore."
function placeFloatingIsland(c: Chunk) {
  const roll = hash01(c.cx, c.cz, SEED ^ 0xF10A7)
  if (roll < 0.62) return

  const cellX = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xF10B1) * 8)
  const cellZ = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xF10C2) * 8)
  const radius = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xF10D3) * 5) // 4..8
  const altitude = 50 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xF10E4) * 36) // 50..85
  const flavor = hash01(c.cx, c.cz, SEED ^ 0xF10F5)

  // Disc body: grass on top, dirt mid, stone taper below — irregular noise modulates the rim
  // so islands look hand-torn rather than perfectly circular.
  for (let lx = cellX - radius; lx <= cellX + radius; lx++) {
    for (let lz = cellZ - radius; lz <= cellZ + radius; lz++) {
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
      const dx = lx - cellX
      const dz = lz - cellZ
      const r2 = dx * dx + dz * dz
      const rimNoise = hash01(c.cx * 9 + lx, c.cz * 9 + lz, SEED ^ 0x1B1A) * 1.4
      const effective = (radius - rimNoise) * (radius - rimNoise)
      if (r2 > effective) continue
      const depth = Math.max(2, Math.floor(radius - Math.sqrt(r2) + 1))
      for (let dy = 0; dy < depth; dy++) {
        const ly = altitude - dy
        if (ly < 0 || ly >= CHUNK_HEIGHT) continue
        const block = dy === 0 ? GRASS : (dy < depth - 1 ? DIRT : STONE)
        if (c.get(lx, ly, lz) === AIR) c.set(lx, ly, lz, block)
      }
      // Hanging vines beneath the rim.
      if (r2 >= (radius - 2) * (radius - 2)) {
        const vineLen = 2 + Math.floor(hash01(c.cx * 7 + lx, c.cz * 7 + lz, SEED ^ 0x1ABE) * 5)
        for (let v = 1; v <= vineLen; v++) {
          const ly = altitude - depth - v + 1
          if (ly < 0) break
          if (c.get(lx, ly, lz) === AIR) c.set(lx, ly, lz, LEAVES)
        }
      }
    }
  }

  // Top decor varies by flavor.
  if (flavor < 0.3) {
    // A small tree.
    placeTree(c, cellX, altitude + 1, cellZ)
  } else if (flavor < 0.55) {
    // A standing monolith on the island.
    const h = 6 + Math.floor(flavor * 12)
    const wall = flavor > 0.45 ? CONCRETE_DARK : CONCRETE_LIGHT
    for (let dy = 1; dy <= h; dy++) {
      const y = altitude + dy
      if (y >= CHUNK_HEIGHT) break
      c.set(cellX, y, cellZ, wall)
    }
    if (altitude + h + 1 < CHUNK_HEIGHT) c.set(cellX, altitude + h + 1, cellZ, LAMP_BULB)
  } else if (flavor < 0.8) {
    // A two-tier ringed plinth with a lit core.
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const lx = cellX + dx, lz = cellZ + dz
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
      if (altitude + 1 < CHUNK_HEIGHT) c.set(lx, altitude + 1, lz, CONCRETE_LIGHT)
    }
    if (altitude + 2 < CHUNK_HEIGHT) c.set(cellX, altitude + 2, cellZ, CONCRETE_DARK)
    const pick = LIT_WINDOWS[Math.floor(flavor * 100) % LIT_WINDOWS.length]
    if (altitude + 3 < CHUNK_HEIGHT) c.set(cellX, altitude + 3, cellZ, pick)
  } else {
    // A taller spire reaching higher into the sky.
    const h = 10 + Math.floor(flavor * 12)
    for (let dy = 1; dy <= h; dy++) {
      const y = altitude + dy
      if (y >= CHUNK_HEIGHT) break
      c.set(cellX, y, cellZ, CONCRETE_LIGHT)
    }
    if (altitude + h + 1 < CHUNK_HEIGHT) c.set(cellX, altitude + h + 1, cellZ, LAMP_BULB)
  }

  // Sprinkle flowers around the disc edge.
  for (let lx = cellX - radius; lx <= cellX + radius; lx++) {
    for (let lz = cellZ - radius; lz <= cellZ + radius; lz++) {
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
      const dx = lx - cellX
      const dz = lz - cellZ
      const r2 = dx * dx + dz * dz
      if (r2 > radius * radius || r2 < (radius - 1) * (radius - 1)) continue
      const fr = hash01(c.cx * 13 + lx, c.cz * 13 + lz, SEED ^ 0xD15C0)
      if (fr > 0.7 && c.get(lx, altitude + 1, lz) === AIR) {
        const pick = FLOWER_BLOCKS[Math.floor(fr * 1000) % FLOWER_BLOCKS.length]
        c.set(lx, altitude + 1, lz, pick)
      }
    }
  }
}

function generateChunk(c: Chunk) {
  const baseX = c.cx * CHUNK_SIZE
  const baseZ = c.cz * CHUNK_SIZE
  // Pass 1: wild terrain — FBM + ridged accent gives mountains, valleys, mesa shelves.
  const groundY: number[][] = []
  for (let lx = 0; lx < CHUNK_SIZE; lx++) {
    groundY.push([])
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wx = baseX + lx
      const wz = baseZ + lz
      const n = fbm2D(wx * NOISE_SCALE, wz * NOISE_SCALE, SEED, 4)
      const r = ridge(wx, wz)
      let h = Math.floor(BASE_HEIGHT + (n - 0.5) * 2 * HEIGHT_AMPLITUDE + (r - 0.4) * RIDGE_AMP)
      const top = Math.max(1, Math.min(CHUNK_HEIGHT - 6, h))
      groundY[lx].push(top)

      for (let y = 0; y <= top; y++) {
        let block: number
        if (y === 0) block = STONE
        else if (top > SEA_LEVEL + 14 && y > top - 2) block = STONE // exposed rocky peaks
        else if (y < top - 3) block = STONE
        else if (y < top) block = DIRT
        else if (top <= SEA_LEVEL + 1) block = SAND
        else block = GRASS
        c.set(lx, y, lz, block)
      }

      // Scatter flowers + trees on grassy ground (not on peaks, not on beach).
      if (top > SEA_LEVEL + 1 && top < SEA_LEVEL + 14 && top < CHUNK_HEIGHT - 6) {
        const roll = hash01(wx, wz, SEED ^ 0xABCDEF)
        if (roll > 0.987 && lx >= 2 && lx < CHUNK_SIZE - 2 && lz >= 2 && lz < CHUNK_SIZE - 2) {
          placeTree(c, lx, top + 1, lz)
        } else {
          const flowerRoll = hash01(wx, wz, SEED ^ 0x4F10E2)
          if (flowerRoll > 0.94) {
            const pick = Math.floor(hash01(wx, wz, SEED ^ 0xC01032) * FLOWER_BLOCKS.length)
            c.set(lx, top + 1, lz, FLOWER_BLOCKS[Math.min(pick, FLOWER_BLOCKS.length - 1)])
          }
        }
      }
    }
  }

  // Pass 2: one wonder per chunk (sometimes).
  const kind = wonderForChunk(c.cx, c.cz)
  if (kind === 'ziggurat') placeZiggurat(c, groundY)
  else if (kind === 'obelisk') placeObelisk(c, groundY)
  else if (kind === 'arch') placeArch(c, groundY)
  else if (kind === 'megatree') placeMegaTree(c, groundY)
  else if (kind === 'spire') placeSpire(c, groundY)

  // Pass 3: sky archipelago — much more common than before, dramatic mid-altitude floaters.
  placeFloatingIsland(c)
}

function placeTree(c: Chunk, lx: number, ly: number, lz: number) {
  const trunkHeight = 4
  for (let i = 0; i < trunkHeight; i++) {
    c.set(lx, ly + i, lz, WOOD)
  }
  const cy = ly + trunkHeight
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        const d2 = dx * dx + dz * dz + dy * dy
        if (d2 > 5) continue
        const tx = lx + dx
        const ty = cy + dy
        const tz = lz + dz
        if (c.get(tx, ty, tz) === AIR) c.set(tx, ty, tz, LEAVES)
      }
    }
  }
  c.set(lx, cy + 1, lz, LEAVES)
}

// 6 face directions: +x, -x, +y, -y, +z, -z
const FACES: { dir: [number, number, number]; corners: [number, number, number][]; normal: [number, number, number]; faceType: 'top' | 'side' | 'bottom' }[] = [
  { dir: [1, 0, 0],  normal: [1, 0, 0],  faceType: 'side',
    corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
  { dir: [-1, 0, 0], normal: [-1, 0, 0], faceType: 'side',
    corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { dir: [0, 1, 0],  normal: [0, 1, 0],  faceType: 'top',
    corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
  { dir: [0, -1, 0], normal: [0, -1, 0], faceType: 'bottom',
    corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { dir: [0, 0, 1],  normal: [0, 0, 1],  faceType: 'side',
    corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { dir: [0, 0, -1], normal: [0, 0, -1], faceType: 'side',
    corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
]

function colorFor(block: number, faceType: 'top' | 'side' | 'bottom'): [number, number, number] {
  const cols = COLORS[block]
  const hex = faceType === 'top' ? cols[0] : faceType === 'side' ? cols[1] : cols[2]
  const r = ((hex >> 16) & 0xff) / 255
  const g = ((hex >> 8) & 0xff) / 255
  const b = (hex & 0xff) / 255
  return [r, g, b]
}

function neighborBlock(world: World, c: Chunk, lx: number, ly: number, lz: number): number {
  if (lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
    return c.get(lx, ly, lz)
  }
  if (ly < 0 || ly >= CHUNK_HEIGHT) return AIR
  const wx = c.cx * CHUNK_SIZE + lx
  const wz = c.cz * CHUNK_SIZE + lz
  return world.getBlock(wx, ly, wz)
}

function buildChunkGeometry(world: World, c: Chunk): THREE.BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const emissive: number[] = []
  const indices: number[] = []
  let vert = 0

  for (let ly = 0; ly < CHUNK_HEIGHT; ly++) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const block = c.get(lx, ly, lz)
        if (block === AIR) continue
        // Lamp posts are rendered as thin pillar geometry rather than full cubes.
        if (block === LAMP_POST) {
          emitLampPost(positions, normals, colors, emissive, indices, lx, ly, lz, { count: vert })
          vert = indices.length === 0 ? 0 : positions.length / 3
          continue
        }
        for (const f of FACES) {
          const nx = lx + f.dir[0]
          const ny = ly + f.dir[1]
          const nz = lz + f.dir[2]
          const nb = neighborBlock(world, c, nx, ny, nz)
          if (!isTransparent(nb)) continue
          if (nb === LEAVES && block === LEAVES) continue

          const col = colorFor(block, f.faceType)
          const em = EMISSIVE.has(block) ? 1 : 0
          for (const [cx, cy, cz] of f.corners) {
            positions.push(lx + cx, ly + cy, lz + cz)
            normals.push(f.normal[0], f.normal[1], f.normal[2])
            colors.push(col[0], col[1], col[2])
            emissive.push(em)
          }
          indices.push(vert, vert + 1, vert + 2, vert, vert + 2, vert + 3)
          vert += 4
        }
      }
    }
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geom.setAttribute('emissive01', new THREE.Float32BufferAttribute(emissive, 1))
  geom.setIndex(indices)
  geom.computeBoundingSphere()
  return geom
}

// Lamp post as a slim 0.2-wide pillar centered in the cell.
function emitLampPost(
  positions: number[], normals: number[], colors: number[], emissive: number[], indices: number[],
  lx: number, ly: number, lz: number, vc: { count: number },
) {
  const col = colorFor(LAMP_POST, 'side')
  const r = 0.1
  const cx = lx + 0.5
  const cz = lz + 0.5
  const x0 = cx - r, x1 = cx + r
  const z0 = cz - r, z1 = cz + r
  const y0 = ly, y1 = ly + 1
  // Four side faces of the pillar; skip top/bottom (lamp above sits on top).
  const pillarFaces: { corners: [number, number, number][]; normal: [number, number, number] }[] = [
    { normal: [1, 0, 0],  corners: [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]] },
    { normal: [-1, 0, 0], corners: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]] },
    { normal: [0, 0, 1],  corners: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
    { normal: [0, 0, -1], corners: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]] },
  ]
  let vert = vc.count
  for (const f of pillarFaces) {
    for (const [px, py, pz] of f.corners) {
      positions.push(px, py, pz)
      normals.push(f.normal[0], f.normal[1], f.normal[2])
      colors.push(col[0], col[1], col[2])
      emissive.push(0)
    }
    indices.push(vert, vert + 1, vert + 2, vert, vert + 2, vert + 3)
    vert += 4
  }
  vc.count = vert
}

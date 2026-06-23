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

const SEA_LEVEL = 28
const BASE_HEIGHT = 30
const HEIGHT_AMPLITUDE = 18
const NOISE_SCALE = 0.018

const CITY_RADIUS = 220
const CITY_FALLOFF = 90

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
    this.rebuildDirty(dirty)
    return colors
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

function cityDensity(wx: number, wz: number): number {
  const r = Math.hypot(wx, wz)
  if (r < CITY_RADIUS - CITY_FALLOFF) return 1.0
  if (r > CITY_RADIUS) return 0.0
  const t = 1.0 - (r - (CITY_RADIUS - CITY_FALLOFF)) / CITY_FALLOFF
  return Math.max(0, Math.min(1, t))
}

// Roads form a 32-unit grid (8 chunks would be too wide). Width = 3 blocks, asphalt + a line down the middle.
const ROAD_GRID = 32
const ROAD_WIDTH = 3

function isRoadCell(wx: number, wz: number): boolean {
  const half = Math.floor(ROAD_WIDTH / 2)
  // road tiles on lines x % ROAD_GRID in [-half, +half], wrapped to handle negatives
  const mx = ((wx % ROAD_GRID) + ROAD_GRID) % ROAD_GRID
  const mz = ((wz % ROAD_GRID) + ROAD_GRID) % ROAD_GRID
  return mx <= half || mx >= ROAD_GRID - half || mz <= half || mz >= ROAD_GRID - half
}

function isRoadLineCell(wx: number, wz: number): boolean {
  const mx = ((wx % ROAD_GRID) + ROAD_GRID) % ROAD_GRID
  const mz = ((wz % ROAD_GRID) + ROAD_GRID) % ROAD_GRID
  // Center-line dashes in the middle of the road
  const onXLine = mx === 0 && (mz % 4 === 0) && mz > ROAD_WIDTH && mz < ROAD_GRID - ROAD_WIDTH
  const onZLine = mz === 0 && (mx % 4 === 0) && mx > ROAD_WIDTH && mx < ROAD_GRID - ROAD_WIDTH
  return onXLine || onZLine
}

// Lamp posts at road intersection corners.
function isLampCell(wx: number, wz: number): boolean {
  const half = Math.floor(ROAD_WIDTH / 2)
  const mx = ((wx % ROAD_GRID) + ROAD_GRID) % ROAD_GRID
  const mz = ((wz % ROAD_GRID) + ROAD_GRID) % ROAD_GRID
  const justOffX = mx === half + 1 || mx === ROAD_GRID - half - 1
  const justOffZ = mz === half + 1 || mz === ROAD_GRID - half - 1
  return justOffX && justOffZ
}

interface BuildingSpec {
  cellX: number   // chunk-local x of NW corner
  cellZ: number
  width: number
  depth: number
  height: number
  dark: boolean
  litSeed: number
}

function buildingForChunk(c: Chunk): BuildingSpec | null {
  const baseX = c.cx * CHUNK_SIZE
  const baseZ = c.cz * CHUNK_SIZE
  const center = cityDensity(baseX + CHUNK_SIZE / 2, baseZ + CHUNK_SIZE / 2)
  if (center <= 0) return null

  const roll = hash01(c.cx, c.cz, SEED ^ 0xB1D8)
  // density: certain in core, sparse at edge
  if (roll > 0.05 + 0.85 * center) return null

  const w = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0x77AA) * 5) // 4..8
  const d = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0x33BB) * 5)
  // Height scales with city density — taller toward center.
  const maxH = Math.floor(10 + center * 36)
  const h = 8 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xEE12) * (maxH - 8))
  // Pick a NW corner that fits, keeping clear of chunk edges to leave room for the street grid.
  // Center the footprint, then nudge by a small deterministic offset.
  const slackX = CHUNK_SIZE - w - 2
  const slackZ = CHUNK_SIZE - d - 2
  const offX = 1 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0x1234) * Math.max(1, slackX))
  const offZ = 1 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0x5678) * Math.max(1, slackZ))
  return {
    cellX: offX,
    cellZ: offZ,
    width: w,
    depth: d,
    height: h,
    dark: hash01(c.cx, c.cz, SEED ^ 0x0FF0) > 0.55,
    litSeed: Math.floor(hash01(c.cx, c.cz, SEED ^ 0xABCD) * 0xFFFF),
  }
}

function placeBuilding(c: Chunk, spec: BuildingSpec, groundY: number[][]) {
  // Use median ground level under the footprint so we don't float on a hillside.
  const samples: number[] = []
  for (let lx = spec.cellX; lx < spec.cellX + spec.width; lx++) {
    for (let lz = spec.cellZ; lz < spec.cellZ + spec.depth; lz++) {
      samples.push(groundY[lx][lz])
    }
  }
  samples.sort((a, b) => a - b)
  const base = samples[Math.floor(samples.length / 2)]
  if (base <= SEA_LEVEL + 1) return // no buildings on beaches

  const wall = spec.dark ? CONCRETE_DARK : CONCRETE_LIGHT
  const altWindow = spec.dark ? GLASS_LIT_YELLOW : GLASS_DARK

  // Some buildings step in halfway up — narrower upper tier, terraced rooftops at the setback.
  const stepRoll = hash01(c.cx, c.cz, SEED ^ 0x71E5)
  const stepped = stepRoll > 0.55 && spec.width > 4 && spec.depth > 4 && spec.height > 14
  const stepAt = stepped ? base + Math.floor(spec.height * (0.45 + stepRoll * 0.2)) : -1
  const upperShrink = stepped ? 1 : 0
  const upperCellX = spec.cellX + upperShrink
  const upperCellZ = spec.cellZ + upperShrink
  const upperW = spec.width - upperShrink * 2
  const upperD = spec.depth - upperShrink * 2

  const top = base + spec.height

  for (let ly = base + 1; ly <= top; ly++) {
    const tierTopHalf = stepped && ly > stepAt
    const cellX = tierTopHalf ? upperCellX : spec.cellX
    const cellZ = tierTopHalf ? upperCellZ : spec.cellZ
    const w = tierTopHalf ? upperW : spec.width
    const d = tierTopHalf ? upperD : spec.depth

    for (let lx = cellX; lx < cellX + w; lx++) {
      for (let lz = cellZ; lz < cellZ + d; lz++) {
        const isEdgeX = lx === cellX || lx === cellX + w - 1
        const isEdgeZ = lz === cellZ || lz === cellZ + d - 1
        if (ly === top) {
          c.set(lx, ly, lz, ROOF)
        } else if (isEdgeX || isEdgeZ) {
          const wallRow = (ly - base) % 2 === 0
          const wallCol = ((lx + lz + spec.litSeed) % 2) === 0
          if (wallRow && wallCol && ly > base + 2) {
            const lit = hash01(c.cx * 31 + lx, c.cz * 31 + lz, SEED ^ 0x9C1E) > 0.55
            if (lit) {
              const pick = LIT_WINDOWS[(spec.litSeed + lx + lz) % LIT_WINDOWS.length]
              c.set(lx, ly, lz, pick)
            } else {
              c.set(lx, ly, lz, altWindow)
            }
          } else {
            c.set(lx, ly, lz, wall)
          }
        }
      }
    }

    // Step terrace: lay a thin roof slab where the building shrinks.
    if (stepped && ly === stepAt + 1) {
      for (let lx = spec.cellX; lx < spec.cellX + spec.width; lx++) {
        for (let lz = spec.cellZ; lz < spec.cellZ + spec.depth; lz++) {
          if (lx < cellX || lx >= cellX + w || lz < cellZ || lz >= cellZ + d) {
            // outside the upper footprint but inside the lower — that's the terrace
            const present = c.get(lx, ly, lz)
            if (present === AIR) c.set(lx, ly, lz, ROOF)
          }
        }
      }
      // Sprinkle planter leaves around the terrace edge so towers look overgrown.
      const greens = [LEAVES, LEAVES, LEAVES, FLOWER_PINK, FLOWER_YELLOW]
      for (let lx = spec.cellX; lx < spec.cellX + spec.width; lx++) {
        for (let lz = spec.cellZ; lz < spec.cellZ + spec.depth; lz++) {
          if (lx < cellX || lx >= cellX + w || lz < cellZ || lz >= cellZ + d) {
            const plant = hash01(c.cx * 17 + lx, c.cz * 17 + lz, SEED ^ 0xCAFE)
            if (plant > 0.5) {
              const pick = greens[Math.floor(plant * greens.length) % greens.length]
              if (c.get(lx, ly + 1, lz) === AIR) c.set(lx, ly + 1, lz, pick)
            }
          }
        }
      }
    }
  }

  // Vine columns: hang LEAVES down from upper edges along one face. Reads "jungle".
  const vineRoll = hash01(c.cx, c.cz, SEED ^ 0xB155)
  if (vineRoll > 0.35) {
    const face = Math.floor(vineRoll * 4) % 4
    const vineLen = 3 + Math.floor(vineRoll * 6)
    const vineStartY = top - 1
    for (let i = 0; i < vineLen; i++) {
      const ly = vineStartY - i
      if (ly <= base + 1) break
      const place = (lx: number, lz: number) => {
        if (c.get(lx, ly, lz) === AIR) c.set(lx, ly, lz, LEAVES)
      }
      if (face === 0) {
        const lz = spec.cellZ - 1
        if (lz >= 0) for (let lx = spec.cellX + 1; lx < spec.cellX + spec.width - 1; lx += 2) place(lx, lz)
      } else if (face === 1) {
        const lz = spec.cellZ + spec.depth
        if (lz < CHUNK_SIZE) for (let lx = spec.cellX + 1; lx < spec.cellX + spec.width - 1; lx += 2) place(lx, lz)
      } else if (face === 2) {
        const lx = spec.cellX - 1
        if (lx >= 0) for (let lz = spec.cellZ + 1; lz < spec.cellZ + spec.depth - 1; lz += 2) place(lx, lz)
      } else {
        const lx = spec.cellX + spec.width
        if (lx < CHUNK_SIZE) for (let lz = spec.cellZ + 1; lz < spec.cellZ + spec.depth - 1; lz += 2) place(lx, lz)
      }
    }
  }

  // Rooftop garden: drop leaves/flowers on top tier roof.
  const roofGardenRoll = hash01(c.cx, c.cz, SEED ^ 0x6A8D)
  if (roofGardenRoll > 0.4) {
    const cellX = stepped ? upperCellX : spec.cellX
    const cellZ = stepped ? upperCellZ : spec.cellZ
    const w = stepped ? upperW : spec.width
    const d = stepped ? upperD : spec.depth
    for (let lx = cellX + 1; lx < cellX + w - 1; lx++) {
      for (let lz = cellZ + 1; lz < cellZ + d - 1; lz++) {
        const r = hash01(c.cx * 23 + lx, c.cz * 23 + lz, SEED ^ 0x33A1)
        if (r > 0.65) {
          const block = r > 0.92 ? FLOWER_BLOCKS[Math.floor(r * 1000) % FLOWER_BLOCKS.length] : LEAVES
          if (c.get(lx, top + 1, lz) === AIR) c.set(lx, top + 1, lz, block)
        }
      }
    }
  }

  // Rooftop lamp on tall towers — a single yellow bulb to suggest aircraft warning lights.
  if (spec.height > 18) {
    const cxLocal = spec.cellX + Math.floor(spec.width / 2)
    const czLocal = spec.cellZ + Math.floor(spec.depth / 2)
    c.set(cxLocal, top + 1, czLocal, LAMP_POST)
    c.set(cxLocal, top + 2, czLocal, LAMP_BULB)
  }
}

// Floating island: a deterministic island of stone+grass with foliage, hovering above the chunk.
// Reads "weird modular jungle" — flight makes them reachable.
function placeFloatingIsland(c: Chunk) {
  const roll = hash01(c.cx, c.cz, SEED ^ 0xF10A7)
  // Higher chance over city footprint so the skyline gets surreal.
  const cd = cityDensity(c.cx * CHUNK_SIZE + CHUNK_SIZE / 2, c.cz * CHUNK_SIZE + CHUNK_SIZE / 2)
  const threshold = 0.85 - cd * 0.25
  if (roll < threshold) return

  const cellX = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xF10B1) * 6)
  const cellZ = 4 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xF10C2) * 6)
  const radius = 2 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xF10D3) * 3)
  const altitude = 55 + Math.floor(hash01(c.cx, c.cz, SEED ^ 0xF10E4) * 28)
  const flavor = hash01(c.cx, c.cz, SEED ^ 0xF10F5)

  // Disc body: stone underneath, grass on top, taper to a point below for a "torn-off" look.
  for (let lx = cellX - radius; lx <= cellX + radius; lx++) {
    for (let lz = cellZ - radius; lz <= cellZ + radius; lz++) {
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) continue
      const dx = lx - cellX
      const dz = lz - cellZ
      const r2 = dx * dx + dz * dz
      if (r2 > radius * radius) continue
      const depth = Math.max(1, Math.floor(radius - Math.sqrt(r2) + 1))
      for (let dy = 0; dy < depth; dy++) {
        const ly = altitude - dy
        if (ly < 0 || ly >= CHUNK_HEIGHT) continue
        const block = dy === 0 ? GRASS : (dy < depth - 1 ? DIRT : STONE)
        if (c.get(lx, ly, lz) === AIR) c.set(lx, ly, lz, block)
      }
      // Hanging vines beneath the rim.
      if (r2 >= (radius - 1) * (radius - 1)) {
        const vineLen = 2 + Math.floor(hash01(c.cx * 7 + lx, c.cz * 7 + lz, SEED ^ 0x1ABE) * 4)
        for (let v = 1; v <= vineLen; v++) {
          const ly = altitude - depth - v + 1
          if (ly < 0) break
          if (c.get(lx, ly, lz) === AIR) c.set(lx, ly, lz, LEAVES)
        }
      }
    }
  }

  // Top decor: a tree or a single lit-window lantern depending on flavor.
  if (flavor > 0.55) {
    placeTree(c, cellX, altitude + 1, cellZ)
  } else {
    // A small block-art monument: a lamp post + lit window on top.
    c.set(cellX, altitude + 1, cellZ, LAMP_POST)
    c.set(cellX, altitude + 2, cellZ, LAMP_POST)
    const litPick = LIT_WINDOWS[Math.floor(flavor * 100) % LIT_WINDOWS.length]
    c.set(cellX, altitude + 3, cellZ, litPick)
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
  // Pass 1: terrain + roads + lamps + flowers/trees in the countryside.
  const groundY: number[][] = []
  for (let lx = 0; lx < CHUNK_SIZE; lx++) {
    groundY.push([])
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wx = baseX + lx
      const wz = baseZ + lz
      const n = fbm2D(wx * NOISE_SCALE, wz * NOISE_SCALE, SEED, 4)
      let h = Math.floor(BASE_HEIGHT + (n - 0.5) * 2 * HEIGHT_AMPLITUDE)

      // Inside the city footprint, flatten the terrain to a plaza level so streets aren't crooked.
      const cd = cityDensity(wx, wz)
      if (cd > 0) {
        const plaza = SEA_LEVEL + 4
        const blend = Math.min(1, cd * 1.6)
        h = Math.round(h * (1 - blend) + plaza * blend)
      }

      const top = Math.max(1, Math.min(CHUNK_HEIGHT - 1, h))
      groundY[lx].push(top)

      const road = cd > 0.05 && isRoadCell(wx, wz)

      for (let y = 0; y <= top; y++) {
        let block: number
        if (y === 0) block = STONE
        else if (y < top - 3) block = STONE
        else if (y < top) block = DIRT
        else if (top <= SEA_LEVEL + 1) block = SAND
        else if (road) block = isRoadLineCell(wx, wz) ? ROAD_LINE : ROAD
        else block = GRASS
        c.set(lx, y, lz, block)
      }

      if (road && cd > 0.05) {
        // Lamp posts at intersection corners.
        if (isLampCell(wx, wz)) {
          c.set(lx, top + 1, lz, LAMP_POST)
          c.set(lx, top + 2, lz, LAMP_POST)
          c.set(lx, top + 3, lz, LAMP_BULB)
        }
        continue // no trees/flowers on roads
      }

      // Countryside / park decorations
      if (top > SEA_LEVEL + 1 && top < CHUNK_HEIGHT - 6) {
        const roll = hash01(wx, wz, SEED ^ 0xABCDEF)
        // Suppress trees inside dense city footprints, allow on the fringe / outside.
        const treeThresh = 0.985 + cd * 0.012
        if (roll > treeThresh && lx >= 2 && lx < CHUNK_SIZE - 2 && lz >= 2 && lz < CHUNK_SIZE - 2) {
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

  // Pass 2: building (max one per chunk for now).
  const spec = buildingForChunk(c)
  if (spec) {
    // Don't place a building over road cells — bail if any footprint cell is a road.
    let blocked = false
    for (let lx = spec.cellX; lx < spec.cellX + spec.width && !blocked; lx++) {
      for (let lz = spec.cellZ; lz < spec.cellZ + spec.depth && !blocked; lz++) {
        const wx = baseX + lx
        const wz = baseZ + lz
        if (cityDensity(wx, wz) > 0.05 && isRoadCell(wx, wz)) blocked = true
      }
    }
    if (!blocked) placeBuilding(c, spec, groundY)
  }

  // Pass 3: floating sky island (sometimes).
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

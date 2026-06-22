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

export const CHUNK_SIZE = 16
export const CHUNK_HEIGHT = 80
export const SEED = 0xC0B838

const SEA_LEVEL = 28
const BASE_HEIGHT = 30
const HEIGHT_AMPLITUDE = 18
const NOISE_SCALE = 0.018

// top, side, bottom (linear sRGB hex)
// Monochrome palette — makeacompany.ai brand: white/black with color splashes via flowers.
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
}

const FLOWER_BLOCKS = [FLOWER_RED, FLOWER_YELLOW, FLOWER_CYAN, FLOWER_PINK]

function isFlower(b: number): boolean {
  return b >= FLOWER_RED && b <= FLOWER_PINK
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

export class World {
  chunks = new Map<string, Chunk>()
  scene: THREE.Scene
  material: THREE.Material

  constructor(scene: THREE.Scene) {
    this.scene = scene
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true })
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
    this.chunks.set(k, c)
    return c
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
    return b !== AIR && b !== LEAVES && !isFlower(b)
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

function generateChunk(c: Chunk) {
  const baseX = c.cx * CHUNK_SIZE
  const baseZ = c.cz * CHUNK_SIZE
  for (let lx = 0; lx < CHUNK_SIZE; lx++) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wx = baseX + lx
      const wz = baseZ + lz
      const n = fbm2D(wx * NOISE_SCALE, wz * NOISE_SCALE, SEED, 4)
      const h = Math.floor(BASE_HEIGHT + (n - 0.5) * 2 * HEIGHT_AMPLITUDE)
      const top = Math.max(1, Math.min(CHUNK_HEIGHT - 1, h))

      for (let y = 0; y <= top; y++) {
        let block: number
        if (y === 0) block = STONE
        else if (y < top - 3) block = STONE
        else if (y < top) block = DIRT
        else block = top <= SEA_LEVEL + 1 ? SAND : GRASS
        c.set(lx, y, lz, block)
      }
      // Trees: place a tree if grass top and roll passes.
      if (top > SEA_LEVEL + 1 && top < CHUNK_HEIGHT - 6) {
        const roll = hash01(wx, wz, SEED ^ 0xABCDEF)
        if (roll > 0.985 && lx >= 2 && lx < CHUNK_SIZE - 2 && lz >= 2 && lz < CHUNK_SIZE - 2) {
          placeTree(c, lx, top + 1, lz)
        } else {
          // Flowers: rare colored splashes on grass.
          const flowerRoll = hash01(wx, wz, SEED ^ 0x4F10E2)
          if (flowerRoll > 0.94) {
            const pick = Math.floor(hash01(wx, wz, SEED ^ 0xC01032) * FLOWER_BLOCKS.length)
            c.set(lx, top + 1, lz, FLOWER_BLOCKS[Math.min(pick, FLOWER_BLOCKS.length - 1)])
          }
        }
      }
    }
  }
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
// Each face has 4 corner offsets and a normal, vertices wound CCW from outside.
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
  const indices: number[] = []
  let vert = 0

  for (let ly = 0; ly < CHUNK_HEIGHT; ly++) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const block = c.get(lx, ly, lz)
        if (block === AIR) continue
        for (const f of FACES) {
          const nx = lx + f.dir[0]
          const ny = ly + f.dir[1]
          const nz = lz + f.dir[2]
          const nb = neighborBlock(world, c, nx, ny, nz)
          // Cull face if neighbor is solid opaque.
          if (nb !== AIR && nb !== LEAVES && !isFlower(nb)) continue
          // Leaves don't cull against themselves on adjacent faces.
          if (nb === LEAVES && block === LEAVES) continue

          const col = colorFor(block, f.faceType)
          for (const [cx, cy, cz] of f.corners) {
            positions.push(lx + cx, ly + cy, lz + cz)
            normals.push(f.normal[0], f.normal[1], f.normal[2])
            colors.push(col[0], col[1], col[2])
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
  geom.setIndex(indices)
  geom.computeBoundingSphere()
  return geom
}

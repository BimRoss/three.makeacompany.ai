// Deterministic 2D value noise. No allocations in the hot path.

function hash2(x: number, z: number, seed: number) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263) + Math.imul(seed | 0, 1442695040)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h = h ^ (h >>> 16)
  return (h >>> 0) / 4294967295
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function smooth(t: number) {
  return t * t * (3 - 2 * t)
}

export function valueNoise2D(x: number, z: number, seed: number) {
  const x0 = Math.floor(x)
  const z0 = Math.floor(z)
  const fx = x - x0
  const fz = z - z0
  const a = hash2(x0, z0, seed)
  const b = hash2(x0 + 1, z0, seed)
  const c = hash2(x0, z0 + 1, seed)
  const d = hash2(x0 + 1, z0 + 1, seed)
  const sx = smooth(fx)
  const sz = smooth(fz)
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sz)
}

export function fbm2D(x: number, z: number, seed: number, octaves = 4) {
  let total = 0
  let amp = 1
  let freq = 1
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    total += valueNoise2D(x * freq, z * freq, seed + i * 131) * amp
    norm += amp
    amp *= 0.5
    freq *= 2
  }
  return total / norm
}

export function hash01(x: number, z: number, seed: number) {
  return hash2(x, z, seed)
}

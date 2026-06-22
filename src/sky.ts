import * as THREE from 'three'

// Splash palette — the only color in the otherwise monochrome world.
const SPLASH_COLORS = [0xE63946, 0xFFD23F, 0x2EC4F1, 0xFF6FB3, 0x6BCB77]

const WANDER_RADIUS = 120
const BALLOON_ALT_RANGE: [number, number] = [55, 80]
const PLANE_ALT_RANGE: [number, number] = [70, 95]

interface SkyEntity {
  group: THREE.Group
  velocity: THREE.Vector3
  bobPhase: number
  altitude: number
}

export class Sky {
  scene: THREE.Scene
  entities: SkyEntity[] = []
  private player: THREE.Vector3

  constructor(scene: THREE.Scene, playerPosition: THREE.Vector3) {
    this.scene = scene
    this.player = playerPosition
  }

  populate(balloonCount = 5, planeCount = 3) {
    for (let i = 0; i < balloonCount; i++) {
      const color = SPLASH_COLORS[i % SPLASH_COLORS.length]
      const g = makeBalloon(color)
      const e = this.placeNew(g, BALLOON_ALT_RANGE, 1.6)
      this.entities.push(e)
    }
    for (let i = 0; i < planeCount; i++) {
      const color = SPLASH_COLORS[(i + 2) % SPLASH_COLORS.length]
      const g = makePlane(color)
      const e = this.placeNew(g, PLANE_ALT_RANGE, 8.5)
      this.entities.push(e)
    }
  }

  update(dt: number, now: number) {
    for (const e of this.entities) {
      e.group.position.x += e.velocity.x * dt
      e.group.position.z += e.velocity.z * dt
      e.group.position.y = e.altitude + Math.sin(now * 0.0008 + e.bobPhase) * 0.8

      // Orient plane/balloon toward travel direction.
      const heading = Math.atan2(e.velocity.x, e.velocity.z)
      e.group.rotation.y = heading

      const dx = e.group.position.x - this.player.x
      const dz = e.group.position.z - this.player.z
      const distSq = dx * dx + dz * dz
      if (distSq > WANDER_RADIUS * WANDER_RADIUS) {
        // Wrap to the opposite side so it loops back through view.
        e.group.position.x = this.player.x - dx
        e.group.position.z = this.player.z - dz
      }
    }
  }

  private placeNew(group: THREE.Group, altRange: [number, number], speed: number): SkyEntity {
    const angle = Math.random() * Math.PI * 2
    const r = WANDER_RADIUS * (0.4 + Math.random() * 0.5)
    group.position.set(
      this.player.x + Math.cos(angle) * r,
      altRange[0] + Math.random() * (altRange[1] - altRange[0]),
      this.player.z + Math.sin(angle) * r,
    )
    const dir = Math.random() * Math.PI * 2
    const velocity = new THREE.Vector3(Math.cos(dir) * speed, 0, Math.sin(dir) * speed)
    this.scene.add(group)
    return {
      group,
      velocity,
      bobPhase: Math.random() * Math.PI * 2,
      altitude: group.position.y,
    }
  }
}

function makeBalloon(color: number): THREE.Group {
  const g = new THREE.Group()

  // Envelope (the balloon).
  const envelope = new THREE.Mesh(
    new THREE.SphereGeometry(2.4, 18, 14),
    new THREE.MeshLambertMaterial({ color }),
  )
  envelope.scale.set(1, 1.25, 1)
  envelope.position.y = 3
  g.add(envelope)

  // Black stripes — vertical bands by stacking thin tori.
  for (let i = -2; i <= 2; i++) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(2.3 * Math.cos(i * 0.35), 0.06, 6, 24),
      new THREE.MeshLambertMaterial({ color: 0x111111 }),
    )
    ring.position.y = 3 + i * 0.7
    ring.rotation.x = Math.PI / 2
    g.add(ring)
  }

  // Ropes — four thin lines.
  const ropeMat = new THREE.LineBasicMaterial({ color: 0x111111 })
  for (const [sx, sz] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(sx, 0.4, sz),
      new THREE.Vector3(sx * 1.4, 1.1, sz * 1.4),
    ])
    g.add(new THREE.Line(geo, ropeMat))
  }

  // Basket.
  const basket = new THREE.Mesh(
    new THREE.BoxGeometry(1.2, 0.8, 1.2),
    new THREE.MeshLambertMaterial({ color: 0x222222 }),
  )
  basket.position.y = 0
  g.add(basket)

  return g
}

// Forward direction for planes is +Z (matches Sky.update heading = atan2(vx, vz)).
function makePlane(color: number): THREE.Group {
  const g = new THREE.Group()

  // Fuselage.
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 4),
    new THREE.MeshLambertMaterial({ color: 0xF0F0F0 }),
  )
  g.add(body)

  // Wings.
  const wing = new THREE.Mesh(
    new THREE.BoxGeometry(5, 0.18, 1),
    new THREE.MeshLambertMaterial({ color }),
  )
  wing.position.y = 0.1
  g.add(wing)

  // Tail (at -Z, the back).
  const tail = new THREE.Mesh(
    new THREE.BoxGeometry(2, 0.15, 0.6),
    new THREE.MeshLambertMaterial({ color }),
  )
  tail.position.set(0, 0.3, -1.9)
  g.add(tail)
  const fin = new THREE.Mesh(
    new THREE.BoxGeometry(0.15, 0.8, 0.6),
    new THREE.MeshLambertMaterial({ color }),
  )
  fin.position.set(0, 0.6, -1.9)
  g.add(fin)

  // Nose cone (at +Z, the front).
  const nose = new THREE.Mesh(
    new THREE.ConeGeometry(0.5, 0.8, 16),
    new THREE.MeshLambertMaterial({ color: 0x111111 }),
  )
  nose.position.set(0, 0, 2.3)
  nose.rotation.x = Math.PI / 2
  g.add(nose)

  // Trailing banner behind the plane (-Z direction).
  const banner = makeBanner('makeacompany.ai', color)
  banner.position.set(0, 0, -6)
  g.add(banner)

  // Tether rope from tail to banner.
  const ropeGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, -2),
    new THREE.Vector3(0, 0, -4.2),
  ])
  g.add(new THREE.Line(ropeGeo, new THREE.LineBasicMaterial({ color: 0x111111 })))

  return g
}

function makeBanner(text: string, color: number): THREE.Mesh {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 256
  const ctx = canvas.getContext('2d')!

  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  ctx.fillStyle = '#' + color.toString(16).padStart(6, '0')
  ctx.fillRect(0, 0, canvas.width, 18)
  ctx.fillRect(0, canvas.height - 18, canvas.width, 18)

  ctx.fillStyle = '#111111'
  ctx.font = 'bold 150px ui-monospace, Menlo, monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, canvas.width / 2, canvas.height / 2)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4

  const geo = new THREE.PlaneGeometry(8, 2)
  const mat = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide })
  const mesh = new THREE.Mesh(geo, mat)
  // Banner hangs vertically perpendicular to flight path: rotate so its face shows broadside.
  mesh.rotation.y = Math.PI / 2
  return mesh
}

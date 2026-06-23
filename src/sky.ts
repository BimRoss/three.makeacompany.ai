import * as THREE from 'three'
import { Sky as AtmosphericSky } from 'three/examples/jsm/objects/Sky.js'

// Splash palette — the only color in the otherwise monochrome world.
const SPLASH_COLORS = [0xE63946, 0xFFD23F, 0x2EC4F1, 0xFF6FB3, 0x6BCB77]

const WANDER_RADIUS = 160
const BALLOON_ALT_RANGE: [number, number] = [60, 95]
const PLANE_ALT_RANGE: [number, number] = [80, 110]
const CLOUD_ALT_RANGE: [number, number] = [70, 115]

export interface SkyConfig {
  // Direction *toward* the sun in world space (unit vector).
  sunDirection: THREE.Vector3
  // Horizon haze color, used to tint distance fog.
  horizonColor: THREE.Color
}

interface SkyEntity {
  group: THREE.Group
  velocity: THREE.Vector3
  bobPhase: number
  altitude: number
  spinRate?: number
  popable?: boolean
  poppedAt?: number
  altRange?: [number, number]
  speed?: number
}

export class Sky {
  scene: THREE.Scene
  entities: SkyEntity[] = []
  clouds: SkyEntity[] = []
  private player: THREE.Vector3
  private sun: THREE.Vector3 = new THREE.Vector3()
  private horizonColor: THREE.Color
  private atmosphere: AtmosphericSky

  constructor(scene: THREE.Scene, playerPosition: THREE.Vector3) {
    this.scene = scene
    this.player = playerPosition
    this.atmosphere = new AtmosphericSky()
    this.atmosphere.scale.setScalar(8000)
    // Tune for a soft, slightly hazy daylight that fits the monochrome ground.
    const u = this.atmosphere.material.uniforms
    u.turbidity.value = 6
    u.rayleigh.value = 1.4
    u.mieCoefficient.value = 0.004
    u.mieDirectionalG.value = 0.85
    scene.add(this.atmosphere)
    // Horizon color: a warm pale haze that matches the sky bottom band.
    this.horizonColor = new THREE.Color(0xC9D5DF)
    this.computeSun(38, 130) // elevation, azimuth (degrees)
  }

  config(): SkyConfig {
    return { sunDirection: this.sun.clone(), horizonColor: this.horizonColor.clone() }
  }

  populate(balloonCount = 6, planeCount = 3, cloudCount = 14) {
    for (let i = 0; i < balloonCount; i++) {
      const color = SPLASH_COLORS[i % SPLASH_COLORS.length]
      const g = makeBalloon(color)
      const e = this.placeNew(g, BALLOON_ALT_RANGE, 1.6)
      e.popable = true
      e.altRange = BALLOON_ALT_RANGE
      e.speed = 1.6
      this.entities.push(e)
    }
    for (let i = 0; i < planeCount; i++) {
      const color = SPLASH_COLORS[(i + 2) % SPLASH_COLORS.length]
      const g = makePlane(color)
      const e = this.placeNew(g, PLANE_ALT_RANGE, 8.5)
      e.popable = true
      e.altRange = PLANE_ALT_RANGE
      e.speed = 8.5
      this.entities.push(e)
    }
    for (let i = 0; i < cloudCount; i++) {
      const g = makeCloud()
      const e = this.placeNew(g, CLOUD_ALT_RANGE, 1.2, /*radius*/ 200)
      e.spinRate = (Math.random() - 0.5) * 0.05
      this.clouds.push(e)
      this.entities.push(e)
    }
    // Add giant rotating billboard near spawn.
    this.spawnBillboard()
  }

  // Returns the color of the first popable entity within `radius` of `point` if any was popped.
  // Pop respawns after 10s in a fresh position.
  popAt(point: THREE.Vector3, radius: number, now: number): boolean {
    const r2 = radius * radius
    for (const e of this.entities) {
      if (!e.popable || e.poppedAt) continue
      const dx = e.group.position.x - point.x
      const dy = e.group.position.y - point.y
      const dz = e.group.position.z - point.z
      if (dx * dx + dy * dy + dz * dz > r2) continue
      this.scene.remove(e.group)
      e.poppedAt = now
      return true
    }
    return false
  }

  update(dt: number, now: number) {
    for (const e of this.entities) {
      if (e.poppedAt) {
        if (now - e.poppedAt > 10000 && e.altRange) {
          // Respawn at a new spot.
          const angle = Math.random() * Math.PI * 2
          const r = WANDER_RADIUS * (0.4 + Math.random() * 0.5)
          e.group.position.set(
            this.player.x + Math.cos(angle) * r,
            e.altRange[0] + Math.random() * (e.altRange[1] - e.altRange[0]),
            this.player.z + Math.sin(angle) * r,
          )
          e.altitude = e.group.position.y
          const dir = Math.random() * Math.PI * 2
          const sp = e.speed ?? 2
          e.velocity.set(Math.cos(dir) * sp, 0, Math.sin(dir) * sp)
          this.scene.add(e.group)
          e.poppedAt = undefined
        }
        continue
      }
      e.group.position.x += e.velocity.x * dt
      e.group.position.z += e.velocity.z * dt
      e.group.position.y = e.altitude + Math.sin(now * 0.0008 + e.bobPhase) * 0.8

      const heading = Math.atan2(e.velocity.x, e.velocity.z)
      e.group.rotation.y = heading + (e.spinRate ?? 0) * now * 0.001

      const dx = e.group.position.x - this.player.x
      const dz = e.group.position.z - this.player.z
      const distSq = dx * dx + dz * dz
      const wrap = WANDER_RADIUS * 1.4
      if (distSq > wrap * wrap) {
        e.group.position.x = this.player.x - dx
        e.group.position.z = this.player.z - dz
      }
    }
    // Sky dome follows the player so it never falls out of view.
    this.atmosphere.position.x = this.player.x
    this.atmosphere.position.z = this.player.z
  }

  private computeSun(elevationDeg: number, azimuthDeg: number) {
    const phi = THREE.MathUtils.degToRad(90 - elevationDeg)
    const theta = THREE.MathUtils.degToRad(azimuthDeg)
    this.sun.setFromSphericalCoords(1, phi, theta)
    this.atmosphere.material.uniforms.sunPosition.value.copy(this.sun)
  }

  private placeNew(group: THREE.Group, altRange: [number, number], speed: number, radius = WANDER_RADIUS): SkyEntity {
    const angle = Math.random() * Math.PI * 2
    const r = radius * (0.4 + Math.random() * 0.5)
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

  private spawnBillboard() {
    // Towering double-sided sign near origin — visible from spawn no matter which way you turn.
    const g = new THREE.Group()
    const pole = new THREE.Mesh(
      new THREE.BoxGeometry(1.2, 50, 1.2),
      new THREE.MeshLambertMaterial({ color: 0x111111 }),
    )
    pole.position.y = 25
    pole.castShadow = true
    pole.receiveShadow = true
    g.add(pole)

    const board = makeBigBillboard('makeacompany.ai', 'build it, ship it, live it.')
    board.position.y = 56
    g.add(board)
    // Plaza ground sits at SEA_LEVEL + 4 = 32 (see world.ts city flattening).
    g.position.set(-32, 32, 24)
    this.scene.add(g)
  }
}

function makeCloud(): THREE.Group {
  const g = new THREE.Group()
  const mat = new THREE.MeshLambertMaterial({ color: 0xFFFFFF, transparent: true, opacity: 0.92, depthWrite: false })
  const puffCount = 4 + Math.floor(Math.random() * 4)
  for (let i = 0; i < puffCount; i++) {
    const r = 3 + Math.random() * 4
    const puff = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), mat)
    puff.position.set(
      (Math.random() - 0.5) * 10,
      (Math.random() - 0.5) * 2,
      (Math.random() - 0.5) * 10,
    )
    puff.scale.set(1, 0.55, 1)
    g.add(puff)
  }
  return g
}

function makeBalloon(color: number): THREE.Group {
  const g = new THREE.Group()

  const envelope = new THREE.Mesh(
    new THREE.SphereGeometry(2.4, 18, 14),
    new THREE.MeshLambertMaterial({ color }),
  )
  envelope.scale.set(1, 1.25, 1)
  envelope.position.y = 3
  envelope.castShadow = true
  g.add(envelope)

  for (let i = -2; i <= 2; i++) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(2.3 * Math.cos(i * 0.35), 0.06, 6, 24),
      new THREE.MeshLambertMaterial({ color: 0x111111 }),
    )
    ring.position.y = 3 + i * 0.7
    ring.rotation.x = Math.PI / 2
    g.add(ring)
  }

  const ropeMat = new THREE.LineBasicMaterial({ color: 0x111111 })
  for (const [sx, sz] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(sx, 0.4, sz),
      new THREE.Vector3(sx * 1.4, 1.1, sz * 1.4),
    ])
    g.add(new THREE.Line(geo, ropeMat))
  }

  const basket = new THREE.Mesh(
    new THREE.BoxGeometry(1.2, 0.8, 1.2),
    new THREE.MeshLambertMaterial({ color: 0x222222 }),
  )
  basket.position.y = 0
  basket.castShadow = true
  g.add(basket)

  // Hanging mini-banner under the basket.
  const tag = makeMiniBanner('makeacompany.ai', color)
  tag.position.set(0, -1.2, 0)
  g.add(tag)

  return g
}

function makePlane(color: number): THREE.Group {
  const g = new THREE.Group()

  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 4),
    new THREE.MeshLambertMaterial({ color: 0xF0F0F0 }),
  )
  body.castShadow = true
  g.add(body)

  const wing = new THREE.Mesh(
    new THREE.BoxGeometry(5, 0.18, 1),
    new THREE.MeshLambertMaterial({ color }),
  )
  wing.position.y = 0.1
  wing.castShadow = true
  g.add(wing)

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

  const nose = new THREE.Mesh(
    new THREE.ConeGeometry(0.5, 0.8, 16),
    new THREE.MeshLambertMaterial({ color: 0x111111 }),
  )
  nose.position.set(0, 0, 2.3)
  nose.rotation.x = Math.PI / 2
  g.add(nose)

  // Big trailing banner — twice as wide, brighter colors.
  const banner = makeBanner('MAKEACOMPANY.AI', color)
  banner.position.set(0, 0, -9)
  g.add(banner)

  const ropeGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, -2),
    new THREE.Vector3(0, 0, -5),
  ])
  g.add(new THREE.Line(ropeGeo, new THREE.LineBasicMaterial({ color: 0x111111 })))

  return g
}

function makeBanner(text: string, color: number): THREE.Mesh {
  const canvas = document.createElement('canvas')
  canvas.width = 2048
  canvas.height = 384
  const ctx = canvas.getContext('2d')!

  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const hex = '#' + color.toString(16).padStart(6, '0')
  ctx.fillStyle = hex
  ctx.fillRect(0, 0, canvas.width, 28)
  ctx.fillRect(0, canvas.height - 28, canvas.width, 28)

  ctx.fillStyle = '#111111'
  ctx.font = 'bold 220px ui-monospace, Menlo, monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, canvas.width / 2, canvas.height / 2)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8

  const geo = new THREE.PlaneGeometry(16, 3)
  const mat = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.rotation.y = Math.PI / 2
  return mesh
}

function makeMiniBanner(text: string, color: number): THREE.Mesh {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 96
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const hex = '#' + color.toString(16).padStart(6, '0')
  ctx.strokeStyle = hex
  ctx.lineWidth = 8
  ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8)
  ctx.fillStyle = '#111111'
  ctx.font = 'bold 56px ui-monospace, Menlo, monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, canvas.width / 2, canvas.height / 2)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const geo = new THREE.PlaneGeometry(4, 0.75)
  const mat = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide, transparent: true })
  return new THREE.Mesh(geo, mat)
}

function makeBigBillboard(title: string, subtitle: string): THREE.Group {
  const g = new THREE.Group()
  const canvas = document.createElement('canvas')
  canvas.width = 2048
  canvas.height = 1024
  const ctx = canvas.getContext('2d')!

  // White panel with thick black border.
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.strokeStyle = '#111111'
  ctx.lineWidth = 28
  ctx.strokeRect(14, 14, canvas.width - 28, canvas.height - 28)

  // Splash bars across the top — the brand palette in a row.
  const bars = [0xE63946, 0xFFD23F, 0x2EC4F1, 0xFF6FB3, 0x6BCB77]
  const barW = (canvas.width - 80) / bars.length
  for (let i = 0; i < bars.length; i++) {
    ctx.fillStyle = '#' + bars[i].toString(16).padStart(6, '0')
    ctx.fillRect(40 + i * barW, 60, barW - 16, 50)
  }

  // Title.
  ctx.fillStyle = '#111111'
  ctx.font = 'bold 280px ui-monospace, Menlo, monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(title, canvas.width / 2, canvas.height / 2 - 20)

  // Subtitle.
  ctx.fillStyle = '#444444'
  ctx.font = '90px ui-monospace, Menlo, monospace'
  ctx.fillText(subtitle, canvas.width / 2, canvas.height / 2 + 220)

  // Bottom strip in red.
  ctx.fillStyle = '#E63946'
  ctx.fillRect(40, canvas.height - 110, canvas.width - 80, 50)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8

  const w = 40
  const h = 20
  const geo = new THREE.PlaneGeometry(w, h)
  const mat = new THREE.MeshLambertMaterial({ map: texture, side: THREE.DoubleSide })

  // Front and back panel — separate meshes so each has the texture facing out.
  const front = new THREE.Mesh(geo, mat)
  front.castShadow = true
  g.add(front)

  // Frame around the billboard (thick black bezel) — built as four thin slabs.
  const frameMat = new THREE.MeshLambertMaterial({ color: 0x0A0A0A })
  const frameThickness = 1
  const top = new THREE.Mesh(new THREE.BoxGeometry(w + 2, frameThickness, 0.5), frameMat)
  top.position.set(0, h / 2 + 0.5, 0)
  g.add(top)
  const bot = top.clone()
  bot.position.set(0, -h / 2 - 0.5, 0)
  g.add(bot)
  const left = new THREE.Mesh(new THREE.BoxGeometry(frameThickness, h, 0.5), frameMat)
  left.position.set(-w / 2 - 0.5, 0, 0)
  g.add(left)
  const right = left.clone()
  right.position.set(w / 2 + 0.5, 0, 0)
  g.add(right)

  return g
}

import * as THREE from 'three'
import { World, CHUNK_HEIGHT } from './world'

const WANDER_SPEED = 1.8
const FLY_SPEED = 3.4
const WANDER_RADIUS = 28
const DIRECTION_CHANGE_INTERVAL = 4.0
const STEP_BOB_HZ = 2.2
const FLY_BURST_MIN = 8
const FLY_BURST_MAX = 16
const GROUND_BURST_MIN = 10
const GROUND_BURST_MAX = 22
const FLY_ALT_MIN = 12
const FLY_ALT_MAX = 32

type Mode = 'walk' | 'fly'

interface NPC {
  group: THREE.Group
  yaw: number
  yawTarget: number
  position: THREE.Vector3
  dirTimer: number
  legL: THREE.Mesh
  legR: THREE.Mesh
  armL: THREE.Mesh
  armR: THREE.Mesh
  walkPhase: number
  mode: Mode
  modeTimer: number
  flyTargetAlt: number
}

export class NPCManager {
  scene: THREE.Scene
  player: THREE.Vector3
  npcs: NPC[] = []

  constructor(scene: THREE.Scene, playerPosition: THREE.Vector3) {
    this.scene = scene
    this.player = playerPosition
  }

  spawn(world: World) {
    this.npcs.push(this.makeNPC(world, 'Ross', 0xE63946, 4, 4))
    this.npcs.push(this.makeNPC(world, 'Joanne', 0x2EC4F1, -4, -3))
  }

  update(dt: number, world: World) {
    for (const npc of this.npcs) {
      npc.dirTimer -= dt
      npc.modeTimer -= dt
      const dx = npc.position.x - this.player.x
      const dz = npc.position.z - this.player.z
      const distFromPlayer = Math.hypot(dx, dz)

      if (npc.modeTimer <= 0) {
        if (npc.mode === 'walk') {
          npc.mode = 'fly'
          npc.modeTimer = FLY_BURST_MIN + Math.random() * (FLY_BURST_MAX - FLY_BURST_MIN)
          const ground = surfaceY(world, npc.position.x, npc.position.z) ?? npc.position.y
          npc.flyTargetAlt = ground + FLY_ALT_MIN + Math.random() * (FLY_ALT_MAX - FLY_ALT_MIN)
        } else {
          npc.mode = 'walk'
          npc.modeTimer = GROUND_BURST_MIN + Math.random() * (GROUND_BURST_MAX - GROUND_BURST_MIN)
        }
      }

      if (npc.dirTimer <= 0) {
        npc.dirTimer = DIRECTION_CHANGE_INTERVAL * (0.5 + Math.random())
        if (distFromPlayer > WANDER_RADIUS) {
          npc.yawTarget = Math.atan2(this.player.x - npc.position.x, this.player.z - npc.position.z)
        } else {
          npc.yawTarget = Math.random() * Math.PI * 2
        }
      }

      const yawDiff = wrapAngle(npc.yawTarget - npc.yaw)
      npc.yaw += yawDiff * Math.min(1, dt * 3)

      const dirX = Math.sin(npc.yaw)
      const dirZ = Math.cos(npc.yaw)
      const speed = npc.mode === 'fly' ? FLY_SPEED : WANDER_SPEED
      npc.position.x += dirX * speed * dt
      npc.position.z += dirZ * speed * dt

      if (npc.mode === 'fly') {
        // Drift toward target altitude with a gentle hover bob.
        const ascend = npc.flyTargetAlt - npc.position.y
        npc.position.y += Math.sign(ascend) * Math.min(Math.abs(ascend), 3.5 * dt)
      } else {
        const groundY = surfaceY(world, npc.position.x, npc.position.z)
        if (groundY !== null) {
          // Ease down to the surface rather than snapping (matters right after a landing).
          const target = groundY + 1
          const diff = target - npc.position.y
          if (Math.abs(diff) < 0.1) npc.position.y = target
          else npc.position.y += Math.sign(diff) * Math.min(Math.abs(diff), 8 * dt)
        }
      }

      npc.group.position.copy(npc.position)
      // Slight pitch-back when flying so they look like they're soaring.
      npc.group.rotation.y = npc.yaw

      npc.walkPhase += dt * STEP_BOB_HZ * Math.PI * 2
      if (npc.mode === 'fly') {
        // Arms swept back, legs trailing — flapping cadence.
        const flap = Math.sin(npc.walkPhase * 1.4) * 0.6
        npc.armL.rotation.x = -1.2 + flap
        npc.armR.rotation.x = -1.2 + flap
        npc.legL.rotation.x = 0.25
        npc.legR.rotation.x = -0.25
      } else {
        const swing = Math.sin(npc.walkPhase) * 0.5
        npc.legL.rotation.x = swing
        npc.legR.rotation.x = -swing
        npc.armL.rotation.x = -swing * 0.8
        npc.armR.rotation.x = swing * 0.8
      }
    }
  }

  private makeNPC(world: World, name: string, accent: number, ox: number, oz: number): NPC {
    const g = new THREE.Group()

    const skin = new THREE.MeshLambertMaterial({ color: 0xF4F4F4 })
    const dark = new THREE.MeshLambertMaterial({ color: 0x1A1A1A })
    const accentMat = new THREE.MeshLambertMaterial({ color: accent })

    // Head (white cube).
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), skin)
    head.position.y = 2.2
    g.add(head)

    // Eyes — two tiny black blocks on the +Z face (forward).
    const eyeGeo = new THREE.BoxGeometry(0.1, 0.1, 0.05)
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x111111 })
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat)
    eyeL.position.set(-0.15, 2.28, 0.36)
    g.add(eyeL)
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat)
    eyeR.position.set(0.15, 2.28, 0.36)
    g.add(eyeR)

    // Hat — accent colored brim cap.
    const hat = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.18, 0.82), accentMat)
    hat.position.y = 2.62
    g.add(hat)
    const hatTop = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.18, 0.55), accentMat)
    hatTop.position.y = 2.79
    g.add(hatTop)

    // Torso — black with accent stripe.
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.9, 0.45), dark)
    torso.position.y = 1.5
    g.add(torso)
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.12, 0.46), accentMat)
    stripe.position.y = 1.5
    g.add(stripe)

    // Arms (pivoted at shoulder).
    const armGeo = new THREE.BoxGeometry(0.22, 0.85, 0.22)
    armGeo.translate(0, -0.425, 0) // origin at shoulder
    const armL = new THREE.Mesh(armGeo, dark)
    armL.position.set(-0.51, 1.93, 0)
    g.add(armL)
    const armR = new THREE.Mesh(armGeo.clone(), dark)
    armR.position.set(0.51, 1.93, 0)
    g.add(armR)

    // Legs (pivoted at hip).
    const legGeo = new THREE.BoxGeometry(0.28, 0.9, 0.28)
    legGeo.translate(0, -0.45, 0)
    const legL = new THREE.Mesh(legGeo, dark)
    legL.position.set(-0.2, 1.05, 0)
    g.add(legL)
    const legR = new THREE.Mesh(legGeo.clone(), dark)
    legR.position.set(0.2, 1.05, 0)
    g.add(legR)

    // Name tag above head.
    const tag = makeNameTag(name, accent)
    tag.position.y = 3.2
    g.add(tag)

    // Initial position near player offset.
    const px = this.player.x + ox
    const pz = this.player.z + oz
    const py = (surfaceY(world, px, pz) ?? 30) + 1

    g.position.set(px, py, pz)
    g.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        (o as THREE.Mesh).castShadow = true
        ;(o as THREE.Mesh).receiveShadow = true
      }
    })
    this.scene.add(g)

    return {
      group: g,
      yaw: Math.random() * Math.PI * 2,
      yawTarget: Math.random() * Math.PI * 2,
      position: new THREE.Vector3(px, py, pz),
      dirTimer: Math.random() * DIRECTION_CHANGE_INTERVAL,
      legL,
      legR,
      armL,
      armR,
      walkPhase: Math.random() * Math.PI * 2,
      mode: 'walk' as Mode,
      modeTimer: GROUND_BURST_MIN + Math.random() * (GROUND_BURST_MAX - GROUND_BURST_MIN),
      flyTargetAlt: py + FLY_ALT_MIN,
    }
  }
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2
  while (a < -Math.PI) a += Math.PI * 2
  return a
}

function surfaceY(world: World, x: number, z: number): number | null {
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  for (let y = CHUNK_HEIGHT - 1; y > 0; y--) {
    if (world.isSolid(ix, y, iz)) return y + 1
  }
  return null
}

function makeNameTag(text: string, accent: number): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 80
  const ctx = canvas.getContext('2d')!

  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  roundRect(ctx, 4, 4, canvas.width - 8, canvas.height - 8, 12)
  ctx.fill()

  ctx.strokeStyle = '#' + accent.toString(16).padStart(6, '0')
  ctx.lineWidth = 3
  roundRect(ctx, 4, 4, canvas.width - 8, canvas.height - 8, 12)
  ctx.stroke()

  ctx.fillStyle = '#111111'
  ctx.font = 'bold 40px ui-monospace, Menlo, monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, canvas.width / 2, canvas.height / 2)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false })
  const sprite = new THREE.Sprite(mat)
  sprite.scale.set(1.6, 0.5, 1)
  return sprite
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

import * as THREE from 'three'
import { Player } from './player'

const MULTIPLAYER_URL = 'wss://three-multiplayer.grant-3a8.workers.dev'
const STATE_SEND_HZ = 10
const LERP_SPEED = 12 // higher = snappier, less smooth
export const CLIENT_BUILD = 'three-mp-v2'

export interface BlastEvent {
  hit: [number, number, number]
  radius: number
  voxels: Array<[number, number, number, number]>
}

export interface RegenEvent {
  voxels: Array<[number, number, number, number]>
}

export interface ShotEvent {
  fromId: string
  origin: [number, number, number]
  dir: [number, number, number]
  color: number
  radiusScale: number
}

export interface MultiplayerHooks {
  onSnapshot?(voxels: Array<{ wx: number; wy: number; wz: number; block: number }>): void
  onRemoteBlast?(ev: BlastEvent): void
  onRemoteRegen?(ev: RegenEvent): void
  onRemoteShot?(ev: ShotEvent): void
}

type ServerMsg =
  | { type: 'welcome'; id: string; peers: PeerInfo[]; snapshot?: Array<{ wx: number; wy: number; wz: number; block: number; original: number }>; build?: string }
  | { type: 'peer-join'; id: string; name: string; color: number }
  | { type: 'peer-leave'; id: string }
  | { type: 'peer-state'; id: string; x: number; y: number; z: number; yaw: number; pitch: number }
  | { type: 'shot'; from: string; payload: { origin: [number, number, number]; dir: [number, number, number]; color: number; radiusScale: number } }
  | { type: 'blast'; payload: { hit: [number, number, number]; radius: number; voxels: Array<[number, number, number, number]> }; ts: number }
  | { type: 'regen'; voxels: Array<[number, number, number, number]> }
  | { type: 'pong' }

interface PeerInfo { id: string; name: string; color: number }

interface RemotePeer {
  info: PeerInfo
  group: THREE.Group
  body: { armL: THREE.Mesh; armR: THREE.Mesh; legL: THREE.Mesh; legR: THREE.Mesh }
  // Last reported authoritative position from network.
  target: { x: number; y: number; z: number; yaw: number; pitch: number }
  // Smoothed render position.
  smoothed: { x: number; y: number; z: number; yaw: number }
  // Approximate horizontal speed (for walk animation).
  walkPhase: number
  prevX: number
  prevZ: number
}

export class Multiplayer {
  scene: THREE.Scene
  player: Player
  selfName: string
  selfId: string | null = null
  ws: WebSocket | null = null
  peers = new Map<string, RemotePeer>()
  hooks: MultiplayerHooks = {}
  serverBuild: string | null = null
  private lastSend = 0
  private reconnectTimer: number | null = null
  private status: 'connecting' | 'connected' | 'closed' = 'connecting'

  constructor(scene: THREE.Scene, player: Player, name: string) {
    this.scene = scene
    this.player = player
    this.selfName = name
  }

  setHooks(hooks: MultiplayerHooks) {
    this.hooks = hooks
  }

  isConnected(): boolean {
    return this.status === 'connected' && this.ws !== null && this.ws.readyState === WebSocket.OPEN
  }

  sendShot(origin: THREE.Vector3, dir: THREE.Vector3, color: number, radiusScale: number) {
    if (!this.isConnected()) return
    this.ws!.send(JSON.stringify({
      type: 'shot',
      origin: [origin.x, origin.y, origin.z],
      dir: [dir.x, dir.y, dir.z],
      color, radiusScale,
    }))
  }

  sendBlast(hit: THREE.Vector3, radius: number, voxels: Array<[number, number, number, number]>) {
    if (!this.isConnected() || voxels.length === 0) return
    this.ws!.send(JSON.stringify({
      type: 'blast',
      hit: [hit.x, hit.y, hit.z],
      radius,
      voxels,
    }))
  }

  connect(room: string) {
    this.status = 'connecting'
    const ws = new WebSocket(`${MULTIPLAYER_URL}/room/${encodeURIComponent(room)}`)
    this.ws = ws

    ws.addEventListener('open', () => {
      this.status = 'connected'
      ws.send(JSON.stringify({ type: 'hello', name: this.selfName, build: CLIENT_BUILD }))
    })
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as ServerMsg
        this.handle(msg)
      } catch { /* ignore */ }
    })
    const reconnect = () => {
      this.status = 'closed'
      this.ws = null
      // Clear remote players on disconnect so we don't show stale.
      for (const p of this.peers.values()) this.scene.remove(p.group)
      this.peers.clear()
      this.selfId = null
      if (this.reconnectTimer !== null) return
      this.reconnectTimer = window.setTimeout(() => {
        this.reconnectTimer = null
        this.connect(room)
      }, 2000)
    }
    ws.addEventListener('close', reconnect)
    ws.addEventListener('error', () => { try { ws.close() } catch { /* ignore */ } })
  }

  private handle(msg: ServerMsg) {
    switch (msg.type) {
      case 'welcome':
        this.selfId = msg.id
        if (typeof msg.build === 'string') this.serverBuild = msg.build
        for (const p of msg.peers) this.addPeer(p)
        if (msg.snapshot && this.hooks.onSnapshot) {
          this.hooks.onSnapshot(msg.snapshot.map((v) => ({ wx: v.wx, wy: v.wy, wz: v.wz, block: v.block })))
        }
        return
      case 'peer-join':
        this.addPeer({ id: msg.id, name: msg.name, color: msg.color })
        return
      case 'peer-leave': {
        const p = this.peers.get(msg.id)
        if (p) {
          this.scene.remove(p.group)
          this.peers.delete(msg.id)
        }
        return
      }
      case 'peer-state': {
        const p = this.peers.get(msg.id)
        if (!p) return
        p.target.x = msg.x
        p.target.y = msg.y
        p.target.z = msg.z
        p.target.yaw = msg.yaw
        p.target.pitch = msg.pitch
        return
      }
      case 'shot':
        this.hooks.onRemoteShot?.({
          fromId: msg.from,
          origin: msg.payload.origin,
          dir: msg.payload.dir,
          color: msg.payload.color,
          radiusScale: msg.payload.radiusScale,
        })
        return
      case 'blast':
        this.hooks.onRemoteBlast?.({
          hit: msg.payload.hit, radius: msg.payload.radius, voxels: msg.payload.voxels,
        })
        return
      case 'regen':
        this.hooks.onRemoteRegen?.({ voxels: msg.voxels })
        return
    }
  }

  private addPeer(info: PeerInfo) {
    if (this.peers.has(info.id)) return
    const { group, body } = buildPeerMesh(info.name, info.color)
    group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        (o as THREE.Mesh).castShadow = true
        ;(o as THREE.Mesh).receiveShadow = true
      }
    })
    // Slight offset so peers don't stack on the local player before their first state arrives.
    const angle = (parseInt(info.id.slice(0, 4), 16) || 0) / 0xFFFF * Math.PI * 2
    const r = 2.5
    const sx = this.player.position.x + Math.cos(angle) * r
    const sz = this.player.position.z + Math.sin(angle) * r
    const sy = this.player.position.y
    group.position.set(sx, sy, sz)
    this.scene.add(group)
    this.peers.set(info.id, {
      info,
      group,
      body,
      target: { x: sx, y: sy, z: sz, yaw: 0, pitch: 0 },
      smoothed: { x: sx, y: sy, z: sz, yaw: 0 },
      walkPhase: 0,
      prevX: sx,
      prevZ: sz,
    })
  }

  update(dt: number, now: number) {
    // 10Hz outbound state.
    if (this.ws && this.ws.readyState === WebSocket.OPEN && now - this.lastSend > 1000 / STATE_SEND_HZ) {
      this.lastSend = now
      this.ws.send(JSON.stringify({
        type: 'state',
        x: this.player.position.x,
        y: this.player.position.y,
        z: this.player.position.z,
        yaw: this.player.yaw,
        pitch: this.player.pitch,
      }))
    }

    // Smooth peer positions.
    const k = Math.min(1, dt * LERP_SPEED)
    for (const p of this.peers.values()) {
      p.smoothed.x += (p.target.x - p.smoothed.x) * k
      p.smoothed.y += (p.target.y - p.smoothed.y) * k
      p.smoothed.z += (p.target.z - p.smoothed.z) * k
      // Yaw lerp with wrap.
      let dy = p.target.yaw - p.smoothed.yaw
      while (dy > Math.PI) dy -= Math.PI * 2
      while (dy < -Math.PI) dy += Math.PI * 2
      p.smoothed.yaw += dy * k

      p.group.position.set(p.smoothed.x, p.smoothed.y, p.smoothed.z)
      p.group.rotation.y = p.smoothed.yaw

      // Walk animation driven by horizontal speed.
      const dx = p.smoothed.x - p.prevX
      const dz = p.smoothed.z - p.prevZ
      p.prevX = p.smoothed.x
      p.prevZ = p.smoothed.z
      const speed = Math.hypot(dx, dz) / Math.max(1e-3, dt)
      const walking = speed > 0.6
      if (walking) p.walkPhase += dt * 8
      const swing = walking ? Math.sin(p.walkPhase) * 0.5 : 0
      p.body.legL.rotation.x = swing
      p.body.legR.rotation.x = -swing
      p.body.armL.rotation.x = -swing * 0.8
      p.body.armR.rotation.x = swing * 0.8
    }
  }

  hudLabel(): string {
    const n = this.peers.size
    switch (this.status) {
      case 'connecting': return 'mp: connecting…'
      case 'closed': return 'mp: offline'
      case 'connected': return `mp: ${n + 1} player${n === 0 ? '' : 's'}`
    }
  }

  peerNames(): string[] {
    return [...this.peers.values()].map((p) => p.info.name)
  }

  collectPeerPositions(out: THREE.Vector3[]) {
    for (const p of this.peers.values()) {
      out.push(new THREE.Vector3(p.smoothed.x, p.smoothed.y, p.smoothed.z))
    }
  }
}

function buildPeerMesh(name: string, color: number): { group: THREE.Group; body: { armL: THREE.Mesh; armR: THREE.Mesh; legL: THREE.Mesh; legR: THREE.Mesh } } {
  const g = new THREE.Group()
  const skin = new THREE.MeshLambertMaterial({ color: 0xF4F4F4 })
  const dark = new THREE.MeshLambertMaterial({ color: 0x1A1A1A })
  const accent = new THREE.MeshLambertMaterial({ color })

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), skin)
  head.position.y = 2.2
  g.add(head)

  const eyeGeo = new THREE.BoxGeometry(0.1, 0.1, 0.05)
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x111111 })
  for (const x of [-0.15, 0.15]) {
    const e = new THREE.Mesh(eyeGeo, eyeMat)
    e.position.set(x, 2.28, 0.36)
    g.add(e)
  }

  const hat = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.18, 0.82), accent)
  hat.position.y = 2.62
  g.add(hat)
  const hatTop = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.18, 0.55), accent)
  hatTop.position.y = 2.79
  g.add(hatTop)

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.9, 0.45), dark)
  torso.position.y = 1.5
  g.add(torso)
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.12, 0.46), accent)
  stripe.position.y = 1.5
  g.add(stripe)

  const armGeo = new THREE.BoxGeometry(0.22, 0.85, 0.22)
  armGeo.translate(0, -0.425, 0)
  const armL = new THREE.Mesh(armGeo, dark)
  armL.position.set(-0.51, 1.93, 0)
  g.add(armL)
  const armR = new THREE.Mesh(armGeo.clone(), dark)
  armR.position.set(0.51, 1.93, 0)
  g.add(armR)

  const legGeo = new THREE.BoxGeometry(0.28, 0.9, 0.28)
  legGeo.translate(0, -0.45, 0)
  const legL = new THREE.Mesh(legGeo, dark)
  legL.position.set(-0.2, 1.05, 0)
  g.add(legL)
  const legR = new THREE.Mesh(legGeo.clone(), dark)
  legR.position.set(0.2, 1.05, 0)
  g.add(legR)

  const tag = makeNameTag(name, color)
  tag.position.y = 3.2
  g.add(tag)

  return { group: g, body: { armL, armR, legL, legR } }
}

function makeNameTag(text: string, accent: number): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 80
  const ctx = canvas.getContext('2d')!

  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  ctx.fillRect(4, 4, canvas.width - 8, canvas.height - 8)

  ctx.strokeStyle = '#' + accent.toString(16).padStart(6, '0')
  ctx.lineWidth = 3
  ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8)

  ctx.fillStyle = '#111111'
  ctx.font = 'bold 36px ui-monospace, Menlo, monospace'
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

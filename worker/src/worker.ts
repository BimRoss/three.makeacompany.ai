// three.makeacompany.ai multiplayer relay.
// One Durable Object per "room" — broadcasts player state to connected peers.
// SQLite-backed DO (new_sqlite_classes) so it works on Workers free tier.
//
// World-state sync: in addition to player position broadcasts, each room stores
// the chunk-diff (blocks the players have altered vs. the deterministic world
// generator). Late joiners receive a snapshot; live joiners receive `blast`
// events. Server schedules `regen` events ~25s after a blast unless a player
// is standing on the cell.

export interface Env {
  ROOMS: DurableObjectNamespace
  ALLOWED_ORIGIN: string
}

interface VoxelDiff {
  wx: number
  wy: number
  wz: number
  block: number          // current value (0 = AIR if blasted, otherwise restored block)
  original: number       // pre-blast block (used to emit regen)
  modifiedAt: number     // ms epoch
}

interface ShotPayload {
  origin: [number, number, number]
  dir: [number, number, number]
  color: number
  radiusScale: number
}

interface BlastPayload {
  hit: [number, number, number]
  radius: number
  voxels: Array<[number, number, number, number]> // [wx, wy, wz, original]
}

type ClientMsg =
  | { type: 'hello'; name: string; build?: string }
  | { type: 'state'; x: number; y: number; z: number; yaw: number; pitch: number }
  | { type: 'shot'; origin: [number, number, number]; dir: [number, number, number]; color: number; radiusScale: number }
  | { type: 'blast'; hit: [number, number, number]; radius: number; voxels: Array<[number, number, number, number]> }
  | { type: 'ping' }

type ServerMsg =
  | { type: 'welcome'; id: string; peers: PeerInfo[]; snapshot: VoxelDiff[]; build: string }
  | { type: 'peer-join'; id: string; name: string; color: number }
  | { type: 'peer-leave'; id: string }
  | { type: 'peer-state'; id: string; x: number; y: number; z: number; yaw: number; pitch: number }
  | { type: 'shot'; from: string; payload: ShotPayload }
  | { type: 'blast'; payload: BlastPayload; ts: number }
  | { type: 'regen'; voxels: Array<[number, number, number, number]> } // [wx, wy, wz, block]
  | { type: 'pong' }

interface PeerInfo {
  id: string
  name: string
  color: number
}

interface Connection {
  ws: WebSocket
  id: string
  name: string
  color: number
  build: string
  position: { x: number; y: number; z: number }
}

const SERVER_BUILD = 'three-mp-v2'
const REGEN_DELAY_MS = 25000
const REGEN_TICK_MS = 5000
const MAX_BLAST_VOXELS = 96       // cap to drop garbage messages
const PLAYER_PROX_RADIUS = 1.4    // skip regen if any player is within this of the voxel

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)

    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('three-multiplayer ok\n', {
        headers: { 'content-type': 'text/plain' },
      })
    }

    const m = url.pathname.match(/^\/room\/([a-zA-Z0-9_-]{1,32})$/)
    if (!m) {
      return new Response('not found', { status: 404 })
    }
    if (req.headers.get('upgrade') !== 'websocket') {
      return new Response('expected websocket upgrade', { status: 426 })
    }

    const roomName = m[1]
    const id = env.ROOMS.idFromName(roomName)
    const stub = env.ROOMS.get(id)
    return stub.fetch(req)
  },
} satisfies ExportedHandler<Env>

export class GameRoom {
  private state: DurableObjectState
  private env: Env
  private connections = new Map<string, Connection>()
  // In-memory mirror of the diff table; loaded lazily on first websocket.
  private diffs: VoxelDiff[] | null = null
  private regenAlarmSet = false

  constructor(state: DurableObjectState, env: Env) {
    this.state = state
    this.env = env
    this.state.blockConcurrencyWhile(async () => {
      this.state.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS diffs (
          wx INTEGER NOT NULL,
          wy INTEGER NOT NULL,
          wz INTEGER NOT NULL,
          block INTEGER NOT NULL,
          original INTEGER NOT NULL,
          modified_at INTEGER NOT NULL,
          PRIMARY KEY (wx, wy, wz)
        )
      `)
    })
  }

  async fetch(req: Request): Promise<Response> {
    if (this.diffs === null) await this.loadDiffs()
    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    this.handleSession(server)
    this.ensureRegenAlarm()
    return new Response(null, { status: 101, webSocket: client })
  }

  private async loadDiffs() {
    const rows = this.state.storage.sql.exec<{ wx: number; wy: number; wz: number; block: number; original: number; modified_at: number }>(
      'SELECT wx, wy, wz, block, original, modified_at FROM diffs'
    ).toArray()
    this.diffs = rows.map((r) => ({
      wx: r.wx, wy: r.wy, wz: r.wz, block: r.block, original: r.original, modifiedAt: r.modified_at,
    }))
  }

  private ensureRegenAlarm() {
    if (this.regenAlarmSet) return
    this.regenAlarmSet = true
    this.state.storage.setAlarm(Date.now() + REGEN_TICK_MS)
  }

  async alarm() {
    this.regenAlarmSet = false
    if (this.diffs === null) await this.loadDiffs()
    const now = Date.now()
    const restored: Array<[number, number, number, number]> = []
    const keep: VoxelDiff[] = []
    const positions = [...this.connections.values()].map((c) => c.position)
    for (const d of this.diffs!) {
      if (d.block !== 0) { keep.push(d); continue } // already restored, will be GC'd below
      if (now - d.modifiedAt < REGEN_DELAY_MS) { keep.push(d); continue }
      // Skip if any connected player is standing on this voxel.
      let blocked = false
      for (const p of positions) {
        const dx = p.x - (d.wx + 0.5)
        const dz = p.z - (d.wz + 0.5)
        if (Math.abs(dx) < PLAYER_PROX_RADIUS && Math.abs(dz) < PLAYER_PROX_RADIUS &&
            p.y > d.wy - 2.0 && p.y < d.wy + 2.5) {
          blocked = true; break
        }
      }
      if (blocked) { keep.push(d); continue }
      restored.push([d.wx, d.wy, d.wz, d.original])
      this.state.storage.sql.exec('DELETE FROM diffs WHERE wx=? AND wy=? AND wz=?', d.wx, d.wy, d.wz)
    }
    this.diffs = keep.filter((d) => !restored.some((r) => r[0] === d.wx && r[1] === d.wy && r[2] === d.wz))
    if (restored.length > 0) {
      this.broadcast({ type: 'regen', voxels: restored })
    }
    if (this.connections.size > 0) this.ensureRegenAlarm()
  }

  private handleSession(ws: WebSocket) {
    ws.accept()
    const id = crypto.randomUUID().slice(0, 8)
    const color = hashColor(id)
    const conn: Connection = {
      ws, id, name: `player-${id}`, color, build: '',
      position: { x: 0, y: 0, z: 0 },
    }
    this.connections.set(id, conn)

    const peers: PeerInfo[] = [...this.connections.values()]
      .filter((c) => c.id !== id)
      .map((c) => ({ id: c.id, name: c.name, color: c.color }))
    sendJSON(ws, { type: 'welcome', id, peers, snapshot: this.activeDiffs(), build: SERVER_BUILD })

    this.broadcast({ type: 'peer-join', id, name: conn.name, color }, id)

    ws.addEventListener('message', (ev) => {
      let msg: ClientMsg
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '') as ClientMsg
      } catch {
        return
      }
      this.onMessage(conn, msg)
    })

    const close = () => {
      if (!this.connections.has(id)) return
      this.connections.delete(id)
      this.broadcast({ type: 'peer-leave', id })
    }
    ws.addEventListener('close', close)
    ws.addEventListener('error', close)
  }

  private activeDiffs(): VoxelDiff[] {
    if (this.diffs === null) return []
    return this.diffs.filter((d) => d.block === 0)
  }

  private onMessage(conn: Connection, msg: ClientMsg) {
    switch (msg.type) {
      case 'hello': {
        const safe = (msg.name ?? '').toString().slice(0, 24).replace(/[^\w \-.]/g, '')
        if (safe.length > 0) conn.name = safe
        if (typeof msg.build === 'string') conn.build = msg.build.slice(0, 32)
        this.broadcast({ type: 'peer-join', id: conn.id, name: conn.name, color: conn.color })
        return
      }
      case 'state': {
        if (!isFiniteState(msg)) return
        conn.position.x = msg.x
        conn.position.y = msg.y
        conn.position.z = msg.z
        this.broadcast({
          type: 'peer-state',
          id: conn.id,
          x: msg.x, y: msg.y, z: msg.z,
          yaw: msg.yaw, pitch: msg.pitch,
        }, conn.id)
        return
      }
      case 'shot': {
        if (!isFiniteVec3(msg.origin) || !isFiniteVec3(msg.dir)) return
        if (typeof msg.color !== 'number' || !Number.isFinite(msg.color)) return
        if (typeof msg.radiusScale !== 'number' || msg.radiusScale < 0.5 || msg.radiusScale > 3) return
        this.broadcast({
          type: 'shot',
          from: conn.id,
          payload: {
            origin: msg.origin, dir: msg.dir,
            color: msg.color, radiusScale: msg.radiusScale,
          },
        }, conn.id)
        return
      }
      case 'blast': {
        if (!isFiniteVec3(msg.hit)) return
        if (typeof msg.radius !== 'number' || msg.radius < 0.5 || msg.radius > 8) return
        if (!Array.isArray(msg.voxels) || msg.voxels.length > MAX_BLAST_VOXELS) return
        // Range check vs shooter position: drop blasts further than 80 units away.
        const dx = conn.position.x - msg.hit[0]
        const dy = conn.position.y - msg.hit[1]
        const dz = conn.position.z - msg.hit[2]
        if (dx * dx + dy * dy + dz * dz > 80 * 80) return
        const now = Date.now()
        if (this.diffs === null) this.diffs = []
        for (const v of msg.voxels) {
          if (!Array.isArray(v) || v.length !== 4) continue
          const [wx, wy, wz, original] = v
          if (![wx, wy, wz, original].every((n) => typeof n === 'number' && Number.isFinite(n))) continue
          // Upsert. If a row exists with block != 0, it's already AIR; refresh modified_at.
          this.state.storage.sql.exec(
            `INSERT INTO diffs (wx, wy, wz, block, original, modified_at)
             VALUES (?, ?, ?, 0, ?, ?)
             ON CONFLICT(wx, wy, wz) DO UPDATE SET block=0, modified_at=excluded.modified_at`,
            wx, wy, wz, original, now,
          )
          const existing = this.diffs.find((d) => d.wx === wx && d.wy === wy && d.wz === wz)
          if (existing) {
            existing.block = 0
            existing.modifiedAt = now
          } else {
            this.diffs.push({ wx, wy, wz, block: 0, original, modifiedAt: now })
          }
        }
        this.broadcast({
          type: 'blast',
          payload: { hit: msg.hit, radius: msg.radius, voxels: msg.voxels },
          ts: now,
        })
        this.ensureRegenAlarm()
        return
      }
      case 'ping':
        sendJSON(conn.ws, { type: 'pong' })
        return
    }
  }

  private broadcast(msg: ServerMsg, exceptId?: string) {
    const data = JSON.stringify(msg)
    for (const c of this.connections.values()) {
      if (c.id === exceptId) continue
      try { c.ws.send(data) } catch { /* socket dead, close handler cleans up */ }
    }
  }
}

function sendJSON(ws: WebSocket, msg: ServerMsg) {
  try { ws.send(JSON.stringify(msg)) } catch { /* ignore */ }
}

function isFiniteState(m: { x: number; y: number; z: number; yaw: number; pitch: number }): boolean {
  return [m.x, m.y, m.z, m.yaw, m.pitch].every((n) => typeof n === 'number' && Number.isFinite(n))
}

function isFiniteVec3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
}

function hashColor(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  const palette = [0xE63946, 0xFFD23F, 0x2EC4F1, 0xFF6FB3, 0x6BCB77, 0xA66CFF, 0xFF8E3C]
  return palette[Math.abs(h) % palette.length]
}

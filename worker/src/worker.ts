// three.makeacompany.ai multiplayer relay.
// One Durable Object per "room" — broadcasts player state to connected peers.
// SQLite-backed DO (new_sqlite_classes) so it works on Workers free tier.

export interface Env {
  ROOMS: DurableObjectNamespace
  ALLOWED_ORIGIN: string
}

type ClientMsg =
  | { type: 'hello'; name: string }
  | { type: 'state'; x: number; y: number; z: number; yaw: number; pitch: number }
  | { type: 'ping' }

type ServerMsg =
  | { type: 'welcome'; id: string; peers: PeerInfo[] }
  | { type: 'peer-join'; id: string; name: string; color: number }
  | { type: 'peer-leave'; id: string }
  | { type: 'peer-state'; id: string; x: number; y: number; z: number; yaw: number; pitch: number }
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
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)

    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('three-multiplayer ok\n', {
        headers: { 'content-type': 'text/plain' },
      })
    }

    // /room/<id> opens a WebSocket against the named room's Durable Object.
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

  constructor(state: DurableObjectState, env: Env) {
    this.state = state
    this.env = env
  }

  async fetch(req: Request): Promise<Response> {
    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    this.handleSession(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  private handleSession(ws: WebSocket) {
    ws.accept()
    const id = crypto.randomUUID().slice(0, 8)
    const color = hashColor(id)
    const conn: Connection = { ws, id, name: `player-${id}`, color }
    this.connections.set(id, conn)

    // Send welcome with current peer list.
    const peers: PeerInfo[] = [...this.connections.values()]
      .filter((c) => c.id !== id)
      .map((c) => ({ id: c.id, name: c.name, color: c.color }))
    sendJSON(ws, { type: 'welcome', id, peers } satisfies ServerMsg)

    // Announce join to others.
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

  private onMessage(conn: Connection, msg: ClientMsg) {
    switch (msg.type) {
      case 'hello': {
        const safe = (msg.name ?? '').toString().slice(0, 24).replace(/[^\w \-.]/g, '')
        if (safe.length > 0) conn.name = safe
        // Re-broadcast updated name so peers update their nameplates.
        this.broadcast({ type: 'peer-join', id: conn.id, name: conn.name, color: conn.color })
        return
      }
      case 'state': {
        if (!isFiniteState(msg)) return
        this.broadcast({
          type: 'peer-state',
          id: conn.id,
          x: msg.x, y: msg.y, z: msg.z,
          yaw: msg.yaw, pitch: msg.pitch,
        }, conn.id)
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

function isFiniteState(m: ClientMsg & { type: 'state' }): boolean {
  return [m.x, m.y, m.z, m.yaw, m.pitch].every((n) => typeof n === 'number' && Number.isFinite(n))
}

function hashColor(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  const palette = [0xE63946, 0xFFD23F, 0x2EC4F1, 0xFF6FB3, 0x6BCB77, 0xA66CFF, 0xFF8E3C]
  return palette[Math.abs(h) % palette.length]
}

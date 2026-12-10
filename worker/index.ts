import { DurableObject } from 'cloudflare:workers'
interface Env {
  ROOMS: DurableObjectNamespace<Room>
  ORIGIN: string
  TURN_KEY_ID?: string
  TURN_KEY_API_TOKEN?: string
  HOST_PASS?: string
}
const valid = /^[A-Za-z0-9_-]{87}$/
export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url)
    const origin = req.headers.get('origin') || ''
    if (!origin || !env.ORIGIN.split(',').includes(origin))
      return new Response('Origin denied', { status: 403 })
    if (url.pathname === '/turn') {
      const headers = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Authorization',
        'Access-Control-Allow-Methods': 'POST',
        'Cache-Control': 'no-store',
      }
      if (req.method === 'OPTIONS') return new Response(null, { headers })
      if (
        req.method !== 'POST' ||
        !env.HOST_PASS ||
        req.headers.get('authorization') !== 'Bearer ' + env.HOST_PASS ||
        !env.TURN_KEY_ID ||
        !env.TURN_KEY_API_TOKEN
      )
        return new Response('Unauthorized', { status: 403, headers })
      const r = await fetch(
        'https://rtc.live.cloudflare.com/v1/turn/keys/' +
          env.TURN_KEY_ID +
          '/credentials/generate-ice-servers',
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + env.TURN_KEY_API_TOKEN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: 14400 }),
        },
      )
      return new Response(r.ok ? r.body : null, { status: r.ok ? 200 : 502, headers })
    }
    const [, room, peer] = url.pathname.split('/')
    if (!valid.test(room) || !valid.test(peer) || req.headers.get('Upgrade') !== 'websocket')
      return new Response('Invalid route', { status: 400 })
    return env.ROOMS.getByName(room).fetch(req)
  },
}
export class Room extends DurableObject<Env> {
  fetch(req: Request) {
    const [, host, id] = new URL(req.url).pathname.split('/')
    if (this.ctx.getWebSockets().length >= 32) return new Response('Room busy', { status: 429 })
    const [client, ws] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(ws, [id])
    ws.serializeAttachment({ host, id, time: Date.now(), count: 0 })
    return new Response(null, { status: 101, webSocket: client })
  }
  webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    if (typeof msg !== 'string' || msg.length > 96000) return ws.close(1009)
    const meta = ws.deserializeAttachment()
    if (Date.now() - meta.time > 10000) {
      meta.time = Date.now()
      meta.count = 0
    }
    if (++meta.count > 180) return ws.close(1008)
    ws.serializeAttachment(meta)
    if (msg === 'ping') return ws.send('pong')
    const to = msg.slice(0, 87)
    if (!valid.test(to) || (meta.id !== meta.host && to !== meta.host) || to === meta.id) return
    // Route opaque ciphertext. Endpoints authenticate even if a socket lies about its ID.
    for (const peer of this.ctx.getWebSockets(to))
      if (peer.readyState === 1) peer.send(meta.id + msg.slice(87))
  }
}

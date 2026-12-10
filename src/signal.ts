import type { Peer, DataConnection } from 'peerjs'
export const endpoint = (import.meta.env.VITE_SIGNAL_URL || '').replace(/\/$/, '')
export const stun: RTCIceServer[] = [
  { urls: import.meta.env.VITE_STUN_URL || 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
]
const encode = (v: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(v)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '')
const decode = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const utf = new TextEncoder()
// The invitation pins the host public key. Ephemeral private keys never leave Web Crypto.
const ec = { name: 'ECDH', namedCurve: 'P-256' }
export const token = () => encode(crypto.getRandomValues(new Uint8Array(24)).buffer)
export async function identity() {
  const pair = (await crypto.subtle.generateKey(ec, false, ['deriveKey'])) as CryptoKeyPair
  return { id: encode(await crypto.subtle.exportKey('raw', pair.publicKey)), key: pair.privateKey }
}
export function invitation(s: string) {
  try {
    const url = new URL(s.trim(), location.href)
    const match = /^#([\w-]{87})\.([\w-]{32})$/.exec(url.hash)
    if (match && url.origin === location.origin && url.pathname === location.pathname)
      return { host: match[1], token: match[2] }
  } catch {
    return
  }
}
type Identity = Awaited<ReturnType<typeof identity>>
export type Message = {
  type:
    | 'join'
    | 'pending'
    | 'approved'
    | 'closed'
    | 'offer'
    | 'answer'
    | 'ice'
    | 'restart'
    | 'state'
    | 'leave'
    | 'turn'
  name?: string
  token?: string
  reason?: string
  sdp?: string
  ice?: RTCIceCandidateInit
  live?: boolean
  paused?: boolean
  audio?: boolean
  mode?: string
  servers?: RTCIceServer[]
  rev?: number
  stereo?: boolean
  bitrate?: number
  voiceMid?: string
  mic?: boolean
}
const peerName = (s: string) =>
  'vesper' + Array.from(decode(s), (n) => n.toString(16).padStart(2, '0')).join('')
const peerKey = (s: string) =>
  encode(Uint8Array.from(s.slice(6).match(/../g) || [], (n) => parseInt(n, 16)).buffer)
export class Signal {
  private socket?: WebSocket
  private peer?: Peer
  private channels = new Map<string, DataConnection>()
  private keys = new Map<string, { key: CryptoKey; last: number }>()
  private counter = 0
  private outgoing = Promise.resolve()
  private incoming = Promise.resolve()
  private stopped = false
  private retry?: number
  private heartbeat?: number
  private last = 0
  private timers = new Set<number>()
  private attempts = 0
  constructor(
    private me: Identity,
    private host: string,
    private status: (ok: boolean) => void,
    private receive: (id: string, m: Message) => Promise<void>,
    private error: (e: unknown) => void,
  ) {}
  // Serialize reads and writes separately to preserve ordered sequence checks through async crypto.
  private async key(id: string) {
    let k = this.keys.get(id)
    if (!k) {
      if (this.keys.size >= 256) throw Error('Room capacity exceeded')
      const pub = await crypto.subtle.importKey('raw', decode(id), ec, true, [])
      // Reject non-canonical encodings of the same point.
      if (encode(await crypto.subtle.exportKey('raw', pub)) !== id) throw Error('Bad identity')
      const key = await crypto.subtle.deriveKey(
        { name: 'ECDH', public: pub },
        this.me.key,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      )
      k = { key, last: 0 }
      this.keys.set(id, k)
    }
    return k
  }
  send(id: string, m: Message) {
    this.outgoing = this.outgoing
      .then(async () => {
        if (this.stopped) return
        const { key } = await this.key(id)
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const body = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: utf.encode(this.me.id + id) },
          key,
          utf.encode(JSON.stringify([++this.counter, m])),
        )
        const data = encode(iv.buffer) + encode(body)
        if (this.socket?.readyState === 1) this.socket.send(id + data)
        else if (this.channels.get(id)?.open) this.channels.get(id)?.send(data)
      })
      .catch(this.error)
    return this.outgoing
  }
  private read(id: string, data: unknown) {
    if (
      typeof data !== 'string' ||
      data.length > 95000 ||
      !/^[\w-]{87}$/.test(id) ||
      id === this.me.id ||
      (this.me.id !== this.host && id !== this.host)
    )
      return
    this.incoming = this.incoming
      .then(async () => {
        if (this.stopped) return
        let msg: Message
        try {
          const k = await this.key(id)
          const buf = await crypto.subtle.decrypt(
            {
              name: 'AES-GCM',
              iv: decode(data.slice(0, 16)),
              additionalData: utf.encode(id + this.me.id),
            },
            k.key,
            decode(data.slice(16)),
          )
          const [seq, m] = JSON.parse(new TextDecoder().decode(buf))
          if (!Number.isSafeInteger(seq) || seq <= k.last || !m || typeof m.type !== 'string') return
          k.last = seq
          msg = m
        } catch {
          return
        }
        if (!this.stopped) await this.receive(id, msg)
      })
      .catch(this.error)
  }
  private ready = () => {
    this.attempts = 0
    this.last = Date.now()
    this.status(true)
  }
  private wake = () => {
    if (!this.stopped && this.retry) {
      clearTimeout(this.retry)
      this.retry = undefined
      this.reset()
      void this.open()
    }
  }
  private reconnect = () => {
    if (this.stopped || this.retry) return
    this.status(false)
    this.retry = window.setTimeout(
      () => {
        this.retry = undefined
        this.reset()
        void this.open()
      },
      Math.min(12000, 800 * 2 ** this.attempts++) + Math.random() * 400,
    )
  }
  async open() {
    if (this.stopped) return
    window.addEventListener('online', this.wake)
    window.addEventListener('offline', this.reconnect)
    this.last = Date.now()
    this.heartbeat = window.setInterval(() => {
      if (Date.now() - this.last > 25000) this.reconnect()
      if (this.socket?.readyState === 1) this.socket.send('ping')
      if (this.peer?.open && (this.me.id === this.host || this.channels.get(this.host)?.open))
        this.last = Date.now()
    }, 7000)
    try {
      if (endpoint) {
        const ws = (this.socket = new WebSocket(
          endpoint.replace(/^http/, 'ws') + '/' + this.host + '/' + this.me.id,
        ))
        ws.onopen = this.ready
        ws.onclose = this.reconnect
        ws.onmessage = (e) => {
          this.last = Date.now()
          if (typeof e.data === 'string' && e.data !== 'pong')
            this.read(e.data.slice(0, 87), e.data.slice(87))
        }
        return
      }
      const { Peer } = await import('peerjs')
      if (this.stopped) return
      const hosting = this.me.id === this.host
      const p = (this.peer = new Peer(peerName(this.me.id), { config: { iceServers: stun }, debug: 0 }))
      const bind = (c: DataConnection) => {
        if (!/^vesper[0-9a-f]{130}$/.test(c.peer) || this.channels.size >= 32) {
          c.close()
          return
        }
        const id = peerKey(c.peer)
        if ((!hosting && id !== this.host) || id === this.me.id) {
          c.close()
          return
        }
        const timeout = window.setTimeout(() => {
          this.timers.delete(timeout)
          if (!c.open) c.close()
        }, 15000)
        this.timers.add(timeout)
        c.on('open', () => {
          clearTimeout(timeout)
          this.timers.delete(timeout)
          this.channels.get(id)?.close()
          this.channels.set(id, c)
          if (!hosting) this.ready()
        })
        c.on('data', (d) => this.read(id, d))
        const lost = () => {
          clearTimeout(timeout)
          this.timers.delete(timeout)
          if (this.channels.get(id) === c) this.channels.delete(id)
          if (!hosting && p === this.peer) this.reconnect()
        }
        c.on('close', lost)
        c.on('error', lost)
      }
      p.on('open', () => {
        if (hosting) this.ready()
        else bind(p.connect(peerName(this.host), { reliable: true }))
      })
      p.on('connection', (c) => (hosting ? bind(c) : c.close()))
      p.on('call', (c) => c.close())
      p.on('disconnected', () => {
        if (p === this.peer) this.reconnect()
      })
      p.on('error', (e) => {
        if (
          p === this.peer &&
          (!hosting || !p.open || e.type === 'network' || e.type === 'socket-error')
        )
          this.reconnect()
      })
    } catch {
      this.reconnect()
    }
  }
  release(id: string) {
    const channel = this.channels.get(id)
    if (!channel) return
    const timer = window.setTimeout(() => {
      this.timers.delete(timer)
      if (this.channels.get(id) === channel) channel.close()
    }, 350)
    this.timers.add(timer)
  }
  private reset() {
    clearInterval(this.heartbeat)
    this.timers.forEach((t) => clearTimeout(t))
    this.timers.clear()
    if (this.socket) {
      this.socket.onclose = this.socket.onopen = this.socket.onmessage = null
      this.socket.close()
      this.socket = undefined
    }
    const p = this.peer
    this.peer = undefined
    p?.destroy()
    this.channels.clear()
  }
  close() {
    window.removeEventListener('online', this.wake)
    window.removeEventListener('offline', this.reconnect)
    this.stopped = true
    clearTimeout(this.retry)
    this.reset()
    this.keys.clear()
  }
}

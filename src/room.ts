import {
  Capture,
  preferences,
  tune,
  audioLimit,
  limit,
  latency,
  prefer,
  opus,
  type Settings,
} from './media'
import { VoiceChat } from './voice'
import { Signal, identity, token, stun, endpoint, type Message } from './signal'
import { sample, Adapt, type Sample } from './stats'

export class Link {
  pc: RTCPeerConnection
  video?: RTCRtpTransceiver
  audio?: RTCRtpTransceiver
  voice?: RTCRtpTransceiver
  private voiceMid?: string
  speaking = false
  history: Sample[] = []
  adapt = new Adapt()
  stream = new MediaStream()
  revision = 0
  candidates: RTCIceCandidateInit[] = []
  last = Date.now()
  failedAt = 0
  lastRestart = 0
  busy = false
  queued = false
  offeredAt = 0
  rebuiltAt = 0
  restart = false
  update = Promise.resolve()
  get stats() {
    return this.history.at(-1)
  }
  constructor(
    public room: Room,
    public id: string,
    public name: string,
  ) {
    const pc = (this.pc = new RTCPeerConnection({
      iceServers: room.servers,
      bundlePolicy: 'max-bundle',
    }))
    if (room.host) {
      this.video = pc.addTransceiver('video', { direction: 'sendonly' })
      this.audio = pc.addTransceiver('audio', { direction: 'sendonly' })
      this.voice = pc.addTransceiver('audio', { direction: 'sendrecv' })
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) void this.send({ type: 'ice', ice: e.candidate.toJSON(), rev: this.revision })
    }
    pc.ontrack = (e) => {
      if (
        e.track.kind === 'audio' &&
        (e.transceiver === this.voice || e.transceiver.mid === this.voiceMid)
      ) {
        room.voice.receive(id, e.track)
        return
      }
      if (!room.host) {
        for (const t of this.stream.getTracks()) if (t.kind === e.track.kind) this.stream.removeTrack(t)
        this.stream.addTrack(e.track)
        latency(pc, room.s.mode)
        room.render()
      }
    }
    const check = () => {
      if (
        pc.connectionState === 'connected' &&
        pc.iceConnectionState !== 'disconnected' &&
        pc.iceConnectionState !== 'failed'
      )
        this.failedAt = 0
      else this.failedAt ||= Date.now()
      room.render()
    }
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = check
    this.failedAt = Date.now()
  }
  send(m: Message) {
    return this.room.signal.send(this.id, m)
  }
  serialize(job: () => Promise<void>) {
    this.update = this.update
      .then(async () => {
        if (this.pc.signalingState !== 'closed') await job()
      })
      .catch((err) => {
        if (this.pc.signalingState !== 'closed') {
          this.failedAt ||= Date.now()
          this.room.error(err)
        }
      })
    return this.update
  }
  async syncVoice() {
    if (!this.voice) return
    const track = this.room.voice.outgoing(this.id)
    const sender = this.voice.sender
    if (sender.track !== track) await sender.replaceTrack(track)
    if (track && this.pc.currentLocalDescription) await tune(sender, { ...this.room.s, audio: 40 }, 0)
  }
  async params() {
    const { s, links } = this.room
    if (this.video && this.audio) {
      await this.syncVoice()
      await tune(this.video.sender, s, limit(s, links.size) * this.adapt.factor)
      await tune(this.audio.sender, { ...s, audio: audioLimit(s, links.size) }, 0)
    }
  }
  sync(negotiate = false) {
    return this.serialize(async () => {
      const { media } = this.room
      if (!this.video || !this.audio) return
      try {
        await this.syncVoice()
        const video = media.video ?? null
        const audio = media.audio ?? null
        if (this.video.sender.track !== video) await this.video.sender.replaceTrack(video)
        if (this.audio.sender.track !== audio) await this.audio.sender.replaceTrack(audio)
      } catch {
        this.room.rebuild(this)
        return
      }
      if (negotiate) this.offer()
      if (this.pc.currentLocalDescription) await this.params()
    })
  }
  offer(restart = false) {
    this.queued = true
    this.restart ||= restart
    void this.serialize(async () => {
      const { pc, room } = this
      if (!this.queued || pc.signalingState !== 'stable') return
      this.queued = false
      prefer(this.video!, room.s)
      this.revision++
      this.candidates = []
      const desc = await pc.createOffer({ iceRestart: this.restart })
      this.restart = false
      await pc.setLocalDescription(desc)
      this.offeredAt = Date.now()
      await this.send({
        type: 'offer',
        sdp: desc.sdp,
        rev: this.revision,
        name: room.s.codec,
        stereo: room.s.stereo,
        bitrate: room.s.audio,
        voiceMid: this.voice?.mid ?? undefined,
      })
    })
  }
  handle(m: Message) {
    void this.serialize(async () => {
      const { pc, room } = this
      if (typeof m.rev !== 'number' || !Number.isSafeInteger(m.rev) || m.rev < this.revision) return
      if (
        m.type === 'ice' &&
        m.ice &&
        typeof m.ice.candidate === 'string' &&
        m.ice.candidate.length < 4096
      ) {
        if (
          m.rev !== this.revision ||
          !pc.remoteDescription ||
          pc.signalingState === 'have-local-offer'
        ) {
          if (this.candidates.length < 128) this.candidates.push(m.ice)
        } else await pc.addIceCandidate(m.ice).catch(() => {})
        return
      }
      if (typeof m.sdp !== 'string' || m.sdp.length > 65000) return
      if (!room.host && m.type === 'offer') {
        this.revision = m.rev
        this.voiceMid = typeof m.voiceMid === 'string' ? m.voiceMid : undefined
        await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp })
        this.voice = pc
          .getTransceivers()
          .find((t) => t.mid === this.voiceMid && t.receiver.track.kind === 'audio')
        if (this.voice) {
          this.voice.direction = 'sendrecv'
          await this.syncVoice()
        }
        const v = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video')
        if (v && typeof m.name === 'string') prefer(v, { ...room.s, codec: m.name })
        latency(pc, room.s.mode)
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        await this.syncVoice()
        room.render()
        await this.send({
          type: 'answer',
          rev: this.revision,
          sdp: opus(answer.sdp!, !!m.stereo, Math.max(32, Math.min(510, Number(m.bitrate) || 128))),
        })
      } else if (
        room.host &&
        m.type === 'answer' &&
        m.rev === this.revision &&
        pc.signalingState === 'have-local-offer'
      ) {
        await pc.setRemoteDescription({ type: 'answer', sdp: m.sdp })
        this.offeredAt = 0
        await this.params()
        if (this.queued) this.offer()
      } else return
      for (const ice of this.candidates.splice(0)) await pc.addIceCandidate(ice).catch(() => {})
    })
  }
  async tick() {
    if (this.busy) return
    this.busy = true
    try {
      const now = Date.now()
      if (
        ((this.failedAt && now - this.failedAt > 5500) ||
          (this.offeredAt && now - this.offeredAt > 12000)) &&
        now - this.lastRestart > 10000 &&
        this.room.online
      ) {
        this.lastRestart = now
        this.offeredAt = 0
        if (this.room.host) {
          if (this.pc.signalingState === 'have-local-offer')
            await this.serialize(async () => {
              if (this.pc.signalingState === 'have-local-offer')
                await this.pc.setLocalDescription({ type: 'rollback' })
            })
          this.offer(true)
        } else void this.send({ type: 'restart' })
      }
      if (!this.room.live) return
      const s = await sample(this.pc, this.room.host, this.stats)
      this.history = [...this.history.slice(-44), s]
      if (this.room.host && this.room.live && this.adapt.update(s))
        void this.serialize(() => this.params())
    } catch (e) {
      if (this.pc.connectionState !== 'closed') this.room.error(e)
    } finally {
      this.busy = false
    }
  }
  close() {
    this.pc.onconnectionstatechange =
      this.pc.oniceconnectionstatechange =
      this.pc.onicecandidate =
      this.pc.ontrack =
        null
    this.room.voice.remove(this.id)
    this.pc.close()
    this.stream.getTracks().forEach((t) => t.stop())
  }
}
type Invite = { host: string; token: string }
export class Room {
  signal!: Signal
  host: boolean
  hostId = ''
  secret = token()
  links = new Map<string, Link>()
  pending = new Map<string, { name: string; last: number }>()
  banned = new Set<string>()
  media = new Capture()
  voice: VoiceChat
  servers = stun
  s = preferences()
  online = false
  locked = false
  ended = ''
  warning = ''
  live = false
  paused = false
  audible = false
  since = 0
  joined = false
  waiting = false
  lastHost = Date.now()
  timer?: number
  refresh?: number

  private ticks = 0
  get ticksElapsed() {
    return this.ticks > 3
  }
  private selecting = false
  get invite() {
    return location.origin + location.pathname + '#' + this.hostId + '.' + this.secret
  }
  get link() {
    return this.links.get(this.hostId)
  }
  get pendingConnection() {
    return !this.host && Date.now() - this.lastHost > 13000
  }
  constructor(
    public render: () => void,
    public inviteData?: Invite,
    public name = 'Host',
  ) {
    this.host = !inviteData
    this.voice = new VoiceChat(this.host, render)
  }
  async start() {
    this.voice.start()
    const me = await identity()
    if (this.ended) return
    this.hostId = this.inviteData?.host || me.id
    this.signal = new Signal(
      me,
      this.hostId,
      (ok) => {
        this.online = ok
        if (ok) {
          if (!this.host) this.hello()
          else for (const l of this.links.values()) void l.send(this.state())
        }
        this.render()
      },
      this.receive,
      this.error,
    )
    void this.signal.open()
    this.timer = window.setInterval(() => this.tick(), 1500)
    this.render()
  }
  error = (e: unknown) => {
    if (this.ended) return
    const name = e instanceof DOMException ? e.name : ''
    this.warning =
      name === 'NotAllowedError'
        ? 'Sharing canceled or permission denied. Try again and allow access in the browser picker.'
        : name === 'NotReadableError'
          ? 'The source is busy. Check OS permissions or choose a different source.'
          : name === 'NotFoundError'
            ? 'No compatible input found. Check your devices.'
            : e instanceof Error
              ? e.message
              : 'Connection interrupted. Retrying…'
    this.render()
  }
  microphone() {
    if (this.ended || (!this.host && !this.link?.voice)) return
    this.warning = ''
    void this.voice
      .toggle(this.s.mic, () => {
        if (!this.host) {
          const l = this.link
          if (l) void l.serialize(() => l.syncVoice())
          this.hello()
        }
        this.render()
      })
      .catch(this.error)
  }
  hello() {
    void this.signal.send(this.hostId, {
      type: 'join',
      token: this.inviteData!.token,
      name: this.name,
      rev: this.link?.revision,
      mic: !!this.voice.mic,
    })
  }
  tick() {
    const now = Date.now()
    for (const l of this.links.values()) {
      if (this.host && now - l.last > 45000 && l.pc.connectionState !== 'connected') {
        this.drop(l.id)
        this.signal.release(l.id)
        continue
      }
      void l.tick()
    }
    for (const [id, p] of this.pending)
      if (now - p.last > 25000) {
        this.pending.delete(id)
        this.signal.release(id)
      }
    if (++this.ticks % 3 === 0 && this.online) {
      if (!this.host) this.hello()
    }
    if (!this.host && now - this.lastHost > 90000 && this.link?.pc.connectionState !== 'connected') {
      this.finish('Host unavailable. Check the invite or ask for a new room.')
      return
    }
    this.render()
  }
  state(): Message {
    return {
      type: 'state',
      live: this.live,
      paused: this.media.paused,
      audio: !!this.media.audio,
      mode: this.s.mode,
    }
  }
  receive = async (id: string, m: Message) => {
    if (this.ended) return
    const l = this.links.get(id)
    if (this.host) {
      if (m.type === 'leave') {
        this.drop(id)
        this.signal.release(id)
        return
      }
      if (m.type === 'join') {
        if (l) {
          l.last = Date.now()
          if (l.speaking !== (m.mic === true)) {
            l.speaking = m.mic === true
            this.render()
          }
          if (m.rev === undefined) {
            void l.send({ type: 'approved', servers: this.servers })
            l.failedAt ||= Date.now()
          }
          void l.send(this.state())
          return
        }
        if (this.banned.has(id) || m.token !== this.secret) {
          void this.reject(id, 'This invitation has expired. Request a new link.')
          return
        }
        if (this.locked || this.links.size >= 5 || (this.pending.size >= 12 && !this.pending.has(id))) {
          void this.reject(id, this.locked ? 'The room is locked.' : 'The room is full.')
          return
        }
        if (
          typeof m.name !== 'string' ||
          !m.name.trim() ||
          m.name.length > 32 ||
          /[\u202a-\u202e\u2066-\u2069]/u.test(m.name)
        ) {
          void this.reject(id, 'Choose a different display name.')
          return
        }
        this.pending.set(id, { name: m.name.trim(), last: Date.now() })
        void this.signal.send(id, { type: 'pending' })
      } else if (l) {
        l.last = Date.now()
        if (m.type === 'restart' && Date.now() - l.lastRestart > 5000) {
          l.failedAt ||= Date.now() - 6000
          l.lastRestart = 0
        } else if (m.type === 'answer' || m.type === 'ice') l.handle(m)
      }
    } else {
      this.lastHost = Date.now()
      if (m.type === 'closed') {
        this.finish(typeof m.reason === 'string' ? m.reason : 'Room ended')
        return
      }
      if (m.type === 'pending') {
        this.waiting = true
        if (l) {
          l.close()
          this.links.delete(id)
          this.voice.off()
          this.joined = false
          this.live = false
        }
      }
      if (m.type === 'approved' || m.type === 'turn') {
        if (Array.isArray(m.servers)) this.setServers(m.servers)
        if (m.type === 'approved') {
          l?.close()
          this.links.set(id, new Link(this, id, 'Host'))
          this.joined = true
        }
      } else if (m.type === 'state') {
        this.live = m.live === true
        this.paused = m.paused === true
        this.audible = m.audio === true
        if (this.live && !this.since) this.since = Date.now()
        if (!this.live) {
          this.since = 0
          if (l) l.history = []
        }
        if (l && typeof m.mode === 'string') {
          this.s.mode = m.mode
          latency(l.pc, m.mode)
        }
      } else if (l && (m.type === 'offer' || m.type === 'ice')) l.handle(m)
    }
    this.render()
  }
  approve(id: string) {
    const p = this.pending.get(id)
    if (!p || this.locked || this.links.size >= 5) return
    this.pending.delete(id)
    this.connect(id, p.name)
  }
  private connect(id: string, name: string, rebuiltAt = 0) {
    const l = new Link(this, id, name)
    l.rebuiltAt = rebuiltAt
    this.links.set(id, l)
    void l.send({ type: 'approved', servers: this.servers })
    void l.send(this.state())
    void l.sync(true)
    this.rebalance()
    this.render()
  }
  rebuild(l: Link) {
    // A pending replaceTrack can reject after removal. Never restore revoked access.
    if (this.ended || this.links.get(l.id) !== l || this.banned.has(l.id)) return
    this.drop(l.id)
    if (Date.now() - l.rebuiltAt < 10000) {
      this.error(new Error('Could not replace the media source. Try another screen or codec.'))
      void this.reject(l.id, 'The selected source failed. Ask the host to switch sources and rejoin.')
      return
    }
    this.connect(l.id, l.name, Date.now())
  }
  async reject(id: string, reason = 'The host declined your request.') {
    this.pending.delete(id)
    this.banned.add(id)
    this.render()
    await this.signal.send(id, { type: 'closed', reason })
    this.signal.release(id)
  }
  drop(id: string) {
    this.pending.delete(id)
    this.links.get(id)?.close()
    this.links.delete(id)
    this.rebalance()
    this.render()
  }
  remove(id: string) {
    this.drop(id)
    void this.reject(id, 'The host removed you from the room.')
    this.rotate()
  }
  rotate() {
    this.secret = token()
    for (const id of this.pending.keys())
      void this.reject(id, 'The invitation changed. Ask for a new link.')
    this.render()
  }
  lock() {
    this.locked = !this.locked
    if (this.locked) for (const id of this.pending.keys()) void this.reject(id, 'The room is locked.')
    this.render()
  }
  rebalance() {
    for (const l of this.links.values()) void l.serialize(() => l.params())
  }
  publish = () => {
    this.live = !!this.media.video
    if (this.live && !this.since) this.since = Date.now()
    if (!this.live) this.since = 0
    for (const l of this.links.values()) {
      if (!this.live) {
        l.history = []
        l.adapt = new Adapt()
      }
      void l.sync()
      void l.send(this.state())
    }
    this.render()
  }
  async share() {
    if (this.selecting) return
    const original = this.media.screen
    this.selecting = true
    this.warning = ''
    this.voice.resumePlayback()
    try {
      // A boost for a quiet movie should not carry over to a louder source.
      const next = original ? { ...this.s, system: Math.min(100, this.s.system) } : this.s
      await this.media.select(next, this.stop, this.publish, () => !this.ended && this.selecting)
      if (this.media.screen !== original) this.s.system = next.system
      if (!this.ended) this.publish()
    } catch (e) {
      if (this.media.screen !== original) this.stop()
      else if (!original) this.media.clear()
      this.error(e)
    } finally {
      this.selecting = false
      if (!this.ended) this.voice.resumePlayback()
    }
  }
  confirmAudio(allow: boolean) {
    if (!this.media.confirmWindow) return
    this.media.confirmWindow = false
    if (!allow) this.media.screen?.getAudioTracks().forEach((t) => t.stop())
    this.media.levels(this.s)
    this.publish()
  }
  stop = () => {
    this.selecting = false
    this.s.system = Math.min(100, this.s.system)
    this.media.clear()
    this.voice.off()
    this.publish()
  }
  async configure(change: Partial<Settings>) {
    const before = this.s
    this.s = { ...before, ...change }
    try {
      localStorage.setItem(
        'vesper-settings',
        JSON.stringify({ ...this.s, system: Math.min(100, this.s.system) }),
      )
    } catch {
      /* Memory only */
    }
    this.render()
    const previousAudio = this.media.audio
    this.media.levels(this.s)
    this.voice.level(this.s.mic)
    if ('mic' in change || ('system' in change && previousAudio === this.media.audio)) return
    if ('height' in change || 'fps' in change || 'hint' in change) await this.media.configure(this.s)
    const renegotiate =
      before.codec !== this.s.codec || before.stereo !== this.s.stereo || before.audio !== this.s.audio
    for (const l of this.links.values()) {
      void l.sync(renegotiate)
      void l.send(this.state())
    }
    this.render()
  }
  setServers(servers: RTCIceServer[]) {
    if (!servers.length || servers.length > 12) return
    if (
      !servers.every(
        (server) =>
          server &&
          [server.urls]
            .flat()
            .every((url) => typeof url === 'string' && /^(?:stun|turn|turns):[^\s]+$/.test(url)),
      )
    )
      throw Error('Invalid ICE configuration')
    this.servers = servers
    for (const l of this.links.values()) {
      l.pc.setConfiguration({ ...l.pc.getConfiguration(), iceServers: servers })
      if (this.host) {
        void l.send({ type: 'turn', servers })
        if (l.failedAt || l.stats?.route === 'Relayed') l.offer(true)
      }
    }
    this.render()
  }
  async turn(pass: string) {
    if (
      !/^(https|wss):\/\//.test(endpoint) &&
      !/^(http|ws):\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(endpoint)
    )
      throw Error('Use a secure signaling server for TURN.')
    const r = await fetch(endpoint.replace(/^ws/, 'http') + '/turn', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + pass },
    })
    if (!r.ok) throw Error('TURN unavailable. Check your host passphrase and Worker configuration.')
    const { iceServers } = await r.json()
    if (![iceServers].flat().some((s) => s?.credential && /turns?:/.test(String(s.urls))))
      throw Error('The relay service returned no TURN credentials.')
    if (this.ended) return
    this.setServers([...stun, ...[iceServers].flat()])
    clearTimeout(this.refresh)
    this.refresh = window.setTimeout(() => void this.turn(pass).catch(this.error), 3 * 3600000)
  }
  finish(reason = 'Room ended') {
    if (this.ended) return
    this.ended = reason
    clearInterval(this.timer)
    clearTimeout(this.refresh)
    this.media.clear()
    const sent = this.host
      ? [...new Set([...this.pending.keys(), ...this.links.keys()])].map((id) =>
          this.signal.send(id, { type: 'closed', reason: 'The host ended the room.' }),
        )
      : [this.signal?.send(this.hostId, { type: 'leave' })]
    for (const l of this.links.values()) l.close()
    this.voice.close()
    this.links.clear()
    this.pending.clear()
    void Promise.allSettled(sent).then(() => window.setTimeout(() => this.signal?.close(), 180))
    this.render()
  }
}

import { stop } from './media'

// The host sends each listener a separate mix containing every voice except
// their own. Screen audio never enters this graph or the host's speakers.
export class VoiceChat {
  private context?: AudioContext
  private players = new Map<string, HTMLAudioElement>()
  private paused = new Set<HTMLAudioElement>()
  private local?: MediaStreamAudioSourceNode
  private gain?: GainNode
  private inputs = new Map<string, MediaStreamAudioSourceNode>()
  private outputs = new Map<string, MediaStreamAudioDestinationNode>()
  private generation = 0
  mic?: MediaStream
  requesting = false
  muted = false
  constructor(
    private host: boolean,
    private changed: () => void,
  ) {}
  get blocked() {
    return this.paused.size > 0 || (!!this.context && this.context.state !== 'running')
  }
  start() {
    if (!window.AudioContext) return
    const ctx = (this.context ??= new AudioContext({ latencyHint: 'interactive' }))
    ctx.onstatechange = this.changed
    void ctx.resume().catch(this.changed)
  }
  listen() {
    if (this.blocked) {
      this.muted = false
      this.start()
    } else this.muted = !this.muted
    for (const player of this.players.values()) {
      player.muted = this.muted
      if (!this.muted) this.play(player)
    }
    this.changed()
  }
  private play(player: HTMLAudioElement) {
    void player
      .play()
      .then(() => {
        this.paused.delete(player)
        this.changed()
      })
      .catch(() => {
        if (player.srcObject) {
          this.paused.add(player)
          this.changed()
        }
      })
  }
  private releasePlayer(id: string) {
    const player = this.players.get(id)
    if (!player) return
    player.pause()
    player.srcObject = null
    this.players.delete(id)
    this.paused.delete(player)
  }
  receive(id: string, track: MediaStreamTrack) {
    if (!this.context) return
    this.releasePlayer(id)
    // Chromium needs a media element pulling remote WebRTC audio for Web Audio mixing.
    const player = new Audio()
    player.srcObject = new MediaStream([track])
    player.muted = this.muted
    this.players.set(id, player)
    this.play(player)
    this.inputs.get(id)?.disconnect()
    const source = this.context.createMediaStreamSource(new MediaStream([track]))
    this.inputs.set(id, source)

    if (this.host) for (const [other, out] of this.outputs) if (other !== id) source.connect(out)
  }
  outgoing(id: string) {
    if (!this.host) return this.mic?.getAudioTracks()[0] ?? null
    if (!this.context) return null
    let out = this.outputs.get(id)
    if (!out) {
      out = this.context.createMediaStreamDestination()
      this.outputs.set(id, out)
      this.gain?.connect(out)
      for (const [other, input] of this.inputs) if (other !== id) input.connect(out)
    }
    return out.stream.getAudioTracks()[0]
  }
  remove(id: string) {
    this.releasePlayer(id)
    this.inputs.get(id)?.disconnect()
    this.inputs.delete(id)
    const out = this.outputs.get(id)
    if (out) {
      for (const input of this.inputs.values()) input.disconnect(out)
      this.gain?.disconnect(out)
      stop(out.stream)
      this.outputs.delete(id)
    }
  }
  level(percent: number) {
    if (this.gain) this.gain.gain.value = percent / 100
  }
  off() {
    this.generation++
    this.requesting = false
    stop(this.mic)
    this.mic = undefined
    this.local?.disconnect()
    this.gain?.disconnect()
    this.local = this.gain = undefined
  }
  async toggle(level: number, notify: () => void) {
    if (this.requesting) return
    if (this.mic) {
      this.off()
      notify()
      return
    }
    const generation = ++this.generation
    this.start()
    if (!this.context || !navigator.mediaDevices?.getUserMedia)
      throw Error('Microphone access needs a browser with audio support and HTTPS.')
    this.requesting = true
    this.changed()
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      if (generation !== this.generation) {
        stop(stream)
        return
      }
      this.mic = stream
      if (this.host) {
        this.local = this.context.createMediaStreamSource(stream)
        this.gain = this.context.createGain()
        this.level(level)
        this.local.connect(this.gain)
        for (const out of this.outputs.values()) this.gain.connect(out)
      }
      stream.getAudioTracks()[0].onended = () => {
        if (this.mic === stream) {
          this.off()
          notify()
        }
      }
      notify()
    } catch (e) {
      if (generation !== this.generation) return
      this.off()
      throw e instanceof DOMException && e.name === 'NotAllowedError'
        ? Error(
            'Microphone access denied. Allow the microphone in your browser’s site settings and try again.',
          )
        : e
    } finally {
      if (generation === this.generation) this.requesting = false
      this.changed()
    }
  }
  close() {
    this.off()
    for (const id of new Set([...this.outputs.keys(), ...this.inputs.keys()])) this.remove(id)
    if (this.context) {
      this.context.onstatechange = null
      void this.context.close()
    }
    this.context = undefined
  }
}

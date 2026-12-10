export const defaults = {
  height: 0,
  fps: 30,
  video: 8,
  audio: 160,
  upload: 20,
  codec: 'Auto',
  mode: 'Balanced',
  hint: 'Detail',
  stereo: true,
  system: 90,
  mic: 75,
}
export type Settings = typeof defaults
export function preferences() {
  const s = { ...defaults }
  try {
    const data = JSON.parse(localStorage.getItem('vesper-settings') || '{}')
    for (const [k, v] of Object.entries(s))
      if (typeof data[k] === typeof v) Object.assign(s, { [k]: data[k] })
  } catch {
    /* Private browsing may disable persistence. */
  }
  return s
}
export function codecs() {
  const caps = window.RTCRtpSender?.getCapabilities?.('video')?.codecs || []
  return [
    'Auto',
    ...['H264', 'VP8', 'VP9', 'AV1'].filter((name) =>
      caps.some((c) => c.mimeType.toUpperCase() === 'VIDEO/' + name),
    ),
  ]
}
export function prefer(t: RTCRtpTransceiver, s: Settings) {
  if (!t.setCodecPreferences || !RTCRtpReceiver.getCapabilities) return
  const caps = RTCRtpReceiver.getCapabilities('video')?.codecs || []
  const wanted = s.codec === 'Auto' ? '' : s.codec
  try {
    t.setCodecPreferences(
      wanted
        ? [...caps].sort(
            (a, b) =>
              Number(b.mimeType.toUpperCase() === 'VIDEO/' + wanted) -
              Number(a.mimeType.toUpperCase() === 'VIDEO/' + wanted),
          )
        : [],
    )
  } catch {
    t.setCodecPreferences([])
  }
}
// Advertise receiver Opus preferences in the signaled answer. Local SDP stays browser-generated.
export function opus(sdp: string, stereo: boolean, bitrate: number) {
  const id = sdp.match(/a=rtpmap:(\d+) opus\/48000/i)?.[1]
  if (!id) return sdp
  const pattern = new RegExp('a=fmtp:' + id + ' ([^\\r\\n]*)')
  const params = (sdp.match(pattern)?.[1] || '')
    .split(';')
    .filter((p) => p && !/^\s*(stereo|sprop-stereo|maxaveragebitrate)=/.test(p))
  const line =
    'a=fmtp:' +
    id +
    ' ' +
    params
      .concat([
        'stereo=' + Number(stereo),
        'sprop-stereo=' + Number(stereo),
        'maxaveragebitrate=' + bitrate * 1000,
      ])
      .join(';')
  return pattern.test(sdp)
    ? sdp.replace(pattern, line)
    : sdp.replace(new RegExp('a=rtpmap:' + id + ' [^\\r\\n]*'), '$&\r\n' + line)
}
export const stop = (stream?: MediaStream) => stream?.getTracks().forEach((t) => t.stop())
export class Capture {
  screen?: MediaStream
  mic?: MediaStream
  context?: AudioContext
  mix?: MediaStreamAudioDestinationNode
  systemGain?: GainNode
  micGain?: GainNode
  paused = false
  muted = false
  get video() {
    return this.screen?.getVideoTracks()[0]
  }
  get system() {
    return this.screen?.getAudioTracks().some((t) => t.readyState === 'live') || false
  }
  get audio() {
    return this.system || this.mic ? this.mix?.stream.getAudioTracks()[0] : undefined
  }
  private source(stream: MediaStream) {
    const ctx = this.context!
    const gain = ctx.createGain()
    ctx.createMediaStreamSource(stream).connect(gain).connect(this.mix!)
    return gain
  }
  async select(s: Settings, ended: () => void, changed: () => void, active: () => boolean) {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: s.fps, max: 60 } },
      audio: {
        channelCount: 2,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      systemAudio: 'include',
      windowAudio: 'window',
      surfaceSwitching: 'include',
      selfBrowserSurface: 'exclude',
    } as DisplayMediaStreamOptions)
    if (!active()) {
      stop(stream)
      return
    }
    stop(this.screen)
    this.screen = stream
    this.paused = false
    this.video!.onended = ended
    this.systemGain?.disconnect()
    this.systemGain = undefined
    this.context ??= new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })
    this.mix ??= this.context.createMediaStreamDestination()
    void this.context.resume()
    if (this.system) {
      this.systemGain = this.source(stream)
      stream.getAudioTracks()[0].onended = changed
    }
    await this.configure(s)
  }
  private requesting = false
  async microphone(s: Settings, changed: () => void) {
    if (this.requesting) return
    this.requesting = true
    try {
      await this.toggleMic(s, changed)
    } finally {
      this.requesting = false
    }
  }
  private async toggleMic(s: Settings, changed: () => void) {
    if (this.mic) {
      stop(this.mic)
      this.mic = undefined
      this.micGain?.disconnect()
      this.micGain = undefined
    } else {
      const ctx = this.context
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      })
      if (!ctx || ctx !== this.context || !this.video) {
        stop(mic)
        return
      }
      this.mic = mic
      this.micGain = this.source(mic)
      mic.getAudioTracks()[0].onended = () => {
        this.mic = undefined
        this.micGain?.disconnect()
        changed()
      }
      this.levels(s)
    }
    changed()
  }
  levels(s: Settings) {
    if (this.systemGain) this.systemGain.gain.value = this.muted ? 0 : s.system / 100
    if (this.micGain) this.micGain.gain.value = s.mic / 100
  }
  async configure(s: Settings) {
    this.levels(s)
    const v = this.video
    if (!v) return
    v.contentHint = s.hint.toLowerCase()
    v.enabled = !this.paused
    const height = s.height || 2160
    try {
      await v.applyConstraints({ height: { max: height }, frameRate: { ideal: s.fps, max: s.fps } })
    } catch {
      await v.applyConstraints({ frameRate: { ideal: s.fps } }).catch(() => {})
    }
  }
  clear() {
    stop(this.screen)
    stop(this.mic)
    stop(this.mix?.stream)
    void this.context?.close()
    this.screen = this.mic = this.mix = this.context = this.systemGain = this.micGain = undefined
    this.paused = false
    this.muted = false
  }
}
export function limit(s: Settings, count: number) {
  return Math.min(s.video, (s.upload * 0.9) / Math.max(1, count) - audioLimit(s, count) / 1000)
}
export function audioLimit(s: Settings, count: number) {
  return Math.min(s.audio, Math.floor((s.upload * 250) / Math.max(1, count)))
}
export function autoHeight(mbps: number, fps: number) {
  const capacity = mbps / (fps > 30 ? 1.45 : 1)
  return capacity < 1.4 ? 480 : capacity < 3.5 ? 720 : capacity < 10 ? 1080 : capacity < 20 ? 1440 : 2160
}
export async function tune(sender: RTCRtpSender, s: Settings, mbps: number) {
  if (!sender.track) return
  const p = sender.getParameters(),
    e = p.encodings[0]
  if (!e) return
  const video = sender.track.kind === 'video'
  e.maxBitrate = video ? Math.round(mbps * 1e6) : s.audio * 1000
  if (video) {
    const h = sender.track.getSettings().height || 0
    e.scaleResolutionDownBy = Math.max(1, h / (s.height || autoHeight(mbps, s.fps)))
    e.maxFramerate = s.fps
    p.degradationPreference =
      s.mode === 'Quality'
        ? 'maintain-resolution'
        : s.mode === 'Low latency'
          ? 'maintain-framerate'
          : 'balanced'
  }
  try {
    await sender.setParameters(p)
  } catch {
    const safe = sender.getParameters()
    if (safe.encodings[0]) {
      safe.encodings[0].maxBitrate = e.maxBitrate
      await sender.setParameters(safe)
    }
  }
}
export function latency(pc: RTCPeerConnection, mode: string) {
  for (const r of pc.getReceivers()) {
    try {
      if ('jitterBufferTarget' in r)
        r.jitterBufferTarget = mode === 'Low latency' ? 0 : mode === 'Quality' ? 100 : null
    } catch {
      /* Browser controlled */
    }
  }
}

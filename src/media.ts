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
  system: 100,
  mic: 75,
}
export type Settings = typeof defaults
export const maxSharedVolume = 800
// Reserve enough headroom for an 8x boost before the waveshaper clamps its
// input to [-1, 1]. Only round off loud peaks, leaving quiet passages linear.
const headroom = maxSharedVolume / 100
const peakCurve = Float32Array.from({ length: 32769 }, (_, i) => {
  const x = (i / 16384 - 1) * headroom
  const peak = Math.abs(x)
  return peak <= 0.85 ? x : Math.sign(x) * (0.85 + 0.13 * Math.tanh((peak - 0.85) / 0.13))
})
export function preferences() {
  const s = { ...defaults }
  try {
    const data = JSON.parse(localStorage.getItem('vesper-settings') || '{}')
    for (const [k, v] of Object.entries(s))
      if (typeof data[k] === typeof v) Object.assign(s, { [k]: data[k] })
  } catch {
    /* Private browsing may disable persistence. */
  }
  s.system = Math.max(0, Math.min(100, s.system))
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
  source: 'app' | 'system' = 'app'
  confirmWindow = false
  analyser?: AnalyserNode
  private input?: MediaStreamAudioSourceNode
  private unity = true
  context?: AudioContext
  mix?: MediaStreamAudioDestinationNode
  systemGain?: GainNode
  private peaks?: WaveShaperNode

  paused = false
  muted = false
  get video() {
    return this.screen?.getVideoTracks()[0]
  }
  get system() {
    return this.screen?.getAudioTracks().some((t) => t.readyState === 'live') || false
  }
  get audio() {
    if (!this.system || this.confirmWindow) return undefined
    return this.unity ? this.screen?.getAudioTracks()[0] : this.mix?.stream.getAudioTracks()[0]
  }
  resume() {
    void this.context?.resume().catch(() => {})
  }
  async select(s: Settings, ended: () => void, changed: () => void, active: () => boolean) {
    const app = this.source === 'app'
    this.context ??= new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })
    this.resume()
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: app ? 'window' : 'monitor', frameRate: { ideal: s.fps, max: 60 } },
      audio: {
        channelCount: 2,
        restrictOwnAudio: true,
        suppressLocalAudioPlayback: false,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      systemAudio: app ? 'exclude' : 'include',
      windowAudio: app ? 'window' : 'system',
      surfaceSwitching: 'include',
      selfBrowserSurface: 'exclude',
    } as DisplayMediaStreamOptions)
    if (!active()) {
      stop(stream)
      return
    }
    const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface
    // Picker preferences are hints. Never forward desktop or unidentified
    // audio in app mode. Some browsers offer system audio even for a window.
    if (app && surface !== 'browser' && surface !== 'window') {
      for (const track of stream.getAudioTracks()) {
        track.stop()
        stream.removeTrack(track)
      }
    }
    this.confirmWindow = app && surface === 'window' && !!stream.getAudioTracks().length
    if (this.confirmWindow) stream.getAudioTracks().forEach((t) => (t.enabled = false))
    stop(this.screen)
    this.screen = stream
    this.paused = false
    this.video!.onended = ended
    this.input?.disconnect()
    this.systemGain?.disconnect()
    this.peaks?.disconnect()
    this.peaks = undefined
    this.analyser = this.input = this.systemGain = undefined
    this.mix ??= this.context.createMediaStreamDestination()
    this.resume()
    if (this.system) {
      const track = stream.getAudioTracks()[0]
      this.input = this.context.createMediaStreamSource(new MediaStream([track]))
      this.analyser = this.context.createAnalyser()
      this.analyser.fftSize = 1024
      this.systemGain = this.context.createGain()
      this.systemGain.gain.value = s.system / maxSharedVolume
      this.peaks = this.context.createWaveShaper()
      this.peaks.curve = peakCurve
      this.input.connect(this.systemGain).connect(this.peaks).connect(this.mix)
      this.peaks.connect(this.analyser)
      track.onended = () => {
        if (this.screen !== stream) return
        this.confirmWindow = false
        changed()
      }
    }
    await this.configure(s)
  }
  levels(s: Settings) {
    // At 100% keep sending the original capture without any processing.
    this.unity = s.system === 100
    const track = this.screen?.getAudioTracks()[0]
    if (track) track.enabled = !this.confirmWindow && !this.muted && s.system > 0
    if (this.systemGain && this.context) {
      const gain = this.systemGain.gain
      const now = this.context.currentTime
      gain.cancelScheduledValues(now)
      gain.setTargetAtTime(this.muted ? 0 : s.system / maxSharedVolume, now, 0.012)
    }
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
    this.confirmWindow = false
    stop(this.screen)
    stop(this.mix?.stream)
    void this.context?.close()
    this.screen = this.mix = this.context = this.systemGain = this.analyser = this.input = undefined
    this.peaks = undefined
    this.paused = false
    this.muted = false
  }
}
export function limit(s: Settings, count: number) {
  return Math.min(s.video, (s.upload * 0.9) / Math.max(1, count) - (audioLimit(s, count) + 40) / 1000)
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

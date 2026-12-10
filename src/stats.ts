export type Sample = {
  time: number
  bytes: number
  rate?: number
  video?: number
  audio?: number
  size?: string
  fps?: number
  rtt?: number
  jitter?: number
  loss?: number
  dropped?: number
  codec?: string
  route?: string
  encoder?: string
  encode?: number
  reason?: string
  packets: number
  lost?: number
  frames?: number
  encodeTime?: number
  videoBytes: number
  audioBytes: number
  available?: number
  ssrc?: number
}
export async function sample(pc: RTCPeerConnection, host: boolean, old?: Sample): Promise<Sample> {
  const report = await pc.getStats()
  const rows = Array.from(report.values())
  const transport = rows.find((x) => x.type === 'transport' && x.selectedCandidatePairId)
  const pair =
    report.get(transport?.selectedCandidatePairId) ||
    rows.find((x) => x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded')
  const path = pair && [report.get(pair.localCandidateId), report.get(pair.remoteCandidateId)]
  const tracks = rows.filter((r) => r.type === (host ? 'outbound-rtp' : 'inbound-rtp'))
  const v = tracks.find((x) => x.kind === 'video')
  const audio = tracks.filter((x) => x.kind === 'audio')
  const remote = host
    ? report.get(v?.remoteId) || rows.find((x) => x.type === 'remote-inbound-rtp' && x.kind === 'video')
    : v
  const field = host ? 'bytesSent' : 'bytesReceived'
  const videoBytes = v?.[field] || 0,
    audioBytes = audio.reduce((sum, x) => sum + (x[field] || 0), 0)
  const s: Sample = {
    time: performance.now(),
    videoBytes,
    audioBytes,
    bytes: videoBytes + audioBytes,
    packets: v?.[host ? 'packetsSent' : 'packetsReceived'] || 0,
    lost: remote?.packetsLost,
    ssrc: v?.ssrc,
    frames: host ? v?.framesEncoded : v?.framesDecoded,
    encodeTime: v?.totalEncodeTime,
    size: v?.frameWidth ? v.frameWidth + ' × ' + v.frameHeight : undefined,
    fps: v?.framesPerSecond,
    codec: report.get(v?.codecId)?.mimeType?.split('/')[1],
    dropped: v?.framesDropped,
    route: path?.every(Boolean)
      ? path.some((x: { candidateType: string }) => x.candidateType === 'relay')
        ? 'Relayed'
        : 'Direct'
      : undefined,
    encoder: v?.encoderImplementation,
    reason: v?.qualityLimitationReason,
  }
  const rtt = pair?.currentRoundTripTime ?? remote?.roundTripTime
  if (rtt != null) s.rtt = rtt * 1000
  if (remote?.jitter != null) s.jitter = remote.jitter * 1000
  if (pair?.availableOutgoingBitrate) s.available = pair.availableOutgoingBitrate / 1e6
  if (old && old.ssrc === s.ssrc && s.time > old.time) {
    const dt = (s.time - old.time) / 1000
    if (s.bytes >= old.bytes) {
      s.rate = ((s.bytes - old.bytes) * 8) / dt / 1e6
      s.video = (Math.max(0, s.videoBytes - old.videoBytes) * 8) / dt / 1e6
      s.audio = (Math.max(0, s.audioBytes - old.audioBytes) * 8) / dt / 1000
    }
    const df = (s.frames || 0) - (old.frames || 0)
    if (s.frames != null && df >= 0) s.fps ??= df / dt
    if (df > 0 && s.encodeTime != null && old.encodeTime != null)
      s.encode = ((s.encodeTime - old.encodeTime) * 1000) / df
    const dp = s.packets - old.packets
    if (dp > 0 && s.lost != null && old.lost != null) {
      const loss = Math.max(0, s.lost - old.lost)
      s.loss = Math.min(100, (100 * loss) / (dp + (host ? 0 : loss)))
    }
  }
  if (remote?.fractionLost != null && host) s.loss = remote.fractionLost * 100
  return s
}
export function congested(s: Sample) {
  return (
    (s.loss ?? 0) > 3 ||
    (s.rtt ?? 0) > 350 ||
    (s.jitter ?? 0) > 70 ||
    (s.reason === 'bandwidth' && s.available != null && s.video != null && s.available < s.video * 1.15)
  )
}
export class Adapt {
  factor = 1
  private good = 0
  private bad = 0
  update(s: Sample) {
    if (!s.video) return false
    const previous = this.factor
    if (congested(s)) {
      this.good = 0
      if (++this.bad >= 2) {
        this.factor = Math.max(0.06, this.factor * 0.76)
        this.bad = 0
      }
    } else {
      this.bad = 0
      if (++this.good >= 5) {
        this.factor = Math.min(1, this.factor * 1.12)
        this.good = 0
      }
    }
    return previous !== this.factor
  }
}

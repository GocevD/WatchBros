import { useState, useRef, useEffect, type ReactNode } from 'react'
import {
  X,
  Check,
  Copy,
  RefreshCw,
  Lock,
  Unlock,
  UserMinus,
  Users,
  SlidersHorizontal,
  Activity,
  ShieldCheck,
  Radio,
  MonitorUp,
  Headphones,
  Mic,
} from 'lucide-react'
import { codecs, maxSharedVolume, type Settings } from './media'
import { endpoint } from './signal'
import type { Room, Link } from './room'
import { congested } from './stats'

export function Modal({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <section>
        <div className="row">
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </dialog>
  )
}
export function Guide() {
  return (
    <div className="guide">
      <h3>
        <Users /> Create a private room
      </h3>
      <p>
        Copy the invite link and send it to up to five friends. Check each name before you approve.
        Display names are self-reported.
      </p>
      <h3>
        <MonitorUp /> Choose what to share
      </h3>
      <p>
        For a movie, choose the player window or browser tab and enable app or tab audio in the picker.
        System audio can include notifications and other apps.
      </p>
      <h3>
        <Headphones /> Watch together
      </h3>
      <p>
        Click Mic off to talk to everyone. The headphones button controls voices. Use headphones and
        share a tab to avoid echo. Press M to mute the stream, F for fullscreen, T for theater and ↑ or ↓
        for volume.
      </p>
      <h3>
        <ShieldCheck /> Keep the link private
      </h3>
      <p>
        WebRTC encrypts media. Direct connections can expose your IP address to peers, including during
        the PeerJS handshake before approval. Signaling services see connection metadata. Vesper doesn’t
        record your stream. Viewers can still capture it.
      </p>
    </div>
  )
}
export function CopyLink({ r }: { r: Room }) {
  const [copied, set] = useState(false)
  const timer = useRef<number>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <button
      className="primary"
      disabled={!r.hostId}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(r.invite)
          set(true)
          clearTimeout(timer.current)
          timer.current = window.setTimeout(() => set(false), 2000)
        } catch {
          window.prompt('Copy invitation', r.invite)
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? 'Copied' : 'Copy invite'}
    </button>
  )
}
export function People({ r }: { r: Room }) {
  return (
    <>
      <h3>
        <Users /> Viewers <span>{r.links.size} / 5</span>
      </h3>
      {[...r.pending].map(([id, p]) => (
        <div key={id} className="person">
          <bdi>{p.name}</bdi>
          <button onClick={() => void r.reject(id)}>Decline</button>
          <button className="primary" onClick={() => r.approve(id)}>
            Approve
          </button>
        </div>
      ))}
      {![...r.pending, ...r.links].length && (
        <p>
          Copy the invite link to bring friends here. You’ll approve each person before they can watch.
        </p>
      )}
      {[...r.links].map(([id, l]) => (
        <div className="person" key={id}>
          <bdi>{l.name}</bdi>
          {l.speaking && <Mic aria-label="Microphone on" />}
          <small>{l.pc.connectionState}</small>
          <button
            className="icon danger"
            title="Remove viewer and rotate link"
            aria-label={'Remove ' + l.name}
            onClick={() => r.remove(id)}
          >
            <UserMinus />
          </button>
        </div>
      ))}
      <hr />
      <div className="row">
        <h3>Invitation</h3>
        <CopyLink r={r} />
      </div>
      <input
        className="url"
        aria-label="Invite link"
        value={r.invite}
        readOnly
        onFocus={(e) => e.target.select()}
      />
      <button className="wide" onClick={() => r.lock()}>
        {r.locked ? <Unlock /> : <Lock />}
        {r.locked ? 'Unlock room' : 'Lock room'}
      </button>
      <button className="wide" onClick={() => r.rotate()}>
        <RefreshCw />
        Regenerate link
      </button>
      <p>
        Removing someone also changes the invitation. Existing viewers stay connected. Locking declines
        all pending requests.
      </p>
    </>
  )
}
export function AudioSource({ r }: { r: Room }) {
  return (
    <label className="source-choice">
      {r.live ? 'Audio on next share' : 'Audio source'}
      <select
        value={r.media.source}
        onChange={(e) => {
          r.media.source = e.target.value === 'system' ? 'system' : 'app'
          r.render()
        }}
      >
        <option value="app">App or tab</option>
        <option value="system">System audio</option>
      </select>
    </label>
  )
}
export function LevelMeter({ label, analyser }: { label: string; analyser?: AnalyserNode }) {
  const meter = useRef<HTMLMeterElement>(null)
  useEffect(() => {
    if (!analyser) return
    const data = new Float32Array(analyser.fftSize)
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(data)
      let peak = 0
      for (const sample of data) peak = Math.max(peak, Math.abs(sample))
      if (meter.current) meter.current.value = Math.sqrt(peak)
    }, 100)
    return () => clearInterval(timer)
  }, [analyser])
  return <meter ref={meter} aria-label={label} min={0} max={1} value={0} />
}
export function ViewerVolume({ r, compact = false }: { r: Room; compact?: boolean }) {
  const volume = r.s.system
  const update = (value: number) => {
    r.media.resume()
    void r.configure({ system: value })
  }
  return (
    <div className={compact ? 'viewer-volume compact' : 'viewer-volume'}>
      <div className="row">
        <span>{compact ? 'For viewers' : 'Shared audio for viewers'}</span>
        {compact && <LevelMeter label="Shared audio level" analyser={r.media.analyser} />}
        <b>{r.media.muted ? 'Muted' : volume + '%'}</b>
      </div>
      <input
        aria-label={compact ? 'Volume for viewers' : 'Shared audio for viewers'}
        aria-valuetext={volume + '%'}
        type="range"
        min="0"
        max={maxSharedVolume}
        value={volume}
        onChange={(e) => update(e.currentTarget.valueAsNumber)}
      />
      {!compact && (
        <>
          <div className="volume-presets">
            {[100, 200, 400].map((n) => (
              <button key={n} className={volume === n ? 'selected' : ''} onClick={() => update(n)}>
                {n === 100 ? 'Reset to 100%' : n + '%'}
              </button>
            ))}
          </div>
          <p>
            Lower the movie volume in your player for yourself. Raise this slider gradually for viewers.
            It leaves voice chat unchanged.
          </p>
        </>
      )}
    </div>
  )
}
function VoicePlayback({ r }: { r: Room }) {
  return (
    <>
      <div className="row">
        Incoming voices <LevelMeter label="Incoming voices" analyser={r.voice.incoming} />
      </div>
      <p>If the meter moves but you hear nothing, switch playback without interrupting the stream.</p>
      <button className="wide" onClick={() => r.voice.restore()}>
        Restore voice playback
      </button>
      {r.voice.alternateOutput && (
        <p role="status">Using alternate voice playback. Press again to switch back.</p>
      )}
    </>
  )
}
export function SettingsPanel({ r }: { r: Room }) {
  const s = r.s
  const [pass, set] = useState('')
  const [msg, status] = useState('')
  const select = (label: string, key: keyof Settings, options: (string | number)[], suffix = '') => (
    <label>
      {label}
      <select
        value={String(s[key])}
        onChange={(e) =>
          void r.configure({
            [key]: typeof s[key] === 'number' ? Number(e.target.value) : e.target.value,
          })
        }
      >
        {options.map((x) => (
          <option key={x} value={x}>
            {key === 'height' ? (x === 0 ? 'Auto' : x === 2160 ? '4K · 2160p' : x + 'p') : x + suffix}
          </option>
        ))}
      </select>
    </label>
  )
  const range = (label: string, key: keyof Settings, min: number, max: number, suffix: string) => (
    <label className="slider">
      <span>
        {label}
        <b>
          {s[key]}
          {suffix}
        </b>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        value={+s[key]}
        onChange={(e) => void r.configure({ [key]: +e.target.value })}
      />
    </label>
  )
  return (
    <div className="settings">
      <h3>
        <SlidersHorizontal /> Video
      </h3>
      {select('Resolution cap', 'height', [0, 480, 720, 1080, 1440, 2160])}
      {select('Frame rate', 'fps', [24, 30, 60], ' fps')}
      {select('Video codec', 'codec', codecs())}
      {select('Priority', 'mode', ['Balanced', 'Low latency', 'Quality'])}
      {select('Optimize for', 'hint', ['Detail', 'Motion'])}
      {range('Video per viewer', 'video', 1, 60, ' Mbps')}
      {range('Total upload budget', 'upload', 1, 300, ' Mbps')}
      <p>Targets adapt to bandwidth and browser support. Check diagnostics for actual output.</p>
      <hr />
      <h3>
        <Headphones /> Audio
      </h3>
      <AudioSource r={r} />
      {r.live && <p>Use Switch screen to apply a new audio source.</p>}
      {select('Opus bitrate', 'audio', [64, 96, 128, 160, 192, 256, 320], ' kbps')}
      <label>
        Stereo
        <input
          type="checkbox"
          checked={s.stereo}
          onChange={(e) => void r.configure({ stereo: e.target.checked })}
        />
      </label>
      <ViewerVolume r={r} />
      {range('Microphone', 'mic', 0, 100, '%')}
      <VoicePlayback r={r} />
      <hr />
      <h3>
        <Radio /> Network
      </h3>
      <p>
        {endpoint ? 'Custom signaling' : 'PeerJS Cloud'} ·{' '}
        {r.servers.some((x) => /turns?:/.test(String(x.urls))) ? 'TURN configured' : 'STUN only'}
      </p>
      {endpoint && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            status('Connecting…')
            void r
              .turn(pass)
              .then(() => {
                status('Relay fallback enabled.')
                set('')
              })
              .catch((e) => status(e.message))
          }}
        >
          <input
            aria-label="Relay passphrase"
            required
            type="password"
            placeholder="Relay host passphrase"
            value={pass}
            onChange={(e) => set(e.target.value)}
          />
          <button className="wide">Enable TURN fallback</button>
          <p>{msg}</p>
        </form>
      )}
    </div>
  )
}
export function clock(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
export function health(l: Link) {
  if (l.failedAt) return 'Connecting'
  return l.stats && congested(l.stats) ? 'Unstable' : 'Connected'
}
function Chart({ values }: { values: (number | undefined)[] }) {
  const points = values.map((x) => x ?? 0)
  const max = Math.max(0.01, ...points)
  return (
    <svg className="chart" viewBox="0 0 300 46" preserveAspectRatio="none" aria-hidden>
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        points={points
          .map((n, i) => [300 - (points.length - 1 - i) * 6.7, 44 - (n / max) * 41].join(','))
          .join(' ')}
      />
    </svg>
  )
}
export function Stats({ r }: { r: Room }) {
  const links = [...r.links.values()]
  const [id, choose] = useState('')
  const l = r.links.get(id) || links[0]
  const s = l?.stats
  const fmt = (x?: number, unit = '', d = 0) => (x == null ? '—' : x.toFixed(d) + unit)
  const total = links.some((x) => x.stats?.rate != null)
    ? links.reduce((a, x) => a + (x.stats?.rate || 0), 0)
    : undefined
  return (
    <>
      <h3>
        <Activity /> {r.host ? 'Total upload' : 'Download'} <span>{fmt(total, ' Mbps', 2)}</span>
      </h3>
      {r.host &&
        links.map((x) => (
          <button
            className={'person wide ' + (x === l ? 'selected' : '')}
            onClick={() => choose(x.id)}
            key={x.id}
          >
            <bdi>{x.name}</bdi>
            {fmt(x.stats?.rate, ' Mbps', 2)}
          </button>
        ))}
      {!l ? (
        <p>Live metrics will appear when a viewer connects.</p>
      ) : (
        <>
          <div className="metrics">
            {Object.entries({
              Health: health(l),
              Duration: r.since ? clock((Date.now() - r.since) / 1000) : '—',
              Resolution: s?.size,
              'Actual FPS': fmt(s?.fps, '', 1),
              Video: fmt(s?.video, ' Mbps', 2),
              Audio: fmt(s?.audio, ' kbps'),
              RTT: fmt(s?.rtt, ' ms'),
              'Video loss': fmt(s?.loss, '%', 1),
              Jitter: fmt(s?.jitter, ' ms'),
              Dropped: s?.dropped,
              Codec: s?.codec,
              Path: s?.route,
              ...(r.host
                ? {
                    Encoder: s?.encoder,
                    'Encode / frame': fmt(s?.encode, ' ms', 1),
                    Limitation: s?.reason,
                    'Send estimate': fmt(s?.available, ' Mbps', 1),
                  }
                : {}),
            }).map(([k, v]) => (
              <div key={k}>
                {k}
                <strong>{v ?? '—'}</strong>
              </div>
            ))}
          </div>
          <small>Throughput · Mbps</small>
          <Chart values={l.history.map((x) => x.rate)} />
          <small>Round trip · ms</small>
          <Chart values={l.history.map((x) => x.rtt)} />
          <p>
            RTT measures a network round trip. End-to-end video latency is unknown. Dashes indicate
            unavailable metrics.
          </p>
        </>
      )}
    </>
  )
}

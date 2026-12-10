import { useState, useEffect, useRef, useReducer, useCallback, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  MonitorUp,
  Link2,
  CircleHelp,
  X,
  Activity,
  Users,
  Settings2,
  LogOut,
  Mic,
  MicOff,
  Headphones,
  HeadphoneOff,
  Volume2,
  VolumeX,
  Pause,
  Play,
  Square,
  Monitor,
  Maximize,
  Minimize,
  PictureInPicture2,
  RectangleHorizontal,
  Expand,
  Lock,
  Radio,
  ScreenShare,
  RefreshCw,
  ShieldCheck,
  Signal,
  Ellipsis,
  Check,
} from 'lucide-react'
import '@fontsource-variable/inter/index.css'
import './style.css'
import { Room } from './room'
import { invitation } from './signal'
import {
  Modal,
  Guide,
  CopyLink,
  SettingsPanel,
  People,
  Stats,
  clock,
  health,
  AudioSource,
  LevelMeter,
} from './panels'

const supported = !!(window.isSecureContext && window.crypto?.subtle && window.RTCPeerConnection)
const canShare = supported && !!window.AudioContext && !!navigator.mediaDevices?.getDisplayMedia
function Brand() {
  return (
    <div className="brand">
      <img src="./vesper.svg" alt="" />
      Vesper
    </div>
  )
}
function Button({
  name,
  children,
  action,
  active = false,
  disabled = false,
}: {
  name: string
  children: ReactNode
  action: () => void
  active?: boolean
  disabled?: boolean
}) {
  return (
    <button
      className={'icon ' + (active ? 'selected' : '')}
      disabled={disabled}
      title={name}
      aria-label={name}
      onClick={action}
    >
      {children}
    </button>
  )
}
function VoiceControls({ r }: { r: Room }) {
  const voice = r.voice
  const mic = !!voice.mic
  const off = voice.blocked || voice.muted
  const label = mic ? 'Turn off microphone' : 'Turn on microphone'
  return (
    <div className="voice-controls">
      <button
        className={mic ? 'selected mic' : 'mic'}
        title={label}
        aria-label={label}
        aria-pressed={mic}
        disabled={voice.requesting || (!r.host && !r.link?.voice)}
        onClick={() => r.microphone()}
      >
        {mic ? <Mic /> : <MicOff />}
        <span>{voice.requesting ? 'Allow mic…' : mic ? 'Mic on' : 'Mic off'}</span>
      </button>
      <Button
        name={off ? 'Enable voice chat sound' : 'Mute voice chat sound'}
        active={off}
        action={() => voice.listen()}
      >
        {off ? <HeadphoneOff /> : <Headphones />}
      </Button>
    </div>
  )
}
function AudioMeter({ r }: { r: Room }) {
  if (!r.live)
    return (
      <div className="status preview">
        <Monitor />
        Host preview
      </div>
    )
  if (!r.media.audio) return <small className="preview">Video only</small>
  return (
    <div className="status preview">
      {r.media.muted || !r.s.system ? 'Sound muted' : 'Shared audio'}
      <LevelMeter label="Shared audio level" analyser={r.media.analyser} />
    </div>
  )
}
function useFullscreen(live: boolean) {
  const box = useRef<HTMLDivElement>(null)
  const [native, setNative] = useState(false)
  const [fallback, setFallback] = useState(false)
  const exit = useCallback(() => {
    setFallback(false)
    if (box.current && document.fullscreenElement === box.current) {
      void document.exitFullscreen().catch(() => setNative(document.fullscreenElement === box.current))
    }
  }, [])
  const toggle = useCallback(async () => {
    const el = box.current
    if (!el || !live) return
    if (fallback || document.fullscreenElement === el) return exit()
    if (document.fullscreenEnabled && el.requestFullscreen) {
      try {
        await el.requestFullscreen()
        return
      } catch {
        // An embedding page can deny fullscreen even when the API exists.
      }
    }
    const video = el.querySelector('video') as HTMLVideoElement & { webkitEnterFullscreen?: () => void }
    if (video?.webkitEnterFullscreen) {
      try {
        video.webkitEnterFullscreen()
        return
      } catch {
        // Some WebKit builds only support native presentation of file-backed video.
      }
    }
    setFallback(true)
  }, [live, fallback, exit])
  useEffect(() => {
    const change = () => setNative(!!box.current && document.fullscreenElement === box.current)
    const key = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]'))
        return
      if (e.key.toLowerCase() === 'f') void toggle()
      if (e.key === 'Escape' && (fallback || document.fullscreenElement === box.current)) exit()
    }
    document.addEventListener('fullscreenchange', change)
    window.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('fullscreenchange', change)
      window.removeEventListener('keydown', key)
    }
  }, [toggle, fallback, exit])
  useEffect(() => {
    if (!live) exit()
  }, [live, native, fallback, exit])
  return { box, full: native || fallback, fallback, toggle }
}
function Player({
  r,
  stats,
  display,
}: {
  r: Room
  stats: () => void
  display: ReturnType<typeof useFullscreen>
}) {
  const video = useRef<HTMLVideoElement>(null)
  const { box, full, fallback, toggle: fullscreen } = display
  const [muted, mute] = useState(false),
    [volume, vol] = useState(1),
    [hidden, hide] = useState(false),
    [fit, size] = useState(true),
    [theater, wide] = useState(false),
    [blocked, block] = useState(false),
    [more, menu] = useState(false)
  const timeout = useRef<number>(undefined)
  const stream = r.host ? r.media.screen : r.link?.stream
  const paused = r.host ? r.media.paused : r.paused
  const show = () => {
    hide(false)
    clearTimeout(timeout.current)
    timeout.current = window.setTimeout(() => {
      if (full) menu(false)
      hide(true)
    }, 3000)
  }
  useEffect(() => {
    if (full || !r.live) wide(false)
    menu(false)
    show()
    return () => clearTimeout(timeout.current)
  }, [full, r.live])
  const pip = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await video.current?.requestPictureInPicture()
    } catch (e) {
      r.error(e)
    }
  }
  const play = () => {
    const el = video.current
    if (el && el.srcObject)
      void el
        .play()
        .then(() => block(false))
        .catch((e) => {
          if (el.srcObject && e.name === 'NotAllowedError') {
            el.muted = true
            mute(true)
            block(true)
            void el.play().catch(() => {})
          }
        })
  }
  useEffect(() => {
    const el = video.current!
    el.srcObject = r.live ? (stream ?? null) : null
    if (r.live) play()
    show()
    return () => {
      clearTimeout(timeout.current)
      el.srcObject = null
    }
  }, [stream, r.live])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !r.live ||
        document.querySelector('dialog[open]') ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.target instanceof HTMLInputElement
      )
        return
      switch (e.key.toLowerCase()) {
        case 'm':
          mute((x) => !x)
          break
        case 't':
          if (!full) wide((x) => !x)
          break
        case 'escape':
          wide(false)
          break
        case 'arrowup':
        case 'arrowdown':
          vol((x) => Math.max(0, Math.min(1, x + (e.key === 'ArrowUp' ? 0.05 : -0.05))))
          mute(false)
          e.preventDefault()
          break
        default:
          return
      }
      show()
    }
    if (!r.host) window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
    }
  }, [r, full])
  useEffect(() => {
    if (video.current) video.current.volume = volume
  }, [volume])
  function enableSound() {
    const el = video.current
    if (!el) return
    el.muted = false
    mute(false)
    block(false)
    play()
  }
  const waiting = !r.host && !r.joined
  return (
    <div
      ref={box}
      className={
        'stage ' +
        (theater || fallback ? 'theater ' : '') +
        (hidden && (!r.host || full) && r.live && !more ? 'hidden' : '')
      }
      onPointerMove={show}
      onPointerDown={show}
      onFocus={show}
      onKeyDownCapture={(event) => {
        // Wake the controls before activating a focused button the user can't see.
        if (full && hidden && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
        show()
      }}
    >
      <video
        ref={video}
        muted={r.host || muted}
        autoPlay
        playsInline
        style={{ objectFit: fit ? 'contain' : 'scale-down' }}
        onDoubleClick={() => void fullscreen()}
      />
      {(!r.live || paused) && (
        <div className="empty">
          <div className="symbol">{paused ? <Pause /> : r.host ? <ScreenShare /> : <Radio />}</div>
          <h2>
            {paused
              ? 'Video paused'
              : r.host
                ? 'Ready to share?'
                : waiting
                  ? r.waiting
                    ? 'Waiting for approval'
                    : 'Connecting to room…'
                  : 'Waiting for the host'}
          </h2>
          <p>
            {paused
              ? 'Audio can continue while video is paused.'
              : r.host
                ? 'Choose a screen, window or browser tab.'
                : waiting
                  ? r.waiting
                    ? 'The host will let you in shortly.'
                    : 'Keep this page open while we find the host.'
                  : 'The stream will appear here when sharing begins.'}
          </p>
          {r.host && !r.live && (
            <>
              <AudioSource r={r} />
              <button className="primary big" onClick={() => void r.share()}>
                <MonitorUp />
                Share screen
              </button>
              <small>
                {r.media.source === 'app'
                  ? 'Pick the player window or tab and enable app or tab audio.'
                  : 'System audio may include notifications and sound from other apps.'}
              </small>
            </>
          )}
        </div>
      )}
      {!r.host && r.live && blocked && (
        <button className="primary middle" onClick={enableSound}>
          <Play />
          Tap to play with sound
        </button>
      )}
      {fallback && (
        <div className="window-mode" role="status">
          Browser fullscreen unavailable · Filling window
        </div>
      )}
      {r.host && full && (
        <div className="playback">
          <VoiceControls r={r} />
          <div className="spacer" />
          <button className="danger" onClick={r.stop} aria-label="Stop sharing">
            <Square />
            <span>Stop sharing</span>
          </button>
          <button
            onClick={() => void fullscreen()}
            aria-label="Exit fullscreen"
            title="Exit fullscreen (F)"
          >
            <Minimize />
            <span>Exit fullscreen</span>
          </button>
        </div>
      )}
      {!r.host && r.live && (
        <div className="playback" onPointerDown={show}>
          <Button
            name={muted ? 'Unmute (M)' : 'Mute (M)'}
            action={() => {
              if (muted) enableSound()
              else mute(true)
            }}
          >
            {muted || !volume ? <VolumeX /> : <Volume2 />}
          </Button>
          <input
            aria-label="Playback volume"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={muted ? 0 : volume}
            onChange={(e) => {
              vol(+e.target.value)
              mute(false)
              play()
            }}
          />
          <div className="spacer" />
          {(theater || full) && <VoiceControls r={r} />}
          {!r.audible ? <small>No audio</small> : muted && <small>Muted</small>}
          <Button name="More controls" action={() => menu(!more)}>
            <Ellipsis />
          </Button>
          {more && (
            <div className="more">
              <button onClick={() => size(!fit)}>
                <Expand />
                {fit ? 'Original size' : 'Fit to screen'}
              </button>
              {document.pictureInPictureEnabled && (
                <button onClick={() => void pip()}>
                  <PictureInPicture2 />
                  Picture in picture
                </button>
              )}
              {!full && (
                <button
                  onClick={() => {
                    wide(!theater)
                    menu(false)
                  }}
                >
                  <RectangleHorizontal />
                  Theater (T)
                </button>
              )}
              <button
                onClick={() => {
                  stats()
                  menu(false)
                }}
              >
                <Activity />
                Diagnostics
              </button>
              <button onClick={() => r.finish('You left the room.')}>
                <LogOut />
                Leave room
              </button>
            </div>
          )}
          <Button name={full ? 'Exit fullscreen' : 'Fullscreen (F)'} action={() => void fullscreen()}>
            {full ? <Minimize /> : <Maximize />}
          </Button>
        </div>
      )}
    </div>
  )
}
function Studio({ r, home }: { r: Room; home: () => void }) {
  const display = useFullscreen(r.live && !r.ended)
  const [panel, open] = useState('')
  const close = () => open('')
  const m = r.media
  const [dismissed, dismiss] = useState<MediaStream>()
  const trouble = !r.online || r.pendingConnection
  const stalled = [...r.links.values()].some((l) => l.failedAt && Date.now() - l.failedAt > 9000)
  if (r.ended)
    return (
      <main className="landing">
        <div className="hero">
          <div className="symbol">
            <Monitor />
          </div>
          <h2>{r.ended}</h2>
          <button className="primary big" onClick={home}>
            Back to home
          </button>
        </div>
      </main>
    )
  return (
    <main className="studio">
      <header className={r.host ? 'host-header' : undefined} inert={display.full}>
        <Brand />
        <span className="divider" />
        <div className="status">
          {r.live ? (
            <>
              <i />
              Live {clock((Date.now() - r.since) / 1000)}
            </>
          ) : (
            <>
              <Lock />
              Private room
            </>
          )}
        </div>
        <div className="spacer" />
        <button
          className="fullscreen-toggle"
          aria-label="Fullscreen"
          aria-keyshortcuts="F"
          disabled={!r.live}
          title={r.live ? 'Fullscreen (F)' : 'Fullscreen becomes available when sharing starts'}
          onClick={() => void display.toggle()}
        >
          <Maximize />
          <span>Fullscreen</span>
        </button>
        {r.host && (
          <>
            <CopyLink r={r} />
            <button
              className="count"
              aria-label="Viewers"
              title="Viewers"
              onClick={() => open('Viewers')}
            >
              <Users />
              {r.links.size}
              {!!r.pending.size && <em>{r.pending.size}</em>}
            </button>
          </>
        )}
        <button
          className="danger"
          aria-label={r.host ? 'End room' : 'Leave'}
          onClick={() => (r.host ? open('End room') : r.finish('You left the room.'))}
        >
          <LogOut />
          <span>{r.host ? 'End room' : 'Leave'}</span>
        </button>
      </header>
      {trouble && (
        <div role="status" className="notice">
          <RefreshCw />
          {r.ticksElapsed
            ? 'Reconnecting… Check your network and make sure the room is still open.'
            : 'Connecting to signaling…'}
        </div>
      )}
      {!trouble && stalled && (
        <div className="notice" role="status">
          <RefreshCw />
          Retrying the media connection. Try another network or enable TURN on the host.
        </div>
      )}
      {r.warning && (
        <div role="alert" className="notice">
          {r.warning}
          <Button
            name="Dismiss"
            action={() => {
              r.warning = ''
              r.render()
            }}
          >
            <X />
          </Button>
        </div>
      )}
      {r.host && !!r.pending.size && !panel && (
        <div className="notice">
          <Users />
          <bdi>{[...r.pending.values()][0].name}</bdi> wants to join
          <button onClick={() => open('Viewers')}>Review</button>
        </div>
      )}
      {r.host && r.live && m.confirmWindow && (
        <div className="notice audio-notice">
          <VolumeX />
          <span>
            Window sound is off. Did the picker offer app or window audio? If it said system audio, keep
            it off.
          </span>
          <button className="primary" onClick={() => r.confirmAudio(true)}>
            Share app audio
          </button>
          <button
            onClick={() => {
              dismiss(m.screen)
              r.confirmAudio(false)
            }}
          >
            Keep off
          </button>
        </div>
      )}
      {r.host && r.live && !m.system && dismissed !== m.screen && (
        <div className="notice audio-notice">
          <VolumeX />
          <span>
            No audio track.{' '}
            {m.source === 'app'
              ? 'Choose a window or tab and enable app or tab audio if offered.'
              : 'Choose Entire Screen and enable Share system audio. Other apps may be heard.'}
          </span>
          <button onClick={() => void r.share()}>Retry with audio</button>
          <Button name="Continue without sound" action={() => dismiss(m.screen)}>
            <X />
          </Button>
        </div>
      )}
      {r.host && m.system && m.context?.state !== 'running' && (
        <div className="notice">
          Audio processing is paused.<button onClick={() => m.resume()}>Resume audio</button>
        </div>
      )}
      {r.voice.blocked && (r.host || r.joined) && (
        <div className="notice">
          <button onClick={() => r.voice.listen()}>Enable voice chat sound</button>
        </div>
      )}
      <Player r={r} stats={() => open('Diagnostics')} display={display} />
      <footer inert={display.full}>
        {r.host ? (
          <>
            <AudioMeter r={r} />
            <div className="dock">
              <VoiceControls r={r} />
              {r.live && (
                <>
                  <Button
                    name={
                      m.confirmWindow
                        ? 'Confirm app audio above'
                        : !m.system
                          ? 'Retry with audio'
                          : m.muted
                            ? 'Unmute shared audio'
                            : 'Mute shared audio'
                    }
                    disabled={m.confirmWindow}
                    action={() => {
                      if (!m.system) {
                        void r.share()
                        return
                      }
                      m.muted = !m.muted
                      m.levels(r.s)
                      r.publish()
                    }}
                  >
                    {m.system && !m.muted ? <Volume2 /> : <VolumeX />}
                  </Button>
                  <Button
                    name={m.paused ? 'Resume video' : 'Pause video'}
                    action={() => {
                      m.paused = !m.paused
                      m.video!.enabled = !m.paused
                      r.publish()
                    }}
                  >
                    {m.paused ? <Play /> : <Pause />}
                  </Button>
                  <Button name="Switch screen" action={() => void r.share()}>
                    <MonitorUp />
                  </Button>
                  <button className="danger" aria-label="Stop sharing" onClick={r.stop}>
                    <Square />
                    <span>Stop sharing</span>
                  </button>
                </>
              )}
              <button
                title="Stream settings"
                aria-label="Stream settings"
                onClick={() => open('Stream settings')}
              >
                <Settings2 />
                <span>{r.live ? 'Settings' : 'Stream settings'}</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="status">
              <Signal />
              {r.link ? health(r.link) : 'Waiting'}
            </div>
            {r.joined && <VoiceControls r={r} />}
          </>
        )}
        <button
          className="diag"
          aria-label="Diagnostics"
          title="Diagnostics"
          onClick={() => open('Diagnostics')}
        >
          <Activity />
          <span>Diagnostics</span>
        </button>
      </footer>
      {panel && (
        <Modal title={panel} close={close}>
          {panel === 'Viewers' ? (
            <People r={r} />
          ) : panel === 'Diagnostics' ? (
            <Stats r={r} />
          ) : panel === 'Stream settings' ? (
            <SettingsPanel r={r} />
          ) : (
            <>
              <p>Sharing will stop and everyone will be disconnected.</p>
              <div className="actions">
                <button onClick={close}>Cancel</button>
                <button className="danger" onClick={() => r.finish()}>
                  End for everyone
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </main>
  )
}
function App() {
  const [, refresh] = useReducer((x) => x + 1, 0)
  const [room, setRoom] = useState<Room>()
  const [panel, open] = useState(location.hash ? 'Join room' : '')
  const [url, set] = useState(location.hash ? location.href : '')
  const [name, rename] = useState('')
  const [err, error] = useState('')
  const close = () => {
    open('')
    error('')
  }
  const home = () => {
    history.replaceState(null, '', location.pathname)
    setRoom(undefined)
    set('')
    close()
  }
  function start(host: boolean) {
    const data = host ? undefined : invitation(url)
    if (!host && !data) {
      error('Paste the complete invite link from this site.')
      return
    }
    if (!host && !name.trim()) {
      error('Enter a display name.')
      return
    }
    if (!supported || (host && !canShare)) {
      open('Browser unsupported')
      return
    }
    const r = new Room(refresh, data, host ? 'Host' : name.trim())
    setRoom(r)
    close()
    void r.start().catch(r.error)
  }
  useEffect(() => {
    if (!room) return
    const exit = () => room.finish('Room closed.')
    window.addEventListener('pagehide', exit)
    return () => window.removeEventListener('pagehide', exit)
  }, [room])
  if (room) return <Studio r={room} home={home} />
  return (
    <main className="landing">
      <header>
        <Brand />
        <button className="help" onClick={() => open('How it works')}>
          <CircleHelp />
          How it works
        </button>
      </header>
      <div className="hero">
        <h1>
          Watch together<span>.</span>
        </h1>
        <p>
          Share your screen and audio with friends in a private room.
          <br />
          No accounts or downloads needed.
        </p>
        <div className="actions">
          <button className="big primary" onClick={() => start(true)}>
            <MonitorUp />
            Create room
          </button>
          <button className="big secondary" onClick={() => open('Join room')}>
            <Link2 />
            Join room
          </button>
        </div>
      </div>
      <div className="privacy">
        <ShieldCheck />
        Encrypted peer-to-peer streaming
      </div>
      {panel && (
        <Modal title={panel} close={close}>
          {panel === 'How it works' ? (
            <Guide />
          ) : panel === 'Join room' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                start(false)
              }}
            >
              {invitation(location.href) && url === location.href ? (
                <p className="status">
                  <Check />
                  Private invitation
                </p>
              ) : (
                <label>
                  Invite link
                  <input
                    autoFocus
                    type="text"
                    value={url}
                    onChange={(e) => set(e.target.value)}
                    placeholder="Paste your invite link"
                    required
                  />
                </label>
              )}
              <label>
                Display name
                <input
                  autoFocus={!!invitation(location.href)}
                  value={name}
                  maxLength={32}
                  placeholder="How friends will see you"
                  onChange={(e) => rename(e.target.value)}
                  required
                />
              </label>
              <p>
                Your mic starts off. If you turn it on, everyone in the room can hear you. Peers may see
                your IP address.
              </p>
              {err && <p role="alert">{err}</p>}
              <button className="primary wide big">
                <Link2 />
                Request to join
              </button>
            </form>
          ) : (
            <p>
              {supported
                ? 'Screen sharing needs a desktop browser with display capture. Try Chrome or Edge. You can still join as a viewer.'
                : 'Open this page over HTTPS or localhost in a browser with WebRTC and Web Crypto.'}
            </p>
          )}
        </Modal>
      )}
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)

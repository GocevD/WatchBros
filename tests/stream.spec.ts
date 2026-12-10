import { test, expect, type Page, type Browser } from '@playwright/test'
import puppeteer from 'puppeteer-core'
import { existsSync } from 'node:fs'
import { Adapt, type Sample } from '../src/stats'
import { limit, defaults } from '../src/media'

declare global {
  interface Window {
    pcs: RTCPeerConnection[]
    captured: MediaStreamTrack[]
    sockets: WebSocket[]
    activeIntervals: Set<number>
    fail: boolean
    surface?: string
    picker?: DisplayMediaStreamOptions
  }
}
const errors: string[] = []
async function observe(p: Page) {
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await p.addInitScript(() => {
    window.pcs = []
    window.captured = []
    window.sockets = []
    window.activeIntervals = new Set()
    window.setInterval = new Proxy(window.setInterval, {
      apply(target, self, args) {
        const id = Reflect.apply(target, self, args)
        window.activeIntervals.add(id)
        return id
      },
    })
    window.clearInterval = new Proxy(window.clearInterval, {
      apply(target, self, args) {
        window.activeIntervals.delete(args[0])
        return Reflect.apply(target, self, args)
      },
    })
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints)
      window.captured.push(...stream.getTracks())
      return stream
    }
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config?: RTCConfiguration) {
        super(config)
        window.pcs.push(this)
      }
    }
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocol?: string | string[]) {
        super(url, protocol)
        window.sockets.push(this)
      }
    }
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      window.picker = options
      if (window.fail) throw new DOMException('denied', 'NotAllowedError')
      const canvas = document.createElement('canvas')
      canvas.width = 1280
      canvas.height = 720
      const ctx = canvas.getContext('2d')!
      let n = 0
      function draw() {
        ctx.fillStyle = 'hsl(' + (n % 360) + ' 55% 35%)'
        ctx.fillRect(0, 0, 1280, 720)
        ctx.fillStyle = 'white'
        ctx.font = '70px sans-serif'
        ctx.fillText('Vesper ' + n++, 150, 300)
      }
      draw()
      const stream = canvas.captureStream(30)
      const video = stream.getVideoTracks()[0]
      const settings = video.getSettings.bind(video)
      const displaySurface = window.surface ?? 'browser'
      video.getSettings = () => ({ ...settings(), displaySurface })
      const sound = new AudioContext()
      const tone = sound.createOscillator(),
        out = sound.createMediaStreamDestination()
      tone.connect(out)
      tone.start()
      stream.addTrack(out.stream.getAudioTracks()[0])
      window.captured.push(...stream.getTracks())
      const timer = setInterval(() => {
        if (!stream.active) {
          clearInterval(timer)
          void sound.close()
        } else draw()
      }, 33)
      return stream
    }
  })
}
const click = (p: Page, name: string) =>
  p.getByRole('button', { name, exact: true }).click({ timeout: 16000 })
async function join(b: Browser, url: string, name: string) {
  const v = await b.newPage({ viewport: { width: 900, height: 600 } })
  await observe(v)
  await v.goto(url)
  await v.getByLabel('Display name').fill(name)
  await click(v, 'Request to join')
  return v
}
async function approve(p: Page) {
  await click(p, 'Review')
  await click(p, 'Approve')
  await click(p, 'Close')
}
async function media(v: Page) {
  return v.evaluate(async () => {
    const pc = window.pcs.at(-1)
    if (!pc) return false
    const rows = Array.from((await pc.getStats()).values()).filter((x) => x.type === 'inbound-rtp')
    const video = rows.find((x) => x.kind === 'video'),
      audio = rows.find((x) => x.kind === 'audio' && x.mid === '1')
    return !!(
      video?.framesDecoded > 4 &&
      audio?.bytesReceived > 0 &&
      (audio.totalAudioEnergy > 0 || audio.audioLevel > 0) &&
      document.querySelector('video')!.videoWidth > 0
    )
  })
}
async function invite(p: Page) {
  await click(p, 'Viewers')
  const link = await p.getByLabel('Invite link').inputValue()
  await click(p, 'Close')
  expect(link).toContain('/WatchBros/#')
  return link
}
test('fullscreen for both peers, keyboard controls and window fallback', async ({
  page: p,
  browser,
}) => {
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  const button = (page: Page) => page.getByRole('button', { name: 'Fullscreen', exact: true })
  const native = (page: Page) =>
    page.evaluate(() => !!document.fullscreenElement?.classList.contains('stage'))
  await expect(button(p)).toBeDisabled()
  const v = await join(browser, await invite(p), 'Ada')
  await approve(p)
  await click(p, 'Share screen')
  await expect.poll(() => media(v)).toBe(true)
  await expect(v.locator('.stage')).toHaveClass(/hidden/)
  for (const peer of [p, v]) {
    const role = peer === p ? 'host' : 'viewer'
    await peer.screenshot({ path: 'test-results/' + role + '-header.png' })
    await button(peer).click()
    await expect.poll(() => native(peer)).toBe(true)
    await expect(
      peer.locator('.stage').getByRole('button', { name: 'Turn on microphone' }),
    ).toBeVisible()
    await peer.screenshot({ path: 'test-results/' + role + '-fullscreen.png' })
    await click(peer, 'Exit fullscreen')
    await expect.poll(() => native(peer)).toBe(false)
    await peer.keyboard.press('f')
    await expect.poll(() => native(peer)).toBe(true)
    if (peer === v) await click(peer, 'More controls')
    await peer.keyboard.press('Tab')
    const controls = peer.locator('.stage .playback')
    await expect(controls).toHaveCSS('opacity', '0', { timeout: 6000 })
    await expect(controls).toHaveCSS('pointer-events', 'none')
    await expect(peer.locator('video')).toHaveCSS('cursor', 'none')
    await expect(peer.locator('.more')).toHaveCount(0)
    await peer.screenshot({ path: 'test-results/' + role + '-idle.png' })
    await peer.mouse.move(150, 150)
    await expect(controls).toHaveCSS('opacity', '1')
    await peer.keyboard.press('Escape')
    await expect.poll(() => native(peer)).toBe(false)
    for (const width of [390, 320]) {
      await peer.setViewportSize({ width, height: 844 })
      await peer.screenshot({ path: 'test-results/' + role + '-' + width + '.png' })
      expect(await peer.locator('header').evaluate((h) => h.clientHeight)).toBeLessThan(90)
    }
  }
  await v.evaluate(() => {
    Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true })
  })
  await button(v).click()
  await expect(v.locator('.stage.theater')).toBeVisible()
  await v.screenshot({ path: 'test-results/window-mode.png' })
  await click(v, 'Exit fullscreen')
  await expect(v.locator('.stage.theater')).toHaveCount(0)
  await v.locator('video').dblclick()
  await expect(v.locator('.stage.theater')).toBeVisible()
  await button(p).click()
  await expect.poll(() => native(p)).toBe(true)
  await p.locator('.stage').getByRole('button', { name: 'Stop sharing' }).click()
  await expect.poll(() => native(p)).toBe(false)
  await expect(v.locator('.stage.theater')).toHaveCount(0)
  await expect(button(v)).toBeDisabled()
  await v.close()
  expect(errors).toEqual([])
})
test('production subpath, admission, real media, controls, recovery and cleanup', async ({
  page: p,
  browser,
}) => {
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  await expect(p.locator('.notice')).toHaveCount(0)
  const link = await invite(p)
  const v = await join(browser, link, 'Ada')
  await expect(v.getByText('Waiting for approval')).toBeVisible()
  expect(await v.evaluate(() => window.pcs.length)).toBe(0)
  await approve(p)
  await expect(v.getByText('Waiting for the host')).toBeVisible()
  await p.evaluate(() => (window.fail = true))
  await click(p, 'Share screen')
  await expect(p.getByRole('alert')).toContainText('permission denied')
  await click(p, 'Dismiss')
  await p.evaluate(() => (window.fail = false))
  await click(p, 'Share screen')
  await expect(v.locator('video')).toHaveJSProperty('muted', false)
  await expect.poll(() => media(v)).toBe(true)
  await v.screenshot({ animations: 'disabled', path: 'test-results/player.png' })
  await v.keyboard.press('t')
  await expect(v.locator('.theater')).toBeVisible()
  await v.keyboard.press('Escape')
  await v.keyboard.press('m')
  await expect(v.locator('video')).toHaveJSProperty('muted', true)
  await v.keyboard.press('m')
  await click(v, 'More controls')
  await click(v, 'Original size')
  await expect(v.locator('video')).toHaveCSS('object-fit', 'scale-down')
  await click(v, 'More controls')
  await click(p, 'Stream settings')
  await p.getByLabel('Frame rate').selectOption('24')
  await p.getByLabel('Resolution cap').selectOption('480')
  await p.getByLabel('Opus bitrate').selectOption('96')
  await p.getByLabel('Video codec').selectOption('VP8')
  await p.getByLabel('Video per viewer').press('Home')
  await click(p, 'Close')
  await expect
    .poll(() =>
      p.evaluate(() =>
        window.pcs[0]
          .getSenders()
          .filter((_, i) => i < 2)
          .map((x) => x.getParameters().encodings[0].maxBitrate)
          .sort(),
      ),
    )
    .toEqual([1000000, 96000])
  await expect
    .poll(() =>
      p.evaluate(() => window.pcs[0].getSenders()[0].getParameters().encodings[0].maxFramerate),
    )
    .toBe(24)
  await expect
    .poll(() => v.locator('video').evaluate((el) => (el as HTMLVideoElement).videoHeight))
    .toBe(480)
  await expect
    .poll(() =>
      v.evaluate(async () => {
        const report = await window.pcs[0].getStats()
        const row = Array.from(report.values()).find(
          (x) => x.type === 'inbound-rtp' && x.kind === 'video',
        )
        return report.get(row?.codecId)?.mimeType
      }),
    )
    .toBe('video/VP8')
  await expect.poll(() => p.evaluate(() => window.pcs[0].remoteDescription?.sdp)).toContain('stereo=1')
  await click(p, 'Pause video')
  await expect(v.getByText('Video paused')).toBeVisible()
  await click(p, 'Resume video')
  await click(p, 'Mute shared audio')
  const audioLevel = () =>
    v.evaluate(async () => {
      const rows = Array.from((await window.pcs[0].getStats()).values())
      return rows.find((x) => x.type === 'inbound-rtp' && x.kind === 'audio' && x.mid === '1')
        ?.audioLevel
    })
  await expect.poll(audioLevel).toBeLessThan(0.01)
  await click(p, 'Unmute shared audio')
  await expect.poll(audioLevel).toBeGreaterThan(0.1)
  await click(p, 'Turn on microphone')
  await click(p, 'Turn off microphone')
  await click(p, 'Switch screen')
  await expect
    .poll(() => p.evaluate(() => window.captured.slice(0, 2).every((t) => t.readyState === 'ended')))
    .toBe(true)
  const v2 = await join(browser, link, 'Sam')
  await approve(p)
  await expect(v2.locator('video')).toHaveJSProperty('muted', false)
  await expect.poll(() => media(v2)).toBe(true)
  await click(p, 'Diagnostics')
  await expect(p.getByText('Direct', { exact: true })).toBeVisible()
  await p.screenshot({ animations: 'disabled', path: 'test-results/diagnostics.png' })
  await click(p, 'Close')
  // Simulate an ICE failure notification. Verify new ICE credentials and fresh frames.
  const original = await p.evaluate(() => {
    const pc = window.pcs[0]
    const original = pc.localDescription!.sdp.match(/a=ice-ufrag:(.+)/)![1]
    Object.defineProperty(pc, 'iceConnectionState', { configurable: true, value: 'failed' })
    pc.dispatchEvent(new Event('iceconnectionstatechange'))
    Reflect.deleteProperty(pc, 'iceConnectionState')
    return original
  })
  await expect
    .poll(() =>
      p.evaluate(() => window.pcs[0].currentLocalDescription?.sdp.match(/a=ice-ufrag:(.+)/)?.[1]),
    )
    .not.toBe(original)
  await expect.poll(() => p.evaluate(() => window.pcs[0].connectionState)).toBe('connected')
  const before = await v
    .locator('video')
    .evaluate((e) => (e as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames)
  await expect
    .poll(() =>
      v
        .locator('video')
        .evaluate((e) => (e as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames),
    )
    .toBeGreaterThan(before)
  await v.context().setOffline(true)
  await v.evaluate(() => window.sockets.at(-1)?.close())
  await expect(v.getByRole('status')).toBeVisible()
  await v.context().setOffline(false)
  await expect(v.getByRole('status')).toHaveCount(0)
  await expect.poll(() => media(v)).toBe(true)
  await click(p, 'Viewers')
  await click(p, 'Remove Sam')
  await click(p, 'Close')
  await expect(v2.getByText('The host removed you from the room.')).toBeVisible()
  const old = await join(browser, link, 'Sam')
  await expect(old.getByText(/invitation has expired/)).toBeVisible()
  await old.close()
  await v2.close()
  await click(p, 'Stop sharing')
  await expect(v.getByText('Waiting for the host')).toBeVisible()
  expect(await p.evaluate(() => window.captured.every((t) => t.readyState === 'ended'))).toBe(true)
  await click(p, 'Share screen')
  await expect.poll(() => media(v)).toBe(true)
  await click(v, 'Leave')
  await click(p, 'Viewers')
  await expect(p.getByText('0 / 5')).toBeVisible()
  await click(p, 'Close')
  const last = await join(browser, await invite(p), 'Lee')
  await approve(p)
  await expect(last.locator('video')).toHaveJSProperty('muted', false)
  await expect.poll(() => media(last)).toBe(true)
  await click(p, 'End room')
  await click(p, 'End for everyone')
  await expect(last.getByText('The host ended the room.')).toBeVisible()
  for (const page of [p, last, v]) {
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.pcs.every((pc) => pc.connectionState === 'closed') &&
            window.activeIntervals.size === 0 &&
            window.sockets.every((s) => s.readyState === 3) &&
            window.captured.every((t) => t.readyState === 'ended'),
        ),
      )
      .toBe(true)
  }
  await last.close()
  await v.close()
  expect(errors).toEqual([])
})
test('room lock and rejection', async ({ page: p, browser }) => {
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  const b = browser
  const link = await invite(p)
  await click(p, 'Viewers')
  await click(p, 'Lock room')
  const denied = await join(b, link, 'No')
  await expect(denied.getByText('The room is locked.')).toBeVisible()
  await click(p, 'Unlock room')
  await click(p, 'Close')
  const rejected = await join(b, link, 'Other')
  await click(p, 'Review')
  await click(p, 'Decline')
  await click(p, 'Close')
  await expect(rejected.getByText(/declined/)).toBeVisible()

  await denied.close()
  await rejected.close()
  await click(p, 'End room')
  await click(p, 'End for everyone')
  expect(errors).toEqual([])
})
test('Firefox receives Chromium video and audio', async ({ page: p }) => {
  const executablePath = process.env.FIREFOX_PATH || 'C:/Program Files/Mozilla Firefox/firefox.exe'
  test.skip(!existsSync(executablePath), 'Set FIREFOX_PATH to run the native Firefox test')
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  const b = await puppeteer.launch({ browser: 'firefox', executablePath, headless: true })
  try {
    const link = await invite(p)
    await click(p, 'Share screen')
    const v = await b.newPage()
    v.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    v.on('pageerror', (e) => errors.push(String(e)))
    await v.goto(link)
    // Probe a standalone peer before attributing a machine-wide ICE failure to Vesper.
    const gathers = await v.evaluate(async () => {
      const pc = new RTCPeerConnection()
      try {
        pc.createDataChannel('probe')
        const found = new Promise<boolean>((resolve) => {
          pc.onicecandidate = (e) => {
            if (e.candidate?.candidate) resolve(true)
            else if (!e.candidate) resolve(false)
          }
          setTimeout(() => resolve(false), 6000)
        })
        await pc.setLocalDescription(await pc.createOffer())
        return await found
      } finally {
        pc.close()
      }
    })
    test.skip(!gathers, 'Standalone Firefox cannot gather any local ICE candidates on this host.')
    await v.waitForSelector('dialog input')
    await v.type('dialog input', 'Firefox')
    await v.click('dialog button.primary')
    await approve(p)
    await v.waitForFunction(() => !!document.querySelector('video')?.videoWidth, { timeout: 18000 })
    await v.click('button.diag')
    await v.waitForFunction(
      () => document.querySelector('dialog')?.innerText.match(/[1-9][0-9]* kbps/),
      { timeout: 15000 },
    )
    await click(p, 'End room')
    await click(p, 'End for everyone')
    expect(errors).toEqual([])
  } finally {
    await b.close()
  }
})
test('congestion hysteresis, independent senders and upload sharing', () => {
  const a = new Adapt(),
    b = new Adapt()
  const bad = { video: 1, loss: 7 } as Sample
  a.update(bad)
  expect(a.factor).toBe(1)
  a.update(bad)
  expect(a.factor).toBeLessThan(1)
  const low = a.factor
  for (let i = 0; i < 5; i++) a.update({ ...bad, loss: 0 })
  expect(a.factor).toBeGreaterThan(low)
  expect(a.factor).toBeLessThan(1)
  expect(b.factor).toBe(1)
  expect(limit(defaults, 5) * 5).toBeLessThan(defaults.upload)
})

test('five simultaneous peers, capacity limit and host shutdown', async ({ page: p, browser }) => {
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  const url = await invite(p)
  await click(p, 'Share screen')
  const viewers: Page[] = []
  try {
    for (let i = 0; i < 5; i++) {
      const v = await join(browser, url, 'Friend ' + i)
      viewers.push(v)
      await approve(p)
      await expect(v.locator('video')).toHaveJSProperty('muted', false)
    }
    await expect
      .poll(async () => Promise.all(viewers.map(media)), { timeout: 30000 })
      .toEqual([true, true, true, true, true])
    const sixth = await join(browser, url, 'Sixth')
    await expect(sixth.getByText('The room is full.')).toBeVisible()
    await sixth.close()
    await click(p, 'End room')
    await click(p, 'End for everyone')
    for (const v of viewers) await expect(v.getByText('The host ended the room.')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await Promise.all(viewers.map((v) => v.close()))
  }
})
if (process.env.TURN_TEST_URL)
  test('relay-only with operator-provided test TURN', async ({ page: p, browser }) => {
    errors.length = 0
    await observe(p)
    const relay = () => {
      const Base = window.RTCPeerConnection
      window.RTCPeerConnection = class extends Base {
        constructor(c?: RTCConfiguration) {
          super({ ...c, iceTransportPolicy: 'relay' })
        }
      }
    }
    await p.addInitScript(relay)
    const iceServers = [
      {
        urls: process.env.TURN_TEST_URL,
        username: process.env.TURN_TEST_USERNAME,
        credential: process.env.TURN_TEST_PASSWORD,
      },
    ]
    await p.route('**/turn', (route) =>
      route.fulfill({
        json: { iceServers },
        headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization' },
      }),
    )
    await p.goto('./')
    await click(p, 'Create room')
    await click(p, 'Stream settings')
    await p.getByLabel('Relay passphrase').fill('local-test')
    await click(p, 'Enable TURN fallback')
    await expect(p.getByText('Relay fallback enabled.')).toBeVisible()
    await click(p, 'Close')
    const link = await invite(p)
    await click(p, 'Share screen')
    const v = await browser.newPage()
    await observe(v)
    await v.addInitScript(relay)
    await v.goto(link)
    await v.getByLabel('Display name').fill('Relay test')
    await click(v, 'Request to join')
    await approve(p)
    await expect(v.locator('video')).toHaveJSProperty('muted', false)
    await expect.poll(() => media(v)).toBe(true)
    await click(p, 'Diagnostics')
    await expect(p.getByText('Relayed', { exact: true })).toBeVisible()
    await click(p, 'Close')
    await click(p, 'End room')
    await click(p, 'End for everyone')
    await v.close()
    expect(errors).toEqual([])
  })

test('room voice works both ways without self-monitoring and is independent of shared sound', async ({
  page: p,
  browser,
}) => {
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  const url = await invite(p)
  const first = await join(browser, url, 'Jane')
  await expect(first.getByLabel('Turn on microphone')).toHaveCount(0)
  await approve(p)
  const second = await join(browser, url, 'Alex')
  await approve(p)
  const tone = async (page: Page, hz: number) =>
    page.evaluate((hz) => {
      navigator.mediaDevices.getUserMedia = async () => {
        if (!hz) throw new DOMException('No mic', 'NotAllowedError')
        const sound = new AudioContext()
        const oscillator = sound.createOscillator(),
          output = sound.createMediaStreamDestination()
        oscillator.frequency.value = hz
        oscillator.connect(output)
        oscillator.start()
        window.captured.push(...output.stream.getTracks())
        return output.stream
      }
    }, hz)
  const level = async (page: Page, mid = '2', index = 0) =>
    page.evaluate(
      async ({ mid, index }) => {
        const report = await window.pcs[index].getStats()
        return (
          Array.from(report.values()).find((x) => x.type === 'inbound-rtp' && x.mid === mid)
            ?.audioLevel ?? 0
        )
      },
      { mid, index },
    )
  try {
    await expect(first.getByLabel('Turn on microphone')).toBeEnabled()
    expect(await first.evaluate(() => window.captured.length)).toBe(0)
    await tone(first, 0)
    await click(first, 'Turn on microphone')
    await expect(first.getByRole('alert')).toContainText('Microphone access denied')
    await tone(first, 520)
    await click(first, 'Turn on microphone')
    await expect.poll(() => level(p)).toBeGreaterThan(0.1)
    await expect.poll(() => level(second)).toBeGreaterThan(0.1)
    expect(await level(first)).toBeLessThan(0.01)
    await click(p, 'Mute voice chat sound')
    await click(p, 'Share screen')
    await expect.poll(() => media(second)).toBe(true)
    await expect.poll(() => level(first, '1')).toBeGreaterThan(0.1)
    await expect
      .poll(() => p.locator('meter').evaluate((m) => (m as HTMLMeterElement).value))
      .toBeGreaterThan(0.1)
    await click(p, 'Mute shared audio')
    await expect.poll(() => level(first, '1')).toBeLessThan(0.01)
    expect(await level(second)).toBeGreaterThan(0.1)
    await click(p, 'Enable voice chat sound')
    await click(p, 'Unmute shared audio')
    await expect.poll(() => level(first, '1')).toBeGreaterThan(0.1)
    await click(first, 'Turn off microphone')
    await expect.poll(() => level(second)).toBeLessThan(0.01)
    expect(await first.evaluate(() => window.captured.every((t) => t.readyState === 'ended'))).toBe(true)
    await tone(p, 680)
    await click(p, 'Turn on microphone')
    await expect.poll(() => level(first)).toBeGreaterThan(0.1)
    await expect.poll(() => level(second)).toBeGreaterThan(0.1)
    await click(p, 'Turn off microphone')
    await tone(second, 780)
    await click(second, 'Turn on microphone')
    await expect.poll(() => level(p, '2', 1)).toBeGreaterThan(0.1)
    await expect.poll(() => level(first)).toBeGreaterThan(0.1)
    await expect.poll(() => level(second)).toBeLessThan(0.01)
    await second.setViewportSize({ width: 390, height: 844 })
    await second.screenshot({ path: 'screenshots/voice-mobile.png', animations: 'disabled' })
    await p.screenshot({ path: 'screenshots/voice-host.png', animations: 'disabled' })
    await click(p, 'Viewers')
    await click(p, 'Remove Alex')
    await click(p, 'Close')
    await expect
      .poll(() => second.evaluate(() => window.captured.every((t) => t.readyState === 'ended')))
      .toBe(true)
    await expect.poll(() => level(first)).toBeLessThan(0.01)
    await click(p, 'End room')
    await click(p, 'End for everyone')
    expect(errors).toEqual([])
  } finally {
    await first.close()
    await second.close()
  }
})
test('window capture isolates audio, retries stay scoped and desktop sound requires opt-in', async ({
  page: p,
  browser,
}) => {
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  await expect(p.getByLabel('Audio source')).toHaveValue('app')
  await p.screenshot({ path: 'test-results/app-share.png' })
  const v = await join(browser, await invite(p), 'Jo')
  await approve(p)
  await p.evaluate(() => {
    window.surface = 'monitor'
  })
  await click(p, 'Share screen')
  await expect(p.getByText(/No audio track/)).toBeVisible()
  expect(await p.evaluate(() => window.captured.find((t) => t.kind === 'audio')?.readyState)).toBe(
    'ended',
  )
  await p.evaluate(() => {
    window.surface = 'window'
  })
  await p.locator('.audio-notice button').first().click()
  await expect(p.getByText('Share app audio')).toBeVisible()
  expect(await p.evaluate(() => window.picker)).toMatchObject({
    systemAudio: 'exclude',
    windowAudio: 'window',
    audio: { restrictOwnAudio: true, suppressLocalAudioPlayback: false },
  })
  expect(await p.evaluate(() => window.pcs[0].getTransceivers()[1].sender.track)).toBeNull()
  await p.screenshot({ path: 'test-results/app-confirm.png' })
  await click(p, 'Share app audio')
  await expect.poll(() => media(v)).toBe(true)
  await click(p, 'Stream settings')
  await p.getByLabel('Audio on next share').selectOption('system')
  await click(p, 'Close')
  await p.evaluate(() => {
    window.surface = 'monitor'
  })
  await click(p, 'Switch screen')
  await expect
    .poll(() => p.evaluate(() => window.picker))
    .toMatchObject({ systemAudio: 'include', windowAudio: 'system' })
  await expect.poll(() => media(v)).toBe(true)
  await click(p, 'End room')
  await click(p, 'End for everyone')
  await v.close()
  expect(errors).toEqual([])
})
test('volume for viewers boosts only the outgoing track and resets on source changes', async ({
  page: p,
  browser,
}) => {
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  const v = await join(browser, await invite(p), 'Jo')
  await approve(p)
  await click(p, 'Share screen')
  await expect.poll(() => media(v)).toBe(true)
  const slider = p.getByRole('slider', { name: 'Volume for viewers', exact: true })
  const direct = () =>
    p.evaluate(
      () =>
        window.pcs[0].getTransceivers()[1].sender.track ===
        (document.querySelector('video')?.srcObject as MediaStream)?.getAudioTracks()[0],
    )
  await expect(slider).toHaveValue('100')
  await slider.press('End')
  await expect(slider).toHaveValue('800')
  await expect.poll(direct).toBe(false)
  await expect(p.locator('video')).toHaveJSProperty('muted', true)
  expect(await p.evaluate(() => JSON.parse(localStorage.getItem('vesper-settings')!).system)).toBe(100)
  await p.screenshot({ path: 'test-results/volume.png' })
  await click(p, 'Stream settings')
  await click(p, 'Reset to 100%')
  await expect.poll(direct).toBe(true)
  await click(p, '200%')
  await p.screenshot({ path: 'test-results/volume-settings.png' })
  await click(p, 'Close')
  await expect(slider).toHaveValue('200')
  await click(p, 'Switch screen')
  await expect(slider).toHaveValue('100')
  await expect.poll(() => media(v)).toBe(true)
  await click(p, 'End room')
  await click(p, 'End for everyone')
  await v.close()
  expect(errors).toEqual([])
})
test('missing audio offers a new picker, keeps the viewer and recovers sound', async ({
  page: p,
  browser,
}) => {
  errors.length = 0
  await observe(p)
  await p.goto('./')
  await click(p, 'Create room')
  await p.evaluate(() => {
    const pick = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getDisplayMedia = async (opts) => {
      navigator.mediaDevices.getDisplayMedia = pick
      const stream = await pick(opts)
      for (const t of stream.getAudioTracks()) {
        stream.removeTrack(t)
        t.stop()
      }
      return stream
    }
  })
  await click(p, 'Share screen')
  await expect(p.getByText(/No audio track/)).toBeVisible()
  const v = await join(browser, await invite(p), 'Jo')
  try {
    await approve(p)
    await expect(v.getByText('No audio')).toBeVisible()
    await p.locator('.audio-notice button').first().click()
    await expect.poll(() => media(v)).toBe(true)
    await expect(p.getByText(/No audio track/)).toHaveCount(0)
    await expect(v.locator('video')).toHaveJSProperty('muted', false)
    await click(p, 'Stream settings')
    await p
      .getByLabel('Shared audio', { exact: false })
      .filter({ visible: true })
      .last()
      .press('ArrowLeft')
    await click(p, 'Close')
    await expect
      .poll(() =>
        v.evaluate(
          async () =>
            Array.from((await window.pcs[0].getStats()).values()).find(
              (x) => x.type === 'inbound-rtp' && x.mid === '1',
            )?.audioLevel,
        ),
      )
      .toBeGreaterThan(0.1)
    expect(await v.evaluate(() => window.pcs.length)).toBe(1)
    await click(p, 'End room')
    await click(p, 'End for everyone')
    expect(errors).toEqual([])
  } finally {
    await v.close()
  }
})

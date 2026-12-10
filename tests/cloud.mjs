import { chromium, expect } from '@playwright/test'
import process from 'node:process'
// Opt-in Internet smoke test. Both peers are local. No real screen or mic.
const b = await chromium.launch()
const errors = []
try {
  async function page() {
    const p = await b.newPage()
    await p.addInitScript(() => {
      window.voicePlayers = []
      window.Audio = class extends window.Audio {
        constructor() {
          super()
          window.voicePlayers.push(this)
        }
      }
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext()
        const osc = ctx.createOscillator()
        const out = ctx.createMediaStreamDestination()
        osc.connect(out)
        osc.start()
        return out.stream
      }
    })
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().split('://')[0])
    })
    return p
  }
  const p = await page()
  await p.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const el = document.createElement('canvas')
      el.width = 640
      el.height = 360
      const ctx = el.getContext('2d')
      const stream = el.captureStream(24)
      const clock = setInterval(() => {
        if (!stream.active) clearInterval(clock)
        ctx.fillStyle = 'hsl(' + (Date.now() % 360) + ' 50% 30%)'
        ctx.fillRect(0, 0, 640, 360)
      }, 42)
      return stream
    }
  })
  await p.goto(process.env.VESPER_TEST_SITE || 'http://localhost:5173/')
  await p.getByText('Create room').click()
  await p.getByLabel('Viewers', { exact: true }).click()
  const link = await p.getByLabel('Invite link').inputValue()
  await p.locator('.notice').waitFor({ state: 'hidden', timeout: 20000 })
  const v = await page()
  await v.goto(link)
  await v.getByLabel('Display name').fill('Local test')
  await v.getByText('Request to join').click()
  await p.getByText('Approve', { exact: true }).click({ timeout: 25000 })
  await v.getByText('Waiting for the host').waitFor({ timeout: 10000 })
  await v.locator('.status').filter({ hasText: 'Connected' }).waitFor({ timeout: 20000 })
  await p.keyboard.press('Escape')
  for (const [speaker, listener] of [
    [v, p],
    [p, v],
  ]) {
    await speaker.getByRole('button', { name: 'Turn on microphone' }).click()
    await listener.waitForFunction(() =>
      window.voicePlayers.some((a) => a.srcObject && !a.paused && !a.muted),
    )
    const heard = await listener.evaluate(async () => {
      const ctx = new AudioContext()
      const meter = ctx.createAnalyser()
      ctx.createMediaStreamSource(window.voicePlayers[0].srcObject).connect(meter)
      const data = new Float32Array(meter.fftSize)
      for (let n = 0; n < 60; n++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        meter.getFloatTimeDomainData(data)
        if (Math.max(...data) > 0.05) break
      }
      await ctx.close()
      return Math.max(...data)
    })
    expect(heard).toBeGreaterThan(0.05)
    await speaker.getByRole('button', { name: 'Turn off microphone' }).click()
  }
  await p.getByText('Share screen', { exact: true }).click()
  await v.waitForFunction(
    () => document.querySelector('video')?.getVideoPlaybackQuality().totalVideoFrames > 5,
    null,
    { timeout: 18000 },
  )
  for (const peer of [p, v]) {
    await peer.getByRole('button', { name: 'Fullscreen', exact: true }).click()
    await peer.waitForFunction(() => document.fullscreenElement?.classList.contains('stage'))
    await expect(peer.locator('.playback')).toHaveCSS('opacity', '0', { timeout: 7000 })
    await expect(peer.locator('video')).toHaveCSS('cursor', 'none')
    await peer.mouse.move(150, 150)
    await peer.getByRole('button', { name: 'Exit fullscreen', exact: true }).click()
    await peer.waitForFunction(() => !document.fullscreenElement)
  }
  await p.getByText('End room').click()
  await p.getByText('End for everyone').click()
  await v.getByText('The host ended the room.').waitFor({ timeout: 10000 })
  expect(errors).toEqual([])
  console.log(
    'Signaling, approval, two-way voice, decoded frames, host and viewer fullscreen and shutdown passed.',
  )
} finally {
  await b.close()
}

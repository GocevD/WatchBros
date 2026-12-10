import { chromium, expect } from '@playwright/test'
import process from 'node:process'
// Opt-in Internet smoke test. Both peers are local. No real screen or mic.
const b = await chromium.launch({ executablePath: process.env.VESPER_TEST_BROWSER })
const errors = []
try {
  async function page(micHz) {
    const p = await b.newPage()
    await p.addInitScript((hz) => {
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
        osc.frequency.value = hz
        const out = ctx.createMediaStreamDestination()
        osc.connect(out)
        osc.start()
        return out.stream
      }
    }, micHz)
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().split('://')[0])
    })
    return p
  }
  const p = await page(440)
  await p.addInitScript(() => {
    const connect = window.GainNode.prototype.connect
    window.GainNode.prototype.connect = function (target, ...rest) {
      if (target === this.context.destination) {
        window.outputMeter = this.context.createAnalyser()
        connect.call(this, window.outputMeter)
      }
      return connect.call(this, target, ...rest)
    }
    navigator.mediaDevices.getDisplayMedia = async () => {
      const el = document.createElement('canvas')
      el.width = 640
      el.height = 360
      const ctx = el.getContext('2d')
      const stream = el.captureStream(24)
      const video = stream.getVideoTracks()[0]
      const settings = video.getSettings.bind(video)
      video.getSettings = () => ({ ...settings(), displaySurface: 'window' })
      const ctxAudio = new AudioContext()
      const tone = ctxAudio.createOscillator()
      tone.frequency.value = 780
      const output = ctxAudio.createMediaStreamDestination()
      const quietMovie = ctxAudio.createGain()
      quietMovie.gain.value = 0.16
      tone.connect(quietMovie).connect(output)
      tone.start()
      stream.addTrack(output.stream.getAudioTracks()[0])
      // Simulate the host losing playback while the picker is open.
      window.voicePlayers[0].pause()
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
  const v = await page(1250)
  await v.goto(link)
  await v.getByLabel('Display name').fill('Local test')
  await v.getByText('Request to join').click()
  await p.getByText('Approve', { exact: true }).click({ timeout: 25000 })
  await v.getByText('Waiting for the host').waitFor({ timeout: 10000 })
  await v.locator('.status').filter({ hasText: 'Connected' }).waitFor({ timeout: 20000 })
  await p.keyboard.press('Escape')
  const checkVoice = async (listener) => {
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
  }
  for (const [speaker, listener] of [
    [v, p],
    [p, v],
  ]) {
    await speaker.getByRole('button', { name: 'Turn on microphone' }).click()
    await checkVoice(listener)
  }
  await p.getByText('Share screen', { exact: true }).click()
  await p.getByRole('button', { name: 'Share app audio' }).click({ timeout: 10000 })
  await checkVoice(p)
  await checkVoice(v)
  // Check decoded samples, not just track presence. The viewer's 1250 Hz
  // microphone must never return in the movie (780 Hz) or host voice (440 Hz).
  const checkIsolation = async () => {
    const readings = await v.evaluate(async () => {
      const ctx = new AudioContext()
      const meters = [document.querySelector('video'), window.voicePlayers[0]].map((el) => {
        const meter = ctx.createAnalyser()
        meter.fftSize = 4096
        meter.smoothingTimeConstant = 0
        ctx.createMediaStreamSource(el.srcObject).connect(meter)
        return meter
      })
      const peaks = meters.map(() => [-120, -120, -120])
      for (let sample = 0; sample < 15; sample++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        meters.forEach((meter, i) => {
          const data = new Float32Array(meter.frequencyBinCount)
          meter.getFloatFrequencyData(data)
          for (const [j, hz] of [780, 440, 1250].entries()) {
            const bin = Math.round((hz * meter.fftSize) / ctx.sampleRate)
            peaks[i][j] = Math.max(peaks[i][j], ...data.slice(bin - 2, bin + 3))
          }
        })
      }
      await ctx.close()
      return peaks
    })
    console.log('Movie and voice peaks in dB [movie, host, viewer]', readings)
    for (const [i, peaks] of readings.entries()) {
      expect(peaks[i]).toBeGreaterThan(-35)
      expect(peaks[2]).toBeLessThan(peaks[i] - 35)
      expect(peaks[1 - i]).toBeLessThan(peaks[i] - 35)
    }
    return readings
  }
  const original = await checkIsolation()
  await p.getByRole('button', { name: 'Stream settings' }).click()
  await p.getByRole('button', { name: '400%', exact: true }).click()
  const boosted = await checkIsolation()
  const change = boosted[0][0] - original[0][0]
  console.log('Movie gain at 400%', change, 'dB')
  expect(change).toBeGreaterThan(10)
  expect(change).toBeLessThan(14)
  expect(Math.abs(boosted[1][1] - original[1][1])).toBeLessThan(1.5)
  await p.getByRole('button', { name: 'Reset to 100%' }).click()
  await expect.poll(() => p.getByLabel('Incoming voices').evaluate((m) => m.value)).toBeGreaterThan(0.1)
  await p.getByRole('button', { name: 'Restore voice playback' }).click()
  await expect.poll(() => p.evaluate(() => window.voicePlayers[0].muted)).toBe(true)
  await p.waitForFunction(
    () => {
      const data = new Float32Array(window.outputMeter.fftSize)
      window.outputMeter.getFloatTimeDomainData(data)
      return Math.max(...data) > 0.05
    },
    null,
    { timeout: 5000 },
  )
  await checkIsolation()
  await p.getByRole('button', { name: 'Restore voice playback' }).click()
  await checkVoice(p)
  await p.keyboard.press('Escape')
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

import { chromium, expect } from '@playwright/test'
import process from 'node:process'
// Only the generated tab in this fresh browser context is eligible for auto-selection.
const title = 'Vesper controlled test tone 21784'
const browser = await chromium.launch({
  channel: 'chromium',
  ignoreDefaultArgs: ['--mute-audio'],
  args: ['--auto-select-tab-capture-source-by-title=' + title],
})
try {
  const session = await browser.newContext()
  const host = await session.newPage()
  const site = process.env.VESPER_TEST_SITE || 'http://localhost:5173/'
  const source = await host.context().newPage()
  await source.route('https://vesper.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body:
        '<title>' +
        title +
        '</title><button>Start</button><script>document.querySelector("button").onclick=()=>{const ac=new AudioContext(),osc=ac.createOscillator(),gain=ac.createGain();gain.gain.value=.015;osc.connect(gain).connect(ac.destination);osc.start();window.ac=ac;setInterval(()=>{document.body.style.background="hsl("+Date.now()%360+" 80% 70%)"},50)}</script>',
    }),
  )
  await source.goto('https://vesper.invalid/')
  await source.getByText('Start').click()
  await source.waitForFunction(() => window.ac?.state === 'running')
  const v = await browser.newPage()
  await host.goto(site)
  await host.getByText('Create room').click()
  await host.getByLabel('Viewers', { exact: true }).click()
  const invite = await host.getByLabel('Invite link').inputValue()
  await host.keyboard.press('Escape')
  await host.bringToFront()
  await host.getByText('Share screen', { exact: true }).click()
  await host.getByLabel('Stop sharing').waitFor({ timeout: 12000 })
  const details = await host.locator('video').evaluate((video) => {
    const stream = video.srcObject
    return {
      surface: stream.getVideoTracks()[0]?.getSettings().displaySurface,
      audioTracks: stream.getAudioTracks().length,
    }
  })
  console.log('Native display capture', details)
  expect(details).toEqual({ surface: 'browser', audioTracks: 1 })
  await expect.poll(() => host.locator('meter').evaluate((m) => m.value)).toBeGreaterThan(0.05)
  await v.goto(invite)
  await v.getByLabel('Display name').fill('Test listener')
  await v.getByText('Request to join').click()
  await host.getByText('Review').click()
  await host.getByText('Approve', { exact: true }).click()
  await host.keyboard.press('Escape')
  await v.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
  const audio = await v.locator('video').evaluate(async (video) => {
    const ctx = new AudioContext()
    const analyser = ctx.createAnalyser()
    ctx.createMediaStreamSource(video.srcObject).connect(analyser)
    const data = new Float32Array(analyser.fftSize)
    for (let n = 0; n < 45; n++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      analyser.getFloatTimeDomainData(data)
      if (Math.max(...data) > 0.003) break
    }
    const result = { playing: !video.muted && !video.paused, peak: Math.max(...data) }
    await ctx.close()
    return result
  })
  console.log('Viewer playback', audio)
  expect(audio.playing).toBe(true)
  expect(audio.peak).toBeGreaterThan(0.003)
  await host.getByText('End room').click()
  await host.getByText('End for everyone').click()
} finally {
  await browser.close()
}

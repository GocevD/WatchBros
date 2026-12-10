import { chromium } from '@playwright/test'
import sharp from 'sharp'
import { mkdir } from 'node:fs/promises'
await mkdir('screenshots', { recursive: true })
const browser = await chromium.launch()
const p = await browser.newPage()
p.on('pageerror', (e) => console.error(e.message))
p.on('console', (m) => {
  if (m.type() === 'error') console.error(m.text())
})
await p.goto('http://localhost:5173')
async function shot(name, width, height) {
  await p.setViewportSize({ width, height })
  await p.waitForTimeout(760)
  const img = await p.screenshot({ path: 'screenshots/' + name + '.png' })
  await sharp(img)
    .resize({ width: Math.min(width, 960) })
    .png()
    .toFile('screenshots/' + name + '-small.png')
}
await p.getByText('Create room').waitFor()
await shot('desktop', 1440, 900)
await shot('mobile', 390, 844)
await p.getByText('Join room').click()
await shot('join', 390, 844)
await p.keyboard.press('Escape')
await p.getByText('Create room').click()
await shot('host', 1280, 800)
await p.getByText('Stream settings').click()
await shot('settings', 390, 844)
await browser.close()

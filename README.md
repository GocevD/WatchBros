# Vesper

Private live screen sharing for one host and up to five viewers. The React and TypeScript client runs entirely on a static HTTPS origin. The default deployment needs no backend of your own, accounts for friends, database or subscription.

## Start locally

Use Node.js 24 LTS with npm. From this repository in PowerShell run

```powershell
npm.cmd ci
npm.cmd run dev
```

Open [localhost:5173](http://localhost:5173/) or the URL Vite prints. In other shells use `npm` and `npx` in place of `npm.cmd` and `npx.cmd`. Localhost is a development exception to the secure-context rule. A localhost invite only works on your machine. Deploy over HTTPS for friends.

1. In desktop Chrome or Edge, select **Create room**. Open **Stream settings** and set your total upload budget. The app remembers quality and gain choices on this origin.
2. Choose **Copy invite** and share the whole link privately. Review each request in **Viewers**. Anyone can type a friend's name, so confirm who requested access. Lock the room once everyone is in.
3. Choose **Share screen**. Select a display, window or tab and enable sound in the browser picker. For a movie in a browser, sharing that tab with tab audio usually avoids capturing unrelated sounds. The preview is always muted. Microphone capture requires a separate click and permission.
4. Viewers enter a name and request admission. Shared sound starts automatically where allowed. Otherwise choose **Tap to play with sound**. **M** toggles stream sound, **↑ / ↓** adjust volume and **T** toggles theater. The three-dot menu includes original size, fit and picture-in-picture where supported.
   Once sharing begins, hosts and viewers can select **Fullscreen** in the room header, press **F** or double-click the video. The controls and cursor disappear after three seconds of inactivity. Move the pointer or tap the video to bring them back. **Esc** exits fullscreen or theater mode. If the browser blocks fullscreen, the video fills the browser window.
5. **Pause video** keeps sound running. **Switch screen** keeps the room open. **Stop sharing** releases the host's display, shared sound and mic. The voice room stays open and viewer mics can remain on. **End room** disconnects everyone. Keep the host tab open. Reloading it destroys the room.

## Voice chat and shared audio

**For viewers** adjusts the movie level sent to the room. If the movie is too loud for you, turn it down in VLC, then raise **For viewers** gradually. **Settings → Audio → Shared audio for viewers** has the same slider and presets. Start at 100% and try 200% if needed. Boosts up to 800% are available for quiet sources. Loud peaks are softened. The boost resets when you stop or switch sources. It cannot restore audio muted at the source. Voice chat and your local playback are independent of this slider.

After approval, **Mic off** turns on your microphone with permission. **Mic on** stops capture. The headphones button controls the voices you hear. The speaker controls the sound of the shared screen. These controls are independent. Everyone starts with their mic off and can talk before sharing begins.

The host receives each viewer's microphone on a separate WebRTC audio channel. The host browser mixes voices for each listener, excluding that listener's own microphone. Voice uses a separate 40 kbps target per outgoing connection. All approved participants can hear a live mic. Use headphones to avoid acoustic feedback.

**App or tab** is the default for every new room. For a desktop player such as VLC, select the player window in the browser picker and enable application or window audio. Only click **Share app audio** in Vesper if the picker explicitly offered that option. Some browsers offer system sound for windows, so choose **Keep off** if unsure. For a browser movie, select the individual tab and enable tab audio. The app requests exclusion of its own audio where supported. Use headphones to prevent speaker sound from reaching your microphone.

To share sound from the whole computer, select **System audio** before sharing, then choose **Entire Screen** and enable system sound in the browser. This can include voice chat, notifications and other apps. During a stream, change **Settings → Audio on next share** and use **Switch screen** to open the picker again. **Retry with audio** respects the selected source.

If you lose incoming voices, check the headphones button. Open **Settings → Audio** and watch **Incoming voices** while your friend speaks. If the meter moves, use **Restore voice playback** to switch the local output path without interrupting the stream. Press again to return to the default. If the meter stays flat, check the other person's microphone and the connection.

## Publish on GitHub Pages

The [workflow](.github/workflows/pages.yml) builds with relative asset URLs, validates the client and Worker, and deploys only `dist/`. It never deploys the optional Worker. No secrets or variables are required for the default setup.

1. Create an empty GitHub repository named `WatchBros` on a plan supporting Pages. A public repository works with GitHub Free. Only publish source that you intend to share. Do not initialize the remote with files.
2. If starting from this uncommitted checkout, replace OWNER below with your GitHub username, then run these commands when ready to publish. Skip the remote command if origin is already configured.

```powershell
git add .github .gitignore .env.example README.md index.html package.json package-lock.json eslint.config.js vite.config.ts tsconfig.json playwright.config.ts public src tests worker
git commit -m "Build Vesper screen sharing"
git branch -M main
git remote add origin https://github.com/OWNER/WatchBros.git
git push -u origin main
```

3. In the repository open **Settings → Pages → Build and deployment → Source → GitHub Actions**. Under **Actions → Deploy Vesper**, select **Run workflow** on the default branch. This also retries an initial push made before Pages was enabled. Future pushes to the default branch (`main` or `master`) deploy automatically.
4. Open the deployment URL, normally `https://OWNER.github.io/WatchBros/`. Create a fresh room there. The site itself is public. Each room requires an invitation and host approval. See [GitHub's publishing instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

For manual hosting, run `npm run build` and serve the contents of `dist/` at the desired HTTPS directory. Use `npm run preview -- --base /WatchBros/` to inspect that path locally. Do not open the HTML as a file.

## Connectivity and operating cost

**Default** — [PeerJS Cloud](https://peerjs.com/client/faq) provides free rendezvous. A PeerJS data channel carries encrypted app signaling. The media connection is separate, native WebRTC. Both use STUN. The default list uses Cloudflare and Google. The data channel also needs a working direct route, so restrictive networks can block the join request itself. PeerJS Cloud is shared infrastructure with no availability guarantee here. Vesper overrides the library's demonstration ICE configuration and removes that preset from the bundle.

**Recommended for restrictive networks** — deploy the supplied WebSocket router on a Cloudflare Worker with one SQLite-backed Durable Object per room. No application database tables or stored messages are needed. It can operate within [Workers and Durable Objects free limits](https://developers.cloudflare.com/durable-objects/platform/pricing/). The WebSocket route avoids the pre-admission WebRTC dependency. TURN is a separate optional relay for encrypted media when direct ICE fails. Cloudflare currently documents [1,000 GB free and usage charges above it](https://developers.cloudflare.com/realtime/turn/faq/). Check the current terms, spending controls and limits before enabling it. At 8 Mbps, one relayed copy carries about 3.6 GB per hour before overhead. Do not enable a metered product unless you accept its billing terms.

### Optional Worker setup

1. Create or sign in to a Cloudflare account. In [worker/wrangler.jsonc](worker/wrangler.jsonc), choose a unique Worker name and set `vars.ORIGIN` to the exact Pages **origin**, e.g. `https://OWNER.github.io` with no trailing slash or repository path. Multiple allowed origins are comma-separated without spaces. For more isolation use a dedicated domain. The origin check applies to all sites on that host.
2. Run `npx wrangler login`, then `npm run worker:deploy`. Note the resulting HTTPS URL. The Wrangler config creates the Durable Object binding and migration. A Worker without TURN secrets still supports signaling.
3. In **GitHub → Settings → Secrets and variables → Actions → Variables**, create **VITE_SIGNAL_URL** with the Worker URL, e.g. `https://vesper-signal.example.workers.dev`. Run **Deploy Vesper** again. Both host and viewers must use the same build. Remove that variable and rebuild to return to PeerJS.
4. For local development run `npm run worker:dev` with the original localhost origin allowed. In a separate shell copy `.env.example` to `.env.local`, set `VITE_SIGNAL_URL=http://127.0.0.1:8787` and restart Vite. Use the port printed by Wrangler. The optional public `VITE_STUN_URL` replaces the first STUN URL.

### Optional TURN

Create a [Cloudflare Realtime TURN key](https://developers.cloudflare.com/realtime/turn/generate-credentials/). Store all three values interactively as Worker secrets. Use the key ID, its TURN key secret and a separate random host passphrase of at least 32 random bytes encoded as hex or base64url. Do not use your account API token as a host passphrase.

```powershell
npx.cmd wrangler secret put TURN_KEY_ID --config worker/wrangler.jsonc
npx.cmd wrangler secret put TURN_KEY_API_TOKEN --config worker/wrangler.jsonc
npx.cmd wrangler secret put HOST_PASS --config worker/wrangler.jsonc
```

In each room, before inviting viewers, enter the passphrase in **Stream settings → Network → Enable TURN fallback**. The Worker authenticates the host and requests four-hour credentials, renewed after three hours while the page runs. Only temporary credentials go to approved viewers over encrypted signaling. Direct routes remain eligible. Inspect **Diagnostics → Path** to see the selected route. Never set secrets in a VITE variable, public repository or invite. An approved user could reuse temporary credentials until expiry. Protect the passphrase, monitor usage and rate-limit the Worker if exposed to abuse. Origin checks alone cannot authenticate arbitrary clients.

To replace Cloudflare TURN, change the authenticated `POST /turn` handler to return `{ "iceServers": [{ "urls": ["turns:relay.example:5349"], "username": "...", "credential": "..." }] }`. Match the refresh interval to the new provider's TTL. For a different signaling provider implement the transport in [signal.ts](src/signal.ts). The Worker accepts WebSockets on `/<host-public-key>/<peer-public-key>`. It replaces each message's 87-character destination prefix with the source, forwards the ciphertext, and answers plain ping with pong.

## Streaming presets

Use a sustained **upload** measurement from the host. These are starting targets for a single viewer, not measured output. For several viewers divide available upload across them. Use 24 or 30 FPS for movies, slides and text, and 60 FPS for fast motion if the source, encoder and network can sustain it.

| Upload budget | Resolution | FPS | Video per viewer | Opus | Priority |
|---|---|---|---|---|---|
| 2 Mbps | 480p | 24 | 1 Mbps | 64 kbps | Balanced |
| 5 Mbps | 720p | 30 | 3 Mbps | 128 kbps | Balanced |
| 10 Mbps | 1080p | 30 | 7 Mbps | 160 kbps | Quality |
| 20 Mbps | 1080p | 60 | 12 Mbps | 192 kbps | Low latency |
| 30 Mbps | 1440p | 60 | 18 Mbps | 192 kbps | Balanced |
| 50+ Mbps | 2160p | 30 | 32 Mbps | 256 kbps | Quality |

**Auto** caps each sender's resolution from its video budget and requested frame rate. The app reserves 10% of aggregate upload for overhead, apportions the rest between peers and reduces the audio cap on tight links. WebRTC also runs its own congestion controller. Two consecutive poor samples reduce only that peer's video ceiling. Five healthy samples allow a gradual step back up. The budget is an estimate, not traffic shaping. Set it below the upload other household traffic leaves available.

**Codec** defaults to browser negotiation. [VP8 and baseline H.264](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/WebRTC_codecs) have broad compatibility. Try H.264 for a hardware-friendly path on Windows, VP9 for detail at lower rates, or AV1 if both machines support it efficiently. The browser controls hardware encoding and can fall back to software or a different codec. Use Chrome or Edge with graphics acceleration enabled and inspect the measured codec, encode time and quality limitation. Monitor actual GPU video encode utilization in Windows Task Manager if important. No JavaScript control forces NVENC.

[Capture constraints](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia), [sender parameters](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpSender/setParameters), [codec preferences](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpTransceiver/setCodecPreferences), motion/detail hints, Opus stereo preferences and [jitter buffer targets](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpReceiver/jitterBufferTarget) are best effort. Quality favors resolution, low latency favors frame rate and asks the receiver for minimal buffering. Balanced delegates that compromise to the browser. The browser can reduce FPS on static content. The source bounds resolution and audio channels. No particular latency, bitrate, resolution, frame rate, codec or channel count is guaranteed.

## Diagnostics and troubleshooting

Metrics are sampled every 1.5 seconds. Click a viewer in **Diagnostics** for that connection. Rates are RTP payload byte deltas, excluding protocol overhead. Total upload sums measured outbound payload rates. RTT is network round trip, not glass-to-glass delay. Encoder, dropped frames, packet loss and route details depend on browser reports. A dash means no measurement. Stream time starts at local capture or when the viewer receives the live state.

| Symptom | What to check |
|---|---|
| No picker or permission denied | Use a desktop browser over HTTPS or localhost, allow screen recording in OS policy and click Share screen again. Protected video may appear black. |
| Silent stream | Check the host meter, then the shared audio slider, speaker and viewer volume. If no audio track was granted, choose Retry with audio. Windows, tabs and displays may offer different audio options. |
| Missing voices | Check the microphone permission and headphones button. If the room predates voice chat, refresh the site on all devices and start a new room. |
| No request reaches host | Make sure the complete current link, including the fragment, was copied. Check lock state and room capacity. On filtered networks use the Worker for signaling. |
| Connecting or reconnecting | Keep both tabs open. Signaling retries with backoff and media retries with an ICE restart. Try another network or enable TURN. A viewer without a reachable host and media connection times out after about 90 seconds. |
| Firefox ICE error | Inspect about:webrtc and try a standalone [trickle ICE test](https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/). If no local candidates are available, check browser and OS network policy or use another browser. |
| Blurry or choppy | Check loss, RTT and quality limitation. Lower the budget, FPS or resolution for upload pressure. For CPU pressure try H.264, then reduce resolution or viewer count. Each viewer needs a separate outbound stream. |
| Permission or network errors with Worker | Verify the exact origin, Worker URL, enabled WebSockets, Worker secrets and deployment version. Check the Worker logs without sharing tokens or credentials. |

## Privacy and trust

The invite fragment pins an ephemeral P-256 host key and carries a random 192-bit token. URL fragments stay out of the initial HTTP request. They can still appear in browser history, screenshots or messages. Each viewer has its own ephemeral key. ECDH and AES-GCM protect the signaling payload and bind both endpoints. Sequence checks reject replays. Host approval gates creation of the media connection. Removing a viewer closes that connection, revokes the identity and rotates the invitation. Current approved peers remain in the room. Regeneration also clears pending requests. No account identity verification is available.

WebRTC uses encrypted media transport, including when relayed. The service can observe timing, public identifiers and connection metadata. Direct peers can learn each other's network addresses, even before approval with PeerJS. TURN fallback does not conceal direct candidates. Use only with trusted people. Vesper does not record or persist media or names. Viewers can independently record anything they receive. Local storage contains only stream preferences. This small-group tool has no public discovery, moderation service or denial-of-service guarantee.

## Verification

```powershell
npx.cmd playwright install chromium
npm.cmd run lint
npm.cmd run build
npm.cmd test
```

The Playwright suite builds a separate production client at `/WatchBros/`, starts Wrangler locally on port 8799 and Vite preview on 4173, and uses independent browser contexts. Synthetic canvas and tone tracks replace physical capture. The tests check decoded frames, nonzero audio energy, sender parameters, playback controls, room access, removal, expired links, switching, five concurrent viewers, signaling interruption, an injected ICE failure notification followed by real renegotiation, and cleanup. A native Firefox test uses Puppeteer with the installed Windows browser or `FIREFOX_PATH`. It skips when the executable is missing or a standalone connection cannot gather any candidates.

With the dev server running, `npm run screens` writes responsive screenshots and `npm run test:cloud` exercises the default signaling path with two local peers and a generated canvas. Both can contact PeerJS Cloud. For a relay-only test set `TURN_TEST_URL`, `TURN_TEST_USERNAME` and `TURN_TEST_PASSWORD` in the test shell to disposable credentials for your test server and run `npm test -- -g relay-only`. That case intercepts credential issuance locally and requires a real TURN candidate pair with received media. It does not exercise Cloudflare billing or hosted key issuance.

With the dev server running, `npm run test:tab` captures a generated test tab through Chromium's native display picker automation and measures its tone on the receiving side. It may play a quiet tone. The main suite also checks synthetic microphone signals between the host and two viewers, self-exclusion, permission denial, muting and audio recovery after a video-only selection.

A real-network acceptance check still needs friends on separate networks. Verify sound with the actual Windows picker, test a restrictive network with TURN, inspect GPU use, and compare timecoded video on host and viewer in a single high-frame-rate camera shot to estimate glass-to-glass delay.

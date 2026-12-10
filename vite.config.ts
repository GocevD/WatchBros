import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  // PeerJS includes an unused public demo relay in its defaults. Keep that
  // preset out of shipped assets. All connections pass an explicit ICE list.
  optimizeDeps: { exclude: ['peerjs'], include: ['peerjs > sdp'] },
  plugins: [
    {
      name: 'strip-peerjs-demo-relay',
      enforce: 'pre',
      transform(source, id) {
        if (!id.endsWith('/peerjs/dist/bundler.mjs')) return
        const code = source.replace(
          /iceServers:\s*\[[\s\S]*?\],\s*sdpSemantics:/,
          'iceServers: [], sdpSemantics:',
        )
        if (code.includes('turn.peerjs.com')) throw Error('Review upstream PeerJS ICE defaults')
        return code
      },
    },
  ],
})

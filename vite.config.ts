import { defineConfig } from 'vite';

// GitHub Pages serves the app from /drum_practice/; local dev and preview use /.
export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  // Two pages: the drum trainer and Vocals.
  build: { rolldownOptions: { input: ['index.html', 'vocals.html'] } },
  // Allow Cloudflare quick tunnels (`cloudflared tunnel --url http://localhost:5173`) for phone testing.
  server: { allowedHosts: ['.trycloudflare.com'] },
});

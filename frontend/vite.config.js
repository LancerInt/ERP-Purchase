import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import basicSsl from '@vitejs/plugin-basic-ssl';

export default defineConfig({
  plugins: [
    react(),
    // HTTPS in dev (self-signed): the browser only hands out geolocation —
    // which the warehouse geo-fence needs — in a secure context.
    // basicSsl(),  // disabled: Chrome blocks self-signed certs; re-enable when needed
    // Offline-capable PWA. The worker source is src/sw.js (our own code:
    // precache + SPA fallback + Web Push); the plugin injects the list of
    // every built asset into it so the whole app opens with no network.
    // The app registers it itself (src/offline/swRegister.jsx) and shows an
    // "Update ready" prompt instead of swapping bundles under the user.
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      registerType: 'prompt',
      injectRegister: false,
      // Keep the hand-written public/manifest.webmanifest + its <link>.
      manifest: false,
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest,woff,woff2}'],
        globIgnores: ['**/bank-sw.js', '**/sw.js'],
        // The spreadsheet and chart chunks are large; never silently skip them.
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        // Split the heaviest libs into their own chunks so they load only on
        // the pages that need them and cache independently of app code.
        // Only pin what genuinely benefits from a shared, cacheable chunk.
        //
        // 'export-libs': ['xlsx', 'jspdf', 'html-to-image'] was removed. Naming
        // a package here makes Rollup emit it as a chunk ENTRY whether or not
        // anything imports it — and nothing imports jspdf or html-to-image at
        // all, so they were dead weight in a 280K chunk that index.html then
        // preloaded on every page. It also defeated code-splitting for xlsx:
        // the manual grouping overrode the dynamic import in exportExcel.js, so
        // the spreadsheet library stayed in the initial graph for all 117 list
        // pages regardless. Left to itself, Rollup puts xlsx in the lazy chunk
        // created by that dynamic import, and it loads when Export is pressed.
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router-dom'],
          charts: ['recharts'],
        },
      },
    },
  },
  server: {
    host: true,
    port: 5273,
    // The project lives in a OneDrive-synced folder, where the OS file-watch
    // events Vite relies on for HMR fire unreliably — so edits silently fail
    // to hot-reload and the browser shows stale UI. Polling watches the files
    // directly and makes HMR dependable here (small CPU cost, worth it).
    watch: {
      usePolling: true,
      interval: 300,
    },
    proxy: {
      // This standalone's Django dev server runs on :8201 (see run_server.bat).
      // The target is env-overridable so a dev whose Django is on another port
      // (e.g. the main ERP's :8000) can set VITE_API_TARGET without editing this
      // file — avoids the proxy port flip-flopping in git.
      '/api': {
        target: process.env.VITE_API_TARGET || 'http://localhost:8201',
        changeOrigin: true,
      },
      // Uploaded media (e.g. staff photos) is served by Django in dev —
      // proxy it so file_url (/media/...) resolves through Vite.
      '/media': {
        target: process.env.VITE_API_TARGET || 'http://localhost:8201',
        changeOrigin: true,
      },
    },
  },
  resolve: {
    alias: {
      '@': '/src',
      '@sentry/react': '/src/stubs/sentry.js',
      '@simplewebauthn/browser': '/src/stubs/webauthn.js',
    },
  },
});

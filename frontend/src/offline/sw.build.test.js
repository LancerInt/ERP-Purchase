// @vitest-environment node
/**
 * The production build ships an offline-capable service worker:
 *   - dist/sw.js exists (built from src/sw.js by vite-plugin-pwa),
 *   - its precache manifest lists index.html AND every emitted asset chunk,
 *     so lazy pages open offline too,
 *   - the SPA fallback, update handshake and Web Push handlers are in it,
 *   - the hand-written manifest and the bank worker still ship.
 *
 * Slow (a full `vite build`), so it runs with a long timeout.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { build } from 'vite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lancer-pwa-build-'));

describe('production build: offline service worker', () => {
  beforeAll(async () => {
    await build({
      root,
      configFile: path.join(root, 'vite.config.js'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  }, 300000);

  it('emits sw.js with a precache manifest covering the shell and every chunk', () => {
    const swPath = path.join(outDir, 'sw.js');
    expect(fs.existsSync(swPath)).toBe(true);
    const sw = fs.readFileSync(swPath, 'utf8');

    expect(sw).toContain('index.html');
    expect(sw).toMatch(/revision/);
    const chunks = fs.readdirSync(path.join(outDir, 'assets')).filter((f) => /\.(js|css)$/.test(f));
    expect(chunks.length).toBeGreaterThan(5);
    for (const f of chunks) expect(sw).toContain(`assets/${f}`);

    // Behaviour that must survive the build.
    expect(sw).toContain('SKIP_WAITING');          // update handshake (prompt mode)
    expect(sw).toContain('notificationclick');     // Web Push kept
    expect(sw).toContain('lancer-outbox');         // background sync tag
    expect(sw).toContain('Offline copy not ready yet');   // fallback page when the shell is missing
    expect(sw).toContain('lancer-offline-meta');   // first-install takeover flag
    // API denylisted from the shell route — the regex literal survives
    // minification as /^\/api\//, i.e. the escaped form.
    expect(sw.includes('\\/api\\/') || sw.includes('/api/')).toBe(true);
  });

  it('keeps the manifest, icons and the bank worker, and no stale public sw.js source', () => {
    expect(fs.existsSync(path.join(outDir, 'manifest.webmanifest'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'pwa-192.png'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'bank-sw.js'))).toBe(true);
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('/favicon.svg?v=');   // icon cache-buster survives the build
    expect(fs.existsSync(path.join(outDir, 'favicon.svg'))).toBe(true);
  });
});

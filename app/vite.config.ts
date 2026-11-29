import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { readFileSync } from 'node:fs';

/** Skapar sw.js med lista över alla byggda filer (app-skalet cachas för offline-bruk). */
function serviceWorker(): Plugin {
  return {
    name: 'korjournal-sw',
    apply: 'build',
    generateBundle(_opts, bundle) {
      // Typsnitt: förcacha bara latinska teckenuppsättningar (övriga laddas vid behov).
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map') &&
        !(/\.woff2?$/.test(f) && !/-latin-(ext-)?wght/.test(f)));
      const assets = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon.svg', ...files];
      const version = Date.now().toString(36);
      const src = readFileSync('src/sw-template.js', 'utf8')
        .replace('__VERSION__', version)
        .replace('__ASSETS__', JSON.stringify(assets));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
    },
  };
}

export default defineConfig({
  plugins: [preact(), serviceWorker()],
  base: './',
  define: {
    // Visas under Inställningar → Om appen (sätts av GitHub Actions vid release).
    __APP_VERSION__: JSON.stringify(process.env.KJ_VERSION_NAME ?? 'dev'),
    __APP_COMMIT__: JSON.stringify((process.env.GITHUB_SHA ?? '').slice(0, 7)),
  },
  resolve: {
    // jsPDF:s valfria beroenden för HTML-/SVG-rendering används inte (vi ritar tabeller själva).
    alias: {
      html2canvas: '/src/lib/empty-module.ts',
      dompurify: '/src/lib/empty-module.ts',
      canvg: '/src/lib/empty-module.ts',
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 800 },
  server: {
    proxy: { '/api': { target: process.env.KORJOURNAL_API ?? 'http://127.0.0.1:8080', changeOrigin: true } },
  },
});

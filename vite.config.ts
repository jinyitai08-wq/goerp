import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';

const REFERENCED_AISTUDIO_PUBLIC_ASSETS = new Set<string>([
  'FT-6800___DataMatrix_____6646ac5c.pdf',
  'd635d8bcb0_6ae4918d.pdf',
  'image_8365ff3c.png',
  '__5.22_2026-11-23____1f1b9196.png',
  '__5.22_2026-11-23____419bd3ef.png',
  'S__131399683_82718c79.jpg',
]);

function pruneUnreferencedAistudioBuildAssetsPlugin(): Plugin {
  let outDirAbs = path.resolve(__dirname, 'dist');
  return {
    name: 'prune-unreferenced-aistudio-build-assets',
    apply: 'build',
    configResolved(resolved) {
      outDirAbs = path.resolve(resolved.root, resolved.build.outDir);
    },
    closeBundle() {
      const targetDir = path.join(outDirAbs, 'assets', 'aistudio');
      if (!fs.existsSync(targetDir)) return;
      for (const entry of fs.readdirSync(targetDir)) {
        if (!REFERENCED_AISTUDIO_PUBLIC_ASSETS.has(entry)) {
          fs.rmSync(path.join(targetDir, entry), {recursive: true, force: true});
        }
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), pruneUnreferencedAistudioBuildAssetsPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});

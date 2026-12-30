// Build locally without external scripts or changes to the web/server bundles.
import { build } from 'vite';
import { mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'clipper');
await mkdir(out, { recursive: true });
await build({
  configFile: false,
  publicDir: false,
  build: {
    emptyOutDir: true,
    outDir: out,
    lib: {
      entry: join(root, 'apps/web/components/ai/clipper-render.ts'),
      formats: ['es'],
      fileName: () => 'present.js',
    },
    rollupOptions: { output: { codeSplitting: false } },
  },
});
for (const name of [
  'manifest.json',
  'panel.css',
  'panel.html',
  'panel.js',
  'worker.js',
  'materials.js',
  'popup.html',
  'popup.js',
]) {
  await copyFile(join(root, 'apps/clipper', name), join(out, name));
}
const files = {};
for (const name of await readdir(out))
  files[name] = new Uint8Array(await readFile(join(out, name)));
await writeFile(join(root, 'dist', 'dooknow-clipper.zip'), zipSync(files));

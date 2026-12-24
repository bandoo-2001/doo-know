import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { Plugin } from 'vite';

const br = promisify(brotliCompress);
const gz = promisify(gzip);

// Only compress generated UI code. Never mix private responses or user uploads
// into a shared compression context. Keep the originals for offline installs.
export function compressedAssets(): Plugin {
  return {
    name: 'dooknow-compressed-assets',
    apply: 'build',
    async writeBundle({ dir }, bundle) {
      if (!dir) return;
      const files = Object.keys(bundle).filter((name) =>
        /^assets\/[^/]+\.(?:m?js|css)$/.test(name),
      );
      async function worker() {
        let name;
        while ((name = files.pop())) {
          const path = join(dir!, name);
          const data = await readFile(path);
          if (data.length < 1024) continue;
          const compressed = await br(data, {
            params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
          });
          if (compressed.length < data.length) await writeFile(path + '.br', compressed);
          const gzipData = await gz(data);
          if (gzipData.length < data.length) await writeFile(path + '.gz', gzipData);
        }
      }
      await Promise.all(Array.from({ length: 3 }, worker));
    },
  };
}

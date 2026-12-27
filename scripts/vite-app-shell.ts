import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Plugin } from 'vite';

// Only follow static imports. Editors, previews and other lazy features stay on demand.
type Chunk = { file: string; imports?: string[]; css?: string[] };
function shellFiles(manifest: Record<string, Chunk>) {
  const files = new Set(['index.html', 'manifest.webmanifest']);
  function visit(key: string) {
    const chunk = manifest[key];
    if (!chunk) throw new Error('Missing shell entry: ' + key);
    if (files.has(chunk.file)) return;
    files.add(chunk.file);
    for (const file of chunk.css || []) files.add(file);
    for (const child of chunk.imports || []) visit(child);
  }
  visit('index.html');
  visit('style.css'); // cssCodeSplit: false emits a separate, shared entry.
  visit('components/Login.vue');
  visit('components/Workspace.vue');
  return [...files];
}

export function appShell(): Plugin {
  const tag = process.env.DOOKNOW_WEB_RELEASE || '';
  const release = /^[0-9][a-zA-Z0-9.+-]{0,79}$/.test(tag) ? tag : '';
  let build = '';
  return {
    name: 'dooknow-app-shell',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        // Let the browser paint the launch screen before waiting for the shared CSS.
        // Keep the stylesheet before Vue and the server-rendered share reader.
        const links = /<link rel="stylesheet"[^>]*>/g;
        const styles = html.match(links);
        if (!styles || !html.includes('<div id="app"></div>'))
          throw new Error('Missing app shell stylesheet or mount point');
        build = createHash('sha256').update(html).update(release).digest('hex').slice(0, 16);
        return html
          .replace(
            '</head>',
            `<meta name="dooknow-build" content="${build}" data-release="${release}"></head>`,
          )
          .replace(links, '')
          .replace('<div id="app">', styles.join('\n') + '\n    <div id="app">');
      },
    },
    async writeBundle({ dir }) {
      if (!dir) return;
      const manifest = JSON.parse(await readFile(join(dir, '.vite/manifest.json'), 'utf8'));
      const files = shellFiles(manifest);
      const app = JSON.parse(await readFile(join(dir, 'manifest.webmanifest'), 'utf8'));
      for (const icon of app.icons) files.push(icon.src.slice(1));
      files.push('icons/dooknow-180.png');
      // Pin even the unversioned HTML to this release during rolling upgrades.
      const entries = await Promise.all(
        files.map(async (file) => {
          const bytes = await readFile(join(dir, file));
          return ['/' + file, 'sha256-' + createHash('sha256').update(bytes).digest('base64')];
        }),
      );
      const version = createHash('sha256')
        .update(JSON.stringify(entries))
        .digest('hex')
        .slice(0, 20);
      const worker = join(dir, 'to-doo-sw.js');
      // This file must stay outside the cached shell. Already-open pages use
      // it to compare their own build with the live server after an upgrade.
      await writeFile(
        join(dir, 'app-version.json'),
        JSON.stringify({ build, release, shell: version }),
      );
      const source = await readFile(worker, 'utf8');
      await writeFile(
        worker,
        'self.__DOOKNOW_SHELL__ = ' + JSON.stringify({ version, entries }) + ';\n' + source,
      );
    },
  };
}

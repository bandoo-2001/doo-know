import { defineConfig } from 'vite';
import { appShell } from './scripts/vite-app-shell.js';
import vue from '@vitejs/plugin-vue';
import { pdfAssets } from './scripts/vite-pdf-assets.js';
import { compressedAssets } from './scripts/vite-compressed-assets.js';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
import { readdirSync, readFileSync, createReadStream } from 'node:fs';
const projectRoot = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  plugins: [vue(), appShell(), compressedAssets(), pdfAssets(resolve(projectRoot, 'node_modules/pdfjs-dist')), {
    name: 'dooknow-excalidraw-fonts',
    configureServer(server) {
      const root=resolve(projectRoot,'node_modules/@excalidraw/excalidraw/dist/prod');
      server.middlewares.use('/assets/excalidraw/',(req,res,next)=>{
        const path=decodeURIComponent((req.url||'').split('?')[0]);
        if(!/^\/fonts\/[a-zA-Z0-9_./-]+\.woff2$/.test(path)||path.split('/').includes('..'))return next();
        const stream=createReadStream(resolve(root,'.'+path));
        stream.on('error',()=>{res.statusCode=404;res.end();});res.setHeader('Content-Type','font/woff2');stream.pipe(res);
      });
    },
    generateBundle() {
      const root=resolve(projectRoot,'node_modules/@excalidraw/excalidraw/dist/prod');
      for(const file of readdirSync(resolve(root,'fonts'),{recursive:true,withFileTypes:true})) {
        if(!file.isFile()||!file.name.endsWith('.woff2'))continue;
        const path=resolve(file.parentPath,file.name);
        this.emitFile({type:'asset',fileName:'assets/excalidraw/'+relative(root,path),source:readFileSync(path)});
      }
    },
  }, {
    name: 'dooknow-isolated-dev-cache',
    apply: 'serve',
    config(config, environment) {
      if (environment.isPreview || config.cacheDir !== undefined) return;
      return {
        cacheDir: resolve(projectRoot, `node_modules/.vite-dooknow-${config.server?.port ?? 5173}`),
      };
    },
  }],
  root: 'apps/web',
  // Async views must not depend on a stylesheet preload that cannot be retried.
  build: { manifest: true, cssCodeSplit: false, outDir: resolve(projectRoot, 'dist/web'), emptyOutDir: true, rollupOptions: {
    input: { app: resolve(projectRoot, 'apps/web/index.html') },
    preserveEntrySignatures: 'strict',
    output: {
      entryFileNames: 'assets/[name]-[hash].js',
      // Consolidate common dependencies without eagerly importing the calendar,
      // focus, review or settings views into the task page.
      codeSplitting: {
        groups: [
          { name: 'vue', test: /node_modules\/(?:@vue|vue|vue-demi|@vueuse)\// },
          // Keep first-paint controls together without pulling the richer
          // workspace widgets into login and public shares.
          { name: 'shell', tags: ['$initial'], minShareCount: 2, priority: 1 },
          { name: 'ui', test: /node_modules\/(?:ant-design-vue|@ant-design|naive-ui|vueuc|vooks|vdirs|css-render|@css-render|seemly|treemate|evtd|async-validator)\//, minShareCount: 2 },
          { name: 'helpers', test: /node_modules\/(?:lodash-es|lodash|dayjs|@babel\/runtime)\//, minShareCount: 2 },
        ],
      },
    },
  } },
  server: {
    host: '127.0.0.1',
    allowedHosts: true,
    port: Number(process.env.VITE_PORT || 5173),
    strictPort: true,
    fs: {
      allow: ['apps/web', 'node_modules', 'shared'].map((path) => resolve(projectRoot, path)),
      deny: [
        '**/.env',
        '**/.env.*',
        '**/.git/**',
        '**/.local/**',
        '**/tests/**',
        '**/server/**',
        '**/packages/core/**',
        '**/scripts/**',
        '**/*.sqlite*',
        '**/*.key',
        '**/*.pem',
      ],
    },
    proxy: {
      '/s/': 'http://127.0.0.1:' + (process.env.PORT || 3010),
      '/api/': 'http://127.0.0.1:' + (process.env.PORT || 3010),
      '^/mcp(?:/|\\?|$)': 'http://127.0.0.1:' + (process.env.PORT || 3010),
      '/.well-known/': 'http://127.0.0.1:' + (process.env.PORT || 3010),
      '^/blog(?:/|\\?|$)': 'http://127.0.0.1:' + (process.env.PORT || 3010),
    },
  },
});

// Run on Linux from the repository root:
// nice -n 15 node --max-old-space-size=512 --import tsx tests/benchmarks/personal-directory.ts
// Timings cover freshly written, typically cached files. No HTTP, DB, index or model.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { scanFiles } from '../../packages/core/files';
import { localReference, references } from '../../packages/core/render';
import { buildKnowledgeResourceTree } from '../../apps/web/knowledge-resource-tree';
import { filenameResults } from '../../apps/web/search-results';
import { createPageWindow } from '../../apps/web/components/settings/paged-records';
import { collectMapNodes, neighbourhood, type Link } from '../../apps/web/studio/knowledge-map';

const number = (n: number) => String(n).padStart(2, '0');
const folder = (n: number) => '项目-' + number(Math.floor(n / 10)) + '/阶段-' + number(n % 10);
const name = (n: number) => '进度-' + number(n) + '.md';

async function benchmark() {
  const ms: Record<string, number> = {};
  const root = mkdtempSync('/var/tmp/doo-personal-directory-');
  const identity = lstatSync(root, { bigint: true });
  let start = performance.now();
  function mark(stage: string) {
    const end = performance.now();
    ms[stage] = Number((end - start).toFixed(2));
    start = end;
  }
  try {
    // Identical names in different folders exercise scope boundaries. Links
    // form 100 separate cycles so even the wraparound must stay in its folder.
    for (let batch = 0; batch < 100; batch++) {
      const dir = join(root, folder(batch));
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 100; i++) {
        const body =
          '# ' + folder(batch) + ' ' + number(i) + '\n\n[下一条](' + name((i + 1) % 100) + ')\n';
        writeFileSync(join(dir, name(i)), body, { flag: 'wx', mode: 0o600 });
      }
    }
    mark('create');
    const { notes, folders } = scanFiles(root);
    mark('scanFiles');
    const repeated = scanFiles(root);
    mark('repeatScanFiles');
    assert.equal(notes.length, 10000);
    assert.equal(folders.length, 110);
    assert.equal(new Set(notes).size, notes.length);
    assert.deepEqual(new Set(repeated.notes), new Set(notes));
    assert.deepEqual(new Set(repeated.folders), new Set(folders));
    mark('verifyScan');
    const tree = buildKnowledgeResourceTree(
      [
        ...folders.map((path) => ({ id: path, path, label: path, kind: 'directory' })),
        ...notes.map((path) => ({ id: path, path, label: path, kind: 'note' })),
      ],
      [],
    );
    assert.equal(tree.length, 10);
    const leaves = tree.flatMap((branch) => branch.children.flatMap((child) => child.children));
    assert.equal(leaves.length, notes.length);
    const entries = leaves.map(({ id }) => ({
      id,
      name: basename(id),
      path: id,
      type: 'note' as const,
    }));
    mark('resourceTree');
    const target = folder(99) + '/' + name(99);
    assert.equal(entries.at(-1)?.path, target);
    const global = filenameResults(entries, name(99));
    assert.equal(global.length, 20);
    const scoped = filenameResults(entries, name(99), folder(99));
    assert.deepEqual(
      scoped.map((r) => r.relativePath),
      [target],
    );
    mark('filenameSearch');

    // Use the actual cursor accumulator, supplying slices locally to exclude transport.
    const size = 128;
    let pages = 0,
      tail = 0;
    const pager = createPageWindow(async (cursor) => {
      pages++;
      const offset = Number(cursor ?? '0');
      const items = entries.slice(offset, offset + size);
      tail = items.length;
      return {
        items,
        nextCursor: offset + size < entries.length ? String(offset + size) : undefined,
      };
    });
    let page = await pager.read();
    assert.equal(page.items.length, size);
    while (page.nextCursor) page = await pager.read(true);
    assert.equal(pages, Math.ceil(entries.length / size));
    assert.equal(tail, 16);
    assert.deepEqual(
      page.items.map((e) => e.id),
      entries.map((e) => e.id),
    );
    mark('cursorPages');

    const points = collectMapNodes(entries, []);
    assert.equal(points.size, notes.length);
    mark('mapNodes');
    const links = entries.map<Link>(({ path, id }) => {
      const urls = references(readFileSync(join(root, path), 'utf8'));
      assert.equal(urls.length, 1);
      const to = 'note:' + localReference(path, urls[0]);
      assert(points.has(to));
      return { id, from: 'note:' + id, to, kind: '原文', relation: '引用' };
    });
    mark('readAndParseLinks');
    const { levels, links: nearby } = neighbourhood(links, 'note:' + target, 2);
    assert.equal(nearby.length, 4);
    assert.equal(levels.size, 5);
    for (const [file, level] of [
      [97, 2],
      [98, 1],
      [99, 0],
      [0, 1],
      [1, 2],
    ] as const)
      assert.equal(levels.get('note:' + folder(99) + '/' + name(file)), level);
    mark('twoHopNeighbourhood');
    return {
      files: notes.length,
      folders: folders.length,
      topLevel: tree.length,
      search: { globalLimit: global.length, scopedHits: scoped.length },
      pagination: { size, pages, lastPage: tail, rows: page.items.length },
      references: { total: links.length, twoHopNodes: levels.size, twoHopLinks: nearby.length },
      ms,
    };
  } finally {
    const current = lstatSync(root, { bigint: true });
    assert(current.isDirectory() && current.ino === identity.ino && current.dev === identity.dev);
    start = performance.now();
    rmSync(root, { recursive: true });
    assert(!existsSync(root));
    mark('cleanup');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await benchmark();
  // Linux records the current executable's high-water mark in /proc.
  const highWater = readFileSync('/proc/self/status', 'utf8').match(/^VmHWM:\s+(\d+)\s+kB$/m);
  assert(highWater);
  console.info(
    JSON.stringify(
      {
        ...result,
        peakRssMiB: Number((Number(highWater[1]) / 1024).toFixed(1)),
        cleaned: true,
        scope:
          'Linux, freshly written files, read-only scans, local page slices, no database, index or HTTP',
      },
      null,
      2,
    ),
  );
}

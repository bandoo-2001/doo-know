import Database from 'better-sqlite3';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createApp } from '../apps/server/app.js';
import { createFixture, loginFixtureOwner } from './support/fixture.js';
import { emptyWhiteboard } from '../shared/whiteboard.js';
import { diagramRendererVersions, renderPreparedDiagramDocument } from '../shared/diagram-primary.js';
import { sha256 } from '../packages/core/knowledge/operations.js';

it('automatically upgrades a legacy document_state and downloads the existing note', async () => {
  const f = await createFixture();
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    const headers = await loginFixtureOwner(f);
    const content = '# 原始资料\n\n已有内容\n';
    const created = await f.app.inject({
      method: 'POST', url: '/api/notes', headers,
      payload: { folderPath: '00-Inbox', fileName: '旧库.md', content },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json();
    await f.app.close();
    const database = join(f.dataRoot, 'app.sqlite');
    const legacy = new Database(database, { fileMustExist: true });
    const original = legacy.prepare('SELECT content_hash,source_revision FROM document_state WHERE note_id=?').get(id);
    expect(original).toBeDefined();
    legacy.exec('ALTER TABLE document_state DROP COLUMN document_type');
    legacy.close();

    app = await createApp(f.config);
    const upgraded = new Database(database, { readonly: true, fileMustExist: true });
    try {
      expect(upgraded.prepare('SELECT content_hash,source_revision,document_type FROM document_state WHERE note_id=?').get(id))
        .toEqual({ ...original as object, document_type: 'markdown' });
    } finally {
      upgraded.close();
    }
    const url = '/api/notes/' + id + '/download';
    const initial = await app.inject({ url, headers });
    expect(initial.statusCode, initial.body).toBe(202);
    const operationId = initial.json().operation.operationId;
    const operation = await vi.waitFor(async () => {
      const response = await app!.inject({ url: '/api/operations/' + operationId, headers });
      expect(response.statusCode, response.body).toBe(200);
      const operation = response.json();
      expect(operation.status, response.body).toBe('succeeded');
      return operation;
    });
    const downloaded = await app.inject({ url: url + '?snapshotId=' + operation.snapshotId, headers });
    expect(downloaded.statusCode, downloaded.body).toBe(200);
    expect(downloaded.body).toBe(content);
  } finally {
    await app?.close();
    await f.close();
  }
});

it('moves, trashes, restores and purges an ordinary file without overwriting another file', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const post = (url: string, payload: object) =>
      f.app.inject({ method: 'POST', url, headers, payload });
    const source = '00-Inbox/source.bin';
    const destination = '40-Resources/renamed.bin';
    const bytes = Buffer.from([0, 1, 255]);
    await mkdir(join(f.knowledgeRoot, '40-Resources'));
    await writeFile(join(f.knowledgeRoot, source), bytes);
    await writeFile(join(f.knowledgeRoot, destination), 'existing');
    const move = (name: string) => post('/api/library-files/move', { path: source, folder: '40-Resources', name });
    expect((await move('renamed.bin')).statusCode).toBe(409);
    expect(await readFile(join(f.knowledgeRoot, destination), 'utf8')).toBe('existing');
    const moved = await move('moved.bin');
    expect(moved.statusCode, moved.body).toBe(200);
    const path = moved.json().path;
    expect(await readFile(join(f.knowledgeRoot, path))).toEqual(bytes);
    await expect(readFile(join(f.knowledgeRoot, source))).rejects.toMatchObject({ code: 'ENOENT' });
    const trash = await post('/api/library-files/trash', { path });
    expect(trash.statusCode, trash.body).toBe(200);
    const { id } = trash.json();
    const list = async () => (await f.app.inject({ url: '/api/manage/trash', headers })).json();
    expect((await list()).items).toContainEqual(expect.objectContaining({ id, type: 'file', relativePath: path, available: true }));
    const restored = await post('/api/manage/trash/restore', { ids: [id], requestId: 'restore-library-file' });
    expect(restored.json().results).toEqual([{ id, ok: true, relativePath: path }]);
    expect(await readFile(join(f.knowledgeRoot, path))).toEqual(bytes);

    const again = (await post('/api/library-files/trash', { path })).json();
    const snapshot = await list();
    const purge = await post('/api/manage/trash/purge', {
      ids: [again.id], snapshotId: snapshot.snapshotId, requestId: 'purge-library-file', confirm: 'PERMANENTLY_DELETE',
    });
    expect(purge.json().results).toEqual([{ id: again.id, ok: true }]);
    expect((await list()).items).toEqual([]);
  } finally {
    await f.close();
  }
});

it('finds documents that link to a file before moving it', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    await writeFile(join(f.knowledgeRoot, '00-Inbox/资料.xlsx'), 'opaque data');
    const create = (fileName: string, content: string) => f.app.inject({
      method: 'POST', url: '/api/notes', headers, payload: { folderPath: '00-Inbox', fileName, content },
    });
    const linked = await create('引用.md', '# 引用\n\n[表格](资料.xlsx#第一节)');
    const apiLink = await create('另一篇.md', '# 另一篇\n\n[文件](/api/library-files/download?path=00-Inbox%2F%E8%B5%84%E6%96%99.xlsx)');
    await create('示例.md', '`[示例](资料.xlsx)`');
    const url = '/api/library-files/references?' + new URLSearchParams({ path: '00-Inbox/资料.xlsx' });
    expect((await f.app.inject({ url })).statusCode).toBe(401);
    const result = await f.app.inject({ url, headers });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual({
      incomplete: false,
      matches: expect.arrayContaining([
        { id: linked.json().id, title: '引用', relativePath: '00-Inbox/引用.md' },
        { id: apiLink.json().id, title: '另一篇', relativePath: '00-Inbox/另一篇.md' },
      ]),
    });
    expect(result.json().matches).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it('moves a file and updates relative, app and reference-style links in one operation', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const from = '00-Inbox/资料.xlsx';
    const to = '40-Resources/new.xlsx';
    const source = join(f.knowledgeRoot, from);
    const referrer = join(f.knowledgeRoot, '00-Inbox/引用.md');
    const initial = '# 引用\n\n[资料][a]\n\n[a]: 资料.xlsx#Sheet1\n\n' +
      '[直接](/api/library-files/download?path=00-Inbox%2F%E8%B5%84%E6%96%99.xlsx#Sheet2)\n\n' +
      '`[示例](资料.xlsx)`\n';
    await mkdir(join(f.knowledgeRoot, '40-Resources'));
    await writeFile(source, 'spreadsheet');
    await writeFile(referrer, initial);
    const move = (requestId: string) => f.app.inject({
      method: 'POST', url: '/api/library-files/move', headers,
      payload: { path: from, folder: '40-Resources', name: 'new.xlsx', updateReferences: true, requestId },
    });
    await writeFile(join(f.knowledgeRoot, to), 'existing');
    const collision = await move('collision');
    expect(collision.statusCode, collision.body).toBe(409);
    expect(await readFile(referrer, 'utf8')).toBe(initial);
    expect(await readFile(source, 'utf8')).toBe('spreadsheet');
    await (await import('node:fs/promises')).unlink(join(f.knowledgeRoot, to));

    const moved = await move('move-with-references');
    expect(moved.statusCode, moved.body).toBe(200);
    expect(await readFile(join(f.knowledgeRoot, to), 'utf8')).toBe('spreadsheet');
    const rewritten = await readFile(referrer, 'utf8');
    expect(rewritten).toContain('[a]: ../40-Resources/new.xlsx#Sheet1');
    expect(rewritten).toContain('/api/library-files/download?path=40-Resources%2Fnew.xlsx#Sheet2');
    expect(rewritten).toContain('`[示例](资料.xlsx)`');
    expect((await move('move-with-references')).json()).toEqual({ path: to });
  } finally {
    await f.close();
  }
});

it('honors the option for inbound note links while preserving stable note identities', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const create = (fileName: string, content: string) => f.app.inject({
      method: 'POST', url: '/api/notes', headers, payload: { folderPath: '00-Inbox', fileName, content },
    });
    const target = (await create('目标.md', '# 目标')).json();
    const referrer = join(f.knowledgeRoot, '00-Inbox/入口.md');
    await create('入口.md', '[路径](目标.md#部分)\n\n[稳定](/?note=' + target.id + ')');
    const move = (fileName: string, expectedModifiedAt: string, updateReferences: boolean) =>
      f.app.inject({
        method: 'POST', url: '/api/notes/' + target.id + '/move', headers,
        payload: { folderPath: '00-Inbox', fileName, expectedModifiedAt, requestId: fileName, updateReferences },
      });
    const updated = await move('目标2.md', target.modifiedAt, true);
    expect(updated.statusCode, updated.body).toBe(200);
    const text = await readFile(referrer, 'utf8');
    expect(text).toContain('[路径](%E7%9B%AE%E6%A0%872.md#部分)');
    expect(text).toContain('[稳定](/?note=' + target.id + ')');
    const skipped = await move('目标3.md', updated.json().modifiedAt, false);
    expect(skipped.statusCode, skipped.body).toBe(200);
    expect(await readFile(referrer, 'utf8')).toBe(text);
  } finally {
    await f.close();
  }
});

it('preserves cross-library destinations during a single note move and reports bad links by line', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    await mkdir(join(f.knowledgeRoot, '00-Inbox/Notes'));
    const move = async (fileName: string, content: string) => {
      const created = await f.app.inject({
        method: 'POST', url: '/api/notes', headers, payload: { folderPath: '00-Inbox', fileName, content },
      });
      expect(created.statusCode, created.body).toBe(201);
      const { id, modifiedAt } = created.json();
      return f.app.inject({
        method: 'POST', url: '/api/notes/' + id + '/move', headers,
        payload: {
          folderPath: '00-Inbox/Notes', fileName, expectedModifiedAt: modifiedAt,
          requestId: randomUUID(), updateReferences: false,
        },
      });
    };
    const moved = await move('跨库.md', '[另一个库](../../Other/手册.md#安装)');
    expect(moved.statusCode, moved.body).toBe(200);
    expect(await readFile(join(f.knowledgeRoot, '00-Inbox/Notes/跨库.md'), 'utf8'))
      .toBe('[另一个库](../../../Other/手册.md#安装)');
    const bad = '# 错误\n\n[检查](../../Other/bad%ZZ.md?secret=hidden)';
    const failed = await move('错误.md', bad);
    expect(failed.statusCode).toBe(409);
    expect(failed.json()).toMatchObject({
      code: 'UNSUPPORTED_REFERENCE',
      error: expect.stringContaining('「00-Inbox/错误.md」第 3 行'),
      reference: { sourcePath: '00-Inbox/错误.md', line: 3, reason: expect.stringContaining('百分号') },
    });
    expect(failed.body).not.toContain('hidden');
    expect(await readFile(join(f.knowledgeRoot, '00-Inbox/错误.md'), 'utf8')).toBe(bad);
  } finally {
    await f.close();
  }
});

it('prepares and commits a new whiteboard preview before moving its referenced ordinary file', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const post = (url: string, payload: object) => f.app.inject({ method: 'POST', url, headers, payload });
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7i8AAAAASUVORK5CYII=';
    const original = '00-Inbox/whiteboard-resource.xlsx';
    await writeFile(join(f.knowledgeRoot, original), 'original');
    const intent = (await post('/api/diagram-documents/intents', {
      path: '00-Inbox/board.md', type: 'whiteboard', requestId: randomUUID(),
    })).json();
    const source = JSON.stringify({
      ...emptyWhiteboard(),
      elements: [{ id: 'link', type: 'rectangle', link: '../whiteboard-resource.xlsx' }],
    });
    const response = await post('/api/diagram-documents/prepare', {
      target: { kind: 'creation', intentId: intent.id }, type: 'whiteboard',
      source, sourceHash: sha256(source), title: 'Board', renderer: diagramRendererVersions.whiteboard,
      config: {}, pngBase64: png, requestId: randomUUID(),
    });
    expect(response.statusCode, response.body).toBe(201);
    const prepared = response.json();
    const committed = await post('/api/diagram-documents/commit', {
      preparedId: prepared.id, markdown: renderPreparedDiagramDocument({ prepared, title: 'Board', source }),
      requestId: randomUUID(),
    });
    expect(committed.statusCode, committed.body).toBe(200);
    const payload = { path: original, folder: '00-Inbox', name: 'renamed.xlsx', updateReferences: true, requestId: randomUUID() };
    const pending = await post('/api/library-files/move', payload);
    expect(pending.statusCode, pending.body).toBe(409);
    expect(pending.json().code).toBe('DIAGRAM_PREVIEW_REQUIRED');
    expect(await readFile(join(f.knowledgeRoot, original), 'utf8')).toBe('original');
    const { snapshotId } = pending.json().documents[0];
    const snapshotUrl = '/api/diagram-operation-previews/' + snapshotId;
    const snapshot = (await f.app.inject({ url: snapshotUrl, headers })).json();
    expect(JSON.parse(snapshot.source).elements[0].link).toBe('../renamed.xlsx');
    const rendered = await post(snapshotUrl + '/prepare', {
      sourceHash: snapshot.sourceHash, pngBase64: png, requestId: randomUUID(),
    });
    expect(rendered.statusCode, rendered.body).toBe(200);
    const moved = await post('/api/library-files/move', payload);
    expect(moved.statusCode, moved.body).toBe(200);
    expect(await readFile(join(f.knowledgeRoot, moved.json().path), 'utf8')).toBe('original');
    const diagram = await f.app.inject({ url: '/api/notes/' + committed.json().id + '/diagram', headers });
    expect(diagram.statusCode, diagram.body).toBe(200);
    expect(diagram.json().preview.state).toBe('ready');
    expect(JSON.parse(diagram.json().source.content).elements[0].link).toBe('../renamed.xlsx');
  } finally {
    await f.close();
  }
});

it.each([true, false])('moves a complete folder and honors updateReferences=%s', async (updateReferences) => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const original = '00-Inbox/Source';
    const target = '40-Resources/Renamed';
    await mkdir(join(f.knowledgeRoot, original, 'nested'), { recursive: true });
    await mkdir(join(f.knowledgeRoot, '40-Resources'));
    await writeFile(join(f.knowledgeRoot, original, 'nested/表格.xlsx'), 'original bytes');
    const inside = '[表格](nested/表格.xlsx)\n\n[外部](../External.md)\n';
    await writeFile(join(f.knowledgeRoot, original, 'Inside.md'), inside);
    const outside = '[表格](Source/nested/表格.xlsx#Sheet1)\n\n[笔记](Source/Inside.md)\n\n' +
      '[直接](/api/library-files/download?path=00-Inbox%2FSource%2Fnested%2F%E8%A1%A8%E6%A0%BC.xlsx)\n';
    await writeFile(join(f.knowledgeRoot, '00-Inbox/External.md'), outside);
    const matches = await f.app.inject({
      url: '/api/library-files/references?' + new URLSearchParams({ path: original, subtree: '1' }), headers,
    });
    expect(matches.json().matches.map((item: { relativePath: string }) => item.relativePath))
      .toEqual(['00-Inbox/External.md', '00-Inbox/Source/Inside.md']);
    const context = await f.app.inject({
      url: '/api/organization/directory-move-context?' + new URLSearchParams({ path: original, parent: '40-Resources' }), headers,
    });
    expect(context.statusCode, context.body).toBe(200);
    const { source, libraryId, structureRevision, toDirectoryId } = context.json();
    const submitted = await f.app.inject({
      method: 'POST', url: '/api/organization/operations', headers,
      payload: { requestId: randomUUID(), libraryId, expectedStructureRevision: structureRevision, actions: [{
        type: 'move_directory', directoryId: source.id, toDirectoryId, name: 'Renamed',
        expectedSubtreeRevision: source.subtreeRevision, updateReferences,
      }] },
    });
    expect(submitted.statusCode, submitted.body).toBe(200);
    const operationUrl = '/api/organization/operations/' + submitted.json().operation.operationId;
    const settled = await vi.waitFor(async () => {
      const result = (await f.app.inject({ url: operationUrl, headers })).json();
      expect(result.status, JSON.stringify(result)).toBe('succeeded');
      return result;
    }, { timeout: 5000 });
    expect(settled.result.changes[0].to).toBe(target);
    expect(await readFile(join(f.knowledgeRoot, target, 'nested/表格.xlsx'), 'utf8')).toBe('original bytes');
    const movedNote = await readFile(join(f.knowledgeRoot, target, 'Inside.md'), 'utf8');
    expect(movedNote).toContain('[外部](../../00-Inbox/External.md)');
    expect(movedNote).toMatch(/\[表格\]\(nested\/.+\.xlsx\)/);
    const referrer = await readFile(join(f.knowledgeRoot, '00-Inbox/External.md'), 'utf8');
    if (updateReferences) {
      expect(referrer).toContain('../40-Resources/Renamed/Inside.md');
      expect(referrer).toContain('../40-Resources/Renamed/nested/%E8%A1%A8%E6%A0%BC.xlsx#Sheet1');
      expect(referrer).toContain('path=40-Resources%2FRenamed%2Fnested%2F');
    } else expect(referrer).toBe(outside);

    const undo = await f.app.inject({
      method: 'POST', url: operationUrl + '/undo', headers, payload: { requestId: randomUUID() },
    });
    expect(undo.statusCode, undo.body).toBe(200);
    const undoUrl = '/api/organization/operations/' + undo.json().operation.operationId;
    await vi.waitFor(async () => {
      const result = (await f.app.inject({ url: undoUrl, headers })).json();
      expect(result.status, JSON.stringify(result)).toBe('succeeded');
    }, { timeout: 5000 });
    expect(await readFile(join(f.knowledgeRoot, original, 'Inside.md'), 'utf8')).toBe(inside);
    expect(await readFile(join(f.knowledgeRoot, '00-Inbox/External.md'), 'utf8')).toBe(outside);
  } finally {
    await f.close();
  }
});

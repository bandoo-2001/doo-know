import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createToDooInterop,
  exportPortableJson,
  parseTickTickCsv,
  validatePortableJson,
} from '../packages/core/to-doo/interop.js';
import { TO_DOO_JSON_UPLOAD_CHUNK_BYTES, toDooEntitySchemas, type ToDooSnapshot } from '../shared/to-doo-contracts.js';
import { createToDooAssets } from '../packages/core/to-doo/assets.js';
import { openDatabase } from '../packages/core/db.js';
import { noteService } from '../packages/core/notes.js';
import { createToDooService } from '../packages/core/to-doo/service.js';
import { createToDooNetwork, type NetworkResponse } from '../packages/core/to-doo/network.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});
async function domain() {
  const root = await mkdtemp(join(tmpdir(), 'to-doo-interop-'));
  const config = {
    knowledgeRoot: join(root, 'knowledge'),
    dataRoot: join(root, 'data'),
    origin: 'http://localhost:3010',
    secret: 'test-only-secret',
  };
  await mkdir(config.knowledgeRoot);
  const db = openDatabase(config.dataRoot);
  const service = createToDooService(config, db, noteService(config, db));
  cleanups.push(async () => {
    service.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { config, db, service };
}

function snapshot(): ToDooSnapshot {
  const at = '2026-10-29T09:00:00.000Z';
  return {
    datasetId: 'dataset',
    version: 'v1',
    now: at,
    settings: toDooEntitySchemas.settings.parse({
      id: 'settings',
      revision: 's1',
      createdAt: at,
      updatedAt: at,
    }),
    lists: [],
    sections: [],
    tags: [],
    tasks: [],
    occurrences: [],
    exceptions: [],
    timeBlocks: [],
    outcomes: [],
    records: [],
    activities: [],
    focusTopics: [],
    focusSessions: [],
    habits: [],
    habitEntries: [],
    anniversaries: [],
    reminderEvents: [],
    views: [],
    templates: [],
    reviews: [],
    plans: [],
    calendarSources: [],
    calendarEvents: [],
    calendarFeeds: [],
    imports: [],
    operations: [],
    statistics: {
      scope: 'library',
      completed: 0,
      pending: 0,
      overdue: 0,
      focusMinutes: 0,
      habitAmount: 0,
      outcomes: 0,
      byList: {},
    },
    page: {
      kind: null,
      total: 0,
      limit: 200,
      nextCursor: null,
      truncated: false,
      counts: {},
      from: '2026-09-29',
      to: '2027-01-27',
    },
    warnings: [],
  } as ToDooSnapshot;
}
describe('portable JSON and TickTick mapping', () => {
  it('restores an exported checkpoint with five 10 MiB attachments through bounded JSON chunks', async () => {
    const source = await domain(), target = await domain();
    const assets = createToDooAssets(source.service, { knowledgeRoot: source.config.knowledgeRoot, db: source.db });
    const task = source.service.command({
      requestId: randomUUID(), action: 'create_task', payload: { title: 'Large portable task' },
    }).ids[0];
    const hashes = [];
    for (let i = 0; i < 5; i++) {
      const entity = source.service.getEntity('task', task) as ToDooSnapshot['tasks'][number];
      const saved = assets.upload({ taskId: task, name: `asset-${i}.txt`, mime: 'text/plain',
        bytes: Buffer.alloc(10 * 1024 * 1024, 65 + i), requestId: randomUUID(), expectedRevision: entity.revision });
      hashes.push(saved.snapshot.tasks.find(row => row.id === task)!.attachments.at(-1)!.hash);
    }
    const exporter = createToDooInterop(source.service, { db: source.db, dataRoot: source.config.dataRoot });
    const importer = createToDooInterop(target.service, { db: target.db, dataRoot: target.config.dataRoot });
    const content = Buffer.from(exporter.exportJson());
    expect(content.length).toBeGreaterThan(64 * 1024 * 1024);
    const upload = randomUUID();
    for (let offset = 0; offset < content.length; offset += TO_DOO_JSON_UPLOAD_CHUNK_BYTES) {
      const part = content.subarray(offset, offset + TO_DOO_JSON_UPLOAD_CHUNK_BYTES);
      expect(importer.stageJsonChunk('owner', upload, content.length, offset, part)).toEqual({ received: offset + part.length });
      if (!offset)
        expect(importer.stageJsonChunk('owner', upload, content.length, offset, part)).toEqual({ received: part.length });
    }
    expect(() => importer.previewJsonUpload('another-owner', upload, { encoding: 'utf-8' })).toThrow(/尚未完整/);
    const preview = importer.previewJsonUpload('owner', upload, { encoding: 'utf-8' });
    importer.applyImport({ previewId: preview.id, requestId: 'large-restore' });
    const restored = createToDooAssets(target.service, { knowledgeRoot: target.config.knowledgeRoot, db: target.db });
    expect(hashes.map(hash => restored.get(task, hash).bytes.length)).toEqual(Array(5).fill(10 * 1024 * 1024));
    expect(target.service.getReceipt('large-restore')).toBeTruthy();
  });

  it('keeps VTODO start and due separate and round-trips all plans as one task', async () => {
    const f = await domain(), g = await domain();
    const first = createToDooInterop(f.service, { db: f.db, dataRoot: f.config.dataRoot });
    const second = createToDooInterop(g.service, { db: g.db, dataRoot: g.config.dataRoot });
    const content = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:two-dates', 'DTSTAMP:20261029T120000Z',
      'SUMMARY:Plan then deliver', 'DTSTART:20261029T090000Z', 'DUE:20261030T170000Z',
      'STATUS:COMPLETED', 'COMPLETED:20261030T140000Z', 'END:VTODO', 'END:VCALENDAR', '',
    ].join('\r\n');
    const preview = first.previewImport({ format: 'ics', content, target: 'tasks', timeZone: 'UTC' });
    expect(preview.warnings).toEqual([]);
    first.applyImport({ previewId: preview.id, requestId: 'ics-with-start-and-due' });
    const state = f.service.snapshot({ all: true });
    expect(state.occurrences[0]).toMatchObject({ completedAt: '2026-10-30T14:00:00.000Z',
      due: { date: '2026-10-30', time: '17:00', timeZone: 'UTC' } });
    expect(state.timeBlocks[0]).toMatchObject({ start: { date: '2026-10-29', time: '09:00' }, durationMinutes: 30 });
    f.service.command({ requestId: randomUUID(), action: 'save_entity', payload: {
      kind: 'timeBlock', entity: { occurrenceId: state.occurrences[0].id, title: 'Review, then send',
        start: { date: '2026-10-29', time: '15:00', timeZone: 'UTC' }, durationMinutes: 45 },
    } });
    const exported = first.exportIcs({ mode: 'todos', from: '2026-10-28', to: '2026-10-31' });
    expect(exported.match(/BEGIN:VTODO/g)).toHaveLength(1);
    expect(exported).toContain('DTSTART:20261029T090000Z');
    expect(exported).toContain('DUE:20261030T170000Z');
    const roundtrip = second.previewImport({ format: 'ics', content: exported, target: 'tasks', timeZone: 'UTC' });
    const saved = second.applyImport({ previewId: roundtrip.id, requestId: 'ics-roundtrip' });
    const restored = g.service.snapshot({ all: true });
    expect(saved.ids.length).toBeGreaterThan(0);
    expect(restored.tasks).toHaveLength(1);
    expect(restored.occurrences[0].due).toEqual(state.occurrences[0].due);
    expect(restored.timeBlocks.map(block => [block.start.time, block.durationMinutes, block.title]))
      .toEqual([['09:00', 30, ''], ['15:00', 45, 'Review, then send']]);
  });

  it('projects newly visible recurring dates from the cached response after a restart and a 304', async () => {
    const f = await domain();
    let day = '2026-07-01', hasBody = true, conditionalHeader: string | undefined;
    const network = createToDooNetwork({
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      send: async (_target, options): Promise<NetworkResponse> => {
        conditionalHeader = options.headers?.['if-none-match'];
        return hasBody ? {
          status: 200, headers: { etag: '"recurring-fixture"' }, body: Buffer.from([
            'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:daily', 'DTSTART:20260701T090000Z',
            'RRULE:FREQ=DAILY', 'SUMMARY:Daily external calendar', 'END:VEVENT', 'END:VCALENDAR', '',
          ].join('\r\n')),
        } : { status: 304, headers: {}, body: Buffer.alloc(0) };
      },
    });
    const options = { db: f.db, dataRoot: f.config.dataRoot, network, now: () => new Date(day + 'T12:00:00Z') };
    const original = createToDooInterop(f.service, options);
    const { sourceId } = await original.connectCalendar({ name: 'External daily', url: 'https://calendar.example/feed' });
    await original.close();
    const reopened = createToDooInterop(f.service, options);
    hasBody = false;
    day = '2026-10-01';
    expect(await reopened.refreshCalendar(sourceId)).toMatchObject({ unchanged: true });
    expect(conditionalHeader).toBe('"recurring-fixture"');
    expect(f.service.snapshot({ kind: 'calendarEvent', from: day, to: day }).calendarEvents
      .find(event => !event.seriesMaster)).toMatchObject({ title: 'Daily external calendar', start: { date: day } });
    const version = f.service.getVersion!();
    await reopened.refreshCalendar(sourceId);
    expect(f.service.getVersion!()).toBe(version);
    expect(conditionalHeader).toBe('"recurring-fixture"');
    await reopened.close();
  });
  it.each(['empty destination', 'same dataset'] as const)(
    'copies list parents into their new hierarchy in an %s',
    async (destination) => {
      const source = await domain();
      const target = destination === 'same dataset' ? source : await domain();
      const command = (action: string, payload: unknown) =>
        source.service.command({ requestId: randomUUID(), action, payload });
      for (const entity of [
        { id: 'folder', name: 'Work folder', icon: 'folder' },
        { id: 'goal', name: 'Learning goal', kind: 'goal', parentId: 'folder', icon: '📚' },
        { id: 'reading', name: 'Reading list', parentId: 'goal', icon: 'dot', color: '#4566c6' },
      ])
        command('save_entity', { kind: 'list', entity });
      command('create_task', { id: 'reading-task', title: 'Read one chapter', listId: 'reading' });
      const original = source.service.snapshot({ all: true });
      const exporter = createToDooInterop(source.service, {
        db: source.db,
        dataRoot: source.config.dataRoot,
      });
      const importer = createToDooInterop(target.service, {
        db: target.db,
        dataRoot: target.config.dataRoot,
      });
      try {
        const preview = importer.previewImport({
          format: 'json',
          content: exporter.exportJson(),
          mergeMode: 'copy',
        });
        const result = importer.applyImport({
          previewId: preview.id,
          requestId: 'copy-list-hierarchy',
        });
        expect(
          importer.applyImport({ previewId: preview.id, requestId: 'copy-list-hierarchy' })
            .transactionId,
        ).toBe(result.transactionId);
        const after = target.service.snapshot({ all: true });
        expect(after.lists).toHaveLength(destination === 'same dataset' ? 6 : 3);
        const copied = after.lists.filter(
          (list) => !original.lists.some((sourceList) => sourceList.id === list.id),
        );
        expect(copied).toHaveLength(3);
        const folder = copied.find((list) => list.name === 'Work folder')!;
        const goal = copied.find((list) => list.name === 'Learning goal')!;
        const reading = copied.find((list) => list.name === 'Reading list')!;
        expect(folder).toMatchObject({ parentId: null, icon: 'folder' });
        expect(goal).toMatchObject({ parentId: folder.id, icon: '📚', kind: 'goal' });
        expect(reading).toMatchObject({ parentId: goal.id, icon: 'dot', color: '#4566c6' });
        expect(after.tasks.find((task) => task.id !== 'reading-task')).toMatchObject({
          listId: reading.id,
        });
        if (destination === 'same dataset')
          for (const list of original.lists)
            expect(target.service.getEntity('list', list.id)).toEqual(list);
      } finally {
        await exporter.close();
        await importer.close();
      }
    },
  );
  it('orders a child-first list package before applying real bounded batches over 500 entries', async () => {
    const target = await domain();
    const data = snapshot();
    for (let index = 0; index < 501; index++)
      data.lists.push(
        toDooEntitySchemas.list.parse({
          id: 'child-' + index,
          name: 'Child ' + index,
          parentId: 'root-folder',
          icon: 'dot',
          revision: 'revision-' + index,
          createdAt: data.now,
          updatedAt: data.now,
        }),
      );
    // The parent deliberately arrives after the first batch's worth of children.
    data.lists.push(
      toDooEntitySchemas.list.parse({
        id: 'root-folder',
        name: 'Root folder',
        icon: 'folder',
        revision: 'root-revision',
        createdAt: data.now,
        updatedAt: data.now,
      }),
    );
    const importer = createToDooInterop(target.service, {
      db: target.db,
      dataRoot: target.config.dataRoot,
    });
    try {
      const preview = importer.previewImport({
        format: 'json',
        content: exportPortableJson(data),
        mergeMode: 'copy',
      });
      expect(preview.batchSize).toBe(500);
      expect(preview.batchCount).toBe(2);
      expect(
        importer.applyImport({ previewId: preview.id, requestId: 'copy-list-batches' }),
      ).toMatchObject({ status: 'queued', completed: 0 });
      await importer.processImportJobs();
      expect(importer.importStatus(preview.id)).toMatchObject({
        status: 'completed',
        completed: preview.items.length,
        error: null,
      });
      const after = target.service.snapshot({ all: true });
      expect(after.lists).toHaveLength(502);
      const parent = after.lists.find((list) => list.name === 'Root folder')!;
      expect(parent.id).not.toBe('root-folder');
      expect(
        after.lists
          .filter((list) => list.id !== parent.id)
          .every((list) => list.parentId === parent.id),
      ).toBe(true);
      const batches = target.service
        .exportCheckpoint()
        .receipts.filter((receipt) => receipt.requestId.startsWith('import_batch_'));
      expect(batches).toHaveLength(2);
      expect(batches.every((receipt) => receipt.changed.length <= 500)).toBe(true);
      expect(batches[0].changed).toContainEqual(
        expect.objectContaining({ kind: 'list', id: parent.id }),
      );
    } finally {
      await importer.close();
    }
  });
  it.each(['checkpoint', 'legacy', 'batched checkpoint'] as const)(
    'interrupts a running focus on %s JSON import while preserving measured time and receipts',
    async (format) => {
      const source = await domain(),
        destination = await domain();
      const command = (action: string, payload: unknown) =>
        source.service.command({ requestId: randomUUID(), action, payload });
      const finishedId = command('start_focus', {
        mode: 'stopwatch',
        at: '2026-10-01T08:00:00.000Z',
      }).ids[0];
      command('control_focus', {
        id: finishedId,
        expectedRevision: source.service.getEntity('focusSession', finishedId)!.revision,
        operation: 'finish',
        at: '2026-10-01T08:07:00.000Z',
        note: 'Completed work',
      });
      const start = {
        requestId: randomUUID(),
        action: 'start_focus',
        payload: { mode: 'stopwatch', at: '2026-10-01T09:00:00.000Z' },
      };
      const id = source.service.command(start).ids[0];
      command('control_focus', {
        id,
        expectedRevision: source.service.getEntity('focusSession', id)!.revision,
        operation: 'pause',
        at: '2026-10-01T09:12:00.000Z',
      });
      command('control_focus', {
        id,
        expectedRevision: source.service.getEntity('focusSession', id)!.revision,
        operation: 'resume',
        at: '2026-10-01T09:20:00.000Z',
      });
      const original = source.service.exportCheckpoint();
      const exporter = createToDooInterop(source.service, {
        db: source.db,
        dataRoot: source.config.dataRoot,
      });
      const importer = createToDooInterop(destination.service, {
        db: destination.db,
        dataRoot: destination.config.dataRoot,
        ...(format === 'batched checkpoint' ? { importBatchSize: 1 } : {}),
      });
      try {
        const content =
          format === 'legacy'
            ? exportPortableJson(source.service.snapshot({ all: true }), {
                transactions: original.transactions,
              })
            : exporter.exportJson();
        const preview = importer.previewImport({ format: 'json', content });
        const applied = importer.applyImport({ previewId: preview.id, requestId: 'restore-focus' });
        await importer.processImportJobs();
        expect(destination.service.getEntity('focusSession', id)).toMatchObject({
          status: 'interrupted',
          segments: [
            { start: '2026-10-01T09:00:00.000Z', end: '2026-10-01T09:12:00.000Z' },
            { start: '2026-10-01T09:20:00.000Z', end: '2026-10-01T09:20:00.000Z' },
          ],
        });
        expect(destination.service.getEntity('focusSession', finishedId)).toMatchObject({
          status: 'finished',
          segments: [{ start: '2026-10-01T08:00:00.000Z', end: '2026-10-01T08:07:00.000Z' }],
        });
        expect(destination.service.snapshot({ all: true }).statistics.focusMinutes).toBe(19);
        expect(preview.changes.find((entry) => entry.id === id)?.after.status).toBe('interrupted');
        const revision = destination.service.getEntity('focusSession', id)!.revision;
        if (format !== 'legacy') {
          expect(destination.service.command(start).replayed).toBe(true);
          expect(destination.service.getEntity('focusSession', id)!.revision).toBe(revision);
          const restored = destination.service.exportCheckpoint();
          const importTransaction = restored.transactions.find(
            (tx: any) => tx.importedTransactions?.length,
          ) as any;
          expect(importTransaction.importedTransactions).toEqual(original.transactions);
          for (const receipt of original.receipts)
            expect(destination.service.getReceipt(receipt.requestId)).toEqual(receipt);
        }
        const repeated = importer.applyImport({
          previewId: preview.id,
          requestId: 'restore-focus',
        });
        if (format === 'batched checkpoint') {
          expect(importer.importStatus(preview.id).status).toBe('completed');
          expect(repeated.transactionId).toBe(
            importer.importStatus(preview.id).result.transactionId,
          );
        } else expect(repeated.transactionId).toBe(applied.transactionId);
        expect(destination.service.getEntity('focusSession', id)!.revision).toBe(revision);
        expect(() =>
          destination.service.command({
            requestId: randomUUID(),
            action: 'start_focus',
            payload: { mode: 'stopwatch' },
          }),
        ).not.toThrow();
      } finally {
        await importer.close();
        await exporter.close();
      }
    },
  );

  it('round-trips versioned entities, tombstones and transaction receipts with an integrity inventory', () => {
    const state = snapshot();
    state.tasks.push(
      toDooEntitySchemas.task.parse({
        id: 'task-a',
        revision: 'r1',
        createdAt: state.now,
        updatedAt: state.now,
        deletedAt: state.now,
        title: 'Deleted task',
      }),
    );
    const receipt = { id: 'tx-1', requestId: 'r-1', members: [{ id: 'task-a' }] };
    const content = exportPortableJson(state, { transactions: [receipt] });
    const imported = validatePortableJson(content);
    expect(imported.entities.find((item) => item.kind === 'task')?.entity.deletedAt).toBe(
      state.now,
    );
    expect(imported.transactions).toEqual([receipt]);
    const altered = JSON.parse(content);
    altered.entities[0].entity.timeZone = 'Asia/Shanghai';
    expect(() => validatePortableJson(JSON.stringify(altered))).toThrow(/hash|integrity/i);
    const missing = JSON.parse(content);
    missing.entities.pop();
    expect(() => validatePortableJson(JSON.stringify(missing))).toThrow(
      /inventory|integrity|hash/i,
    );
  });
  it('maps quoted/multiline CSV fields and preserves unknown columns without guessing dates', () => {
    const result = parseTickTickCsv(
      '"Task ID","List Name","Title","Content","Due Date","Status","Mystery"\r\n"42","Work","Design, review","First\nSecond","2026-10-30","2","retained"\r\n',
      { timeZone: 'Asia/Shanghai' },
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      sourceKey: '42',
      title: 'Design, review',
      description: 'First\nSecond',
      listName: 'Work',
      status: 'done',
      due: { date: '2026-10-30', time: null, timeZone: 'Asia/Shanghai' },
      unknown: { Mystery: 'retained' },
    });
    const uncertain = parseTickTickCsv('Title,Due Date\nTask,next banana', { timeZone: 'UTC' });
    expect(uncertain.items[0].due).toBeNull();
    expect(uncertain.warnings.join(' ')).toMatch(/date|日期/i);
  });
  it('rejects malformed CSV and unknown JSON protocol versions', () => {
    expect(() =>
      parseTickTickCsv('Title,Content\nTask,"unterminated', { timeZone: 'UTC' }),
    ).toThrow(/CSV/);
    const value = JSON.parse(exportPortableJson(snapshot()));
    value.version = 99;
    expect(() => validatePortableJson(JSON.stringify(value))).toThrow(/version/i);
  });
  it('imports a full checkpoint and preserves the original request receipt', async () => {
    const source = await domain(),
      destination = await domain();
    const request = {
      requestId: randomUUID(),
      action: 'create_task',
      payload: { title: 'Portable receipt' },
    };
    source.service.command(request);
    const exporter = createToDooInterop(source.service, {
      db: source.db,
      dataRoot: source.config.dataRoot,
    });
    const importer = createToDooInterop(destination.service, {
      db: destination.db,
      dataRoot: destination.config.dataRoot,
    });
    const preview = importer.previewImport({ format: 'json', content: exporter.exportJson() });
    importer.applyImport({ previewId: preview.id, requestId: 'full-import' });
    expect(destination.service.command(request).replayed).toBe(true);
    expect(destination.service.snapshot({ all: true }).tasks).toHaveLength(1);
  });
  it('deduplicates a repeated CSV import and a retried apply after domain persistence', async () => {
    const f = await domain();
    const interop = createToDooInterop(f.service, { db: f.db, dataRoot: f.config.dataRoot });
    const input = {
      format: 'csv' as const,
      content: 'Task ID,List Name,Title,Status\n42,Work,One task,2',
      timeZone: 'UTC',
    };
    const preview = interop.previewImport(input);
    const result = interop.applyImport({ previewId: preview.id, requestId: 'csv-apply' });
    expect(
      interop.applyImport({ previewId: preview.id, requestId: 'csv-apply' }).transactionId,
    ).toBe(result.transactionId);
    expect(f.service.snapshot({ all: true }).tasks).toHaveLength(1);
    expect(f.service.snapshot({ all: true }).occurrences).toHaveLength(1);
    const repeat = interop.previewImport(input);
    expect(repeat.duplicates).toBeGreaterThan(0);
    interop.applyImport({ previewId: repeat.id, requestId: 'csv-again' });
    expect(f.service.snapshot({ all: true }).tasks).toHaveLength(1);
  });
  it('retains external snapshots on failed refresh and revokes independent private-feed tokens', async () => {
    const f = await domain();
    let failed = false;
    const network = createToDooNetwork({
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      send: async () => ({
        status: failed ? 500 : 200,
        headers: {},
        body: Buffer.from(
          'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:event-one\r\nDTSTART:20261029T090000Z\r\nSUMMARY:Meeting\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
        ),
      }),
    });
    const interop = createToDooInterop(f.service, {
      db: f.db,
      dataRoot: f.config.dataRoot,
      network,
      now: () => new Date('2026-10-29T12:00:00Z'),
    });
    const connection = await interop.connectCalendar({
      name: 'Remote',
      url: 'https://calendar.example/private-token',
    });
    failed = true;
    await expect(interop.refreshCalendar(connection.sourceId)).rejects.toThrow(/retained/);
    expect(
      f.service.snapshot({ all: true }).calendarEvents.filter((e) => !e.deletedAt),
    ).toHaveLength(1);
    const feed = interop.createFeed({ name: 'Private' });
    expect(interop.readFeed(feed.token)).toContain('Meeting');
    interop.revokeFeed(feed.id);
    expect(() => interop.readFeed(feed.token)).toThrow(/not found/);
    expect(JSON.stringify(interop.connections())).not.toContain('private-token');
    expect(interop.exportJson()).not.toContain('https://calendar.example');
  });
  it('stores an external recurring master and independently addressed visible occurrences', async () => {
    const f = await domain();
    const content =
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:weekly\r\nDTSTART:20261029T090000Z\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nSUMMARY:Weekly\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
    const interop = createToDooInterop(f.service, {
      db: f.db,
      dataRoot: f.config.dataRoot,
      now: () => new Date('2026-10-29T00:00:00Z'),
    });
    const preview = interop.previewImport({ format: 'ics', content, timeZone: 'UTC' });
    interop.applyImport({ previewId: preview.id, requestId: 'repeat-ics' });
    const events = f.service.snapshot({ all: true }).calendarEvents;
    expect(events.filter((e) => e.seriesMaster)).toHaveLength(1);
    expect(events.filter((e) => !e.seriesMaster)).toHaveLength(3);
    expect(new Set(events.map((e) => e.id)).size).toBe(4);
    expect(interop.exportIcs().match(/BEGIN:VEVENT/g) ?? []).toHaveLength(3);
  });
  it('pauses local calendar polling without deleting its snapshots', async () => {
    const f = await domain();
    let fetched = 0;
    const network = createToDooNetwork({
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      send: async () => {
        fetched++;
        return {
          status: 200,
          headers: {},
          body: Buffer.from('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'),
        };
      },
    });
    const interop = createToDooInterop(f.service, {
      db: f.db,
      dataRoot: f.config.dataRoot,
      network,
    });
    const { sourceId } = await interop.connectCalendar({
      name: 'Paused calendar',
      url: 'https://calendar.example/feed',
    });
    interop.pauseCalendar(sourceId, true);
    await interop.refreshConnectedCalendars();
    expect(fetched).toBe(1);
    expect(interop.connections()[0]).toMatchObject({ status: 'paused' });
    interop.pauseCalendar(sourceId, false);
    await interop.refreshConnectedCalendars();
    expect(fetched).toBe(2);
    interop.close();
  });
  it('maps a supported ICS series to a task with original-period occurrence identities', async () => {
    const f = await domain();
    const interop = createToDooInterop(f.service, {
      db: f.db,
      dataRoot: f.config.dataRoot,
      now: () => new Date('2026-10-29T00:00:00Z'),
    });
    const content =
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:task-repeat\r\nDTSTART:20261029T090000Z\r\nRRULE:FREQ=WEEKLY;COUNT=3;BYDAY=TH\r\nEXDATE:20261105T090000Z\r\nSUMMARY:Practice\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:task-repeat\r\nRECURRENCE-ID:20261112T090000Z\r\nDTSTART:20261112T110000Z\r\nSUMMARY:Moved practice\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
    const preview = interop.previewImport({
      format: 'ics',
      target: 'tasks',
      content,
      timeZone: 'UTC',
    });
    interop.applyImport({ previewId: preview.id, requestId: 'tasks-series' });
    const state = f.service.snapshot({ all: true });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].recurrence).toMatchObject({
      frequency: 'weekly',
      weekdays: [4],
      shortMonth: 'skip',
      excludedDates: ['2026-11-05'],
    });
    expect(state.occurrences).toHaveLength(2);
    expect(state.occurrences.find((o) => o.due?.date === '2026-11-12')?.due?.time).toBe('11:00');
    expect(state.occurrences.find((o) => o.due?.date === '2026-11-12')?.cycleKey).toContain(
      '2026-11-12',
    );
  });
  it('recovers an apply whose portable commit succeeded before its local receipt was saved', async () => {
    const f = await domain();
    const interop = createToDooInterop(f.service, { db: f.db, dataRoot: f.config.dataRoot });
    const preview = interop.previewImport({
      format: 'csv',
      content: 'Task ID,Title\n42,Recover',
      timeZone: 'UTC',
    });
    const first = interop.applyImport({ previewId: preview.id, requestId: 'crash-gap' });
    f.db
      .prepare('UPDATE to_doo_import_previews SET applied_result=NULL WHERE id=?')
      .run(preview.id);
    const replay = interop.applyImport({ previewId: preview.id, requestId: 'crash-gap' });
    expect(replay.transactionId).toBe(first.transactionId);
    expect(f.service.snapshot({ all: true }).tasks).toHaveLength(1);
  });
  it('persists large-import progress and honors cancellation between explicit batches', async () => {
    const f = await domain();
    const interop = createToDooInterop(f.service, {
      db: f.db,
      dataRoot: f.config.dataRoot,
      importBatchSize: 4,
    });
    const preview = interop.previewImport({
      format: 'csv',
      content: 'Task ID,Title\n1,One\n2,Two\n3,Three',
      timeZone: 'UTC',
    });
    const queued = interop.applyImport({ previewId: preview.id, requestId: 'batched-import' });
    expect(queued).toMatchObject({ jobId: preview.id, status: 'queued' });
    interop.cancelImport(preview.id);
    await interop.processImportJobs();
    expect(f.service.snapshot({ all: true }).tasks).toHaveLength(0);
    expect(interop.importStatus(preview.id)).toMatchObject({ status: 'cancelled', completed: 0 });
    interop.resumeImport(preview.id);
    await interop.processImportJobs();
    expect(interop.importStatus(preview.id)).toMatchObject({
      status: 'completed',
      completed: preview.items.length,
    });
    expect(f.service.snapshot({ all: true }).tasks).toHaveLength(3);
    await interop.close();
  });
  it('maps an explicit CSV recurrence and rejects colliding source identities', async () => {
    const f = await domain();
    const interop = createToDooInterop(f.service, {
      db: f.db,
      dataRoot: f.config.dataRoot,
      now: () => new Date('2026-10-29T00:00:00Z'),
    });
    const preview = interop.previewImport({
      format: 'csv',
      content: 'Task ID,Title,Due Date,Repeat\n42,Daily practice,2026-10-29,FREQ=DAILY;COUNT=3',
      timeZone: 'UTC',
    });
    interop.applyImport({ previewId: preview.id, requestId: 'csv-repeat' });
    expect(f.service.snapshot({ all: true }).tasks[0].recurrence?.frequency).toBe('daily');
    expect(f.service.snapshot({ all: true }).occurrences).toHaveLength(3);
    expect(() =>
      interop.previewImport({
        format: 'csv',
        content: 'Task ID,Title\n99,First\n99,Different',
        timeZone: 'UTC',
      }),
    ).toThrow(/duplicate|identity/i);
  });
  it('previews a stable-ID update with field differences and refuses a stale confirmation', async () => {
    const f = await domain(),
      interop = createToDooInterop(f.service, { db: f.db, dataRoot: f.config.dataRoot });
    const original = interop.previewImport({
      format: 'csv',
      content: 'Task ID,Title\n42,Original',
      timeZone: 'UTC',
    });
    interop.applyImport({ previewId: original.id, requestId: 'update-original' });
    const before = f.service.snapshot({ all: true }).tasks[0];
    const input = {
      format: 'csv' as const,
      content: 'Task ID,Title\n42,Imported change',
      timeZone: 'UTC',
      mergeMode: 'update' as const,
    };
    const preview = interop.previewImport(input);
    expect(preview.changes.find((change) => change.kind === 'task')).toMatchObject({
      id: before.id,
      expectedRevision: before.revision,
      diff: [{ field: 'title', before: 'Original', after: 'Imported change' }],
    });
    f.service.command({
      requestId: 'manual-between-preview',
      action: 'update_task',
      payload: { id: before.id, expectedRevision: before.revision, patch: { title: 'User edit' } },
    });
    expect(() => interop.applyImport({ previewId: preview.id, requestId: 'stale-update' })).toThrow(
      /stale|变化/i,
    );
    expect(f.service.snapshot({ all: true }).tasks[0].title).toBe('User edit');
    const refreshed = interop.previewImport(input);
    interop.applyImport({ previewId: refreshed.id, requestId: 'confirmed-update' });
    expect(f.service.snapshot({ all: true }).tasks).toHaveLength(1);
    expect(f.service.snapshot({ all: true }).tasks[0].title).toBe('Imported change');
  });
  it('copies a source under a preview-stable job identity and does not guess updates without external IDs', async () => {
    const f = await domain(),
      interop = createToDooInterop(f.service, { db: f.db, dataRoot: f.config.dataRoot });
    const input = {
      format: 'csv' as const,
      content: 'Title,Content\nSame title,Original',
      timeZone: 'UTC',
    };
    const first = interop.previewImport(input);
    interop.applyImport({ previewId: first.id, requestId: 'copy-original' });
    const uncertain = interop.previewImport({
      ...input,
      content: 'Title,Content\nSame title,Changed',
      mergeMode: 'update',
    });
    expect(uncertain.warnings.join(' ')).toMatch(/stable|external|identity/i);
    expect(uncertain.items.filter((item) => item.kind === 'task')).toHaveLength(0);
    const copy = interop.previewImport({ ...input, mergeMode: 'copy' });
    expect(copy.copyJobId).toBeTruthy();
    const result = interop.applyImport({ previewId: copy.id, requestId: 'copy-confirm' });
    expect(
      interop.applyImport({ previewId: copy.id, requestId: 'copy-confirm' }).transactionId,
    ).toBe(result.transactionId);
    expect(f.service.snapshot({ all: true }).tasks).toHaveLength(2);
    expect(
      new Set(f.service.snapshot({ all: true }).occurrences.map((item) => item.taskId)).size,
    ).toBe(2);
  });
  it('copies full JSON relationships without importing original request receipts into the copies', async () => {
    const f = await domain(),
      g = await domain();
    const task = f.service.command({
      requestId: 'json-copy-original',
      action: 'create_task',
      payload: { title: 'Parent' },
    }).ids[0];
    f.service.command({
      requestId: 'json-copy-child',
      action: 'create_task',
      payload: { title: 'Child', parentTaskId: task },
    });
    const source = createToDooInterop(f.service, { db: f.db, dataRoot: f.config.dataRoot }),
      target = createToDooInterop(g.service, { db: g.db, dataRoot: g.config.dataRoot });
    const preview = target.previewImport({
      format: 'json',
      content: source.exportJson(),
      mergeMode: 'copy',
    });
    target.applyImport({ previewId: preview.id, requestId: 'json-copy-confirm' });
    const state = g.service.snapshot({ all: true });
    expect(state.tasks).toHaveLength(2);
    const parent = state.tasks.find((t) => t.title === 'Parent')!;
    expect(parent.id).not.toBe(task);
    expect(state.tasks.find((t) => t.title === 'Child')?.parentTaskId).toBe(parent.id);
    expect(state.occurrences.every((o) => state.tasks.some((t) => t.id === o.taskId))).toBe(true);
    expect(g.service.getReceipt('json-copy-original')).toBeUndefined();
    g.service.command({
      requestId: 'copy-re-materialize',
      action: 'materialize_occurrences',
      payload: { taskId: parent.id, from: '2026-10-29', to: '2026-10-29' },
    });
    expect(g.service.snapshot({ all: true }).occurrences).toHaveLength(2);
  });
  it('applies an explicit full-JSON update and matches ICS updates only by source and UID', async () => {
    const f = await domain(),
      g = await domain(),
      source = createToDooInterop(f.service, { db: f.db, dataRoot: f.config.dataRoot }),
      target = createToDooInterop(g.service, { db: g.db, dataRoot: g.config.dataRoot });
    const created = f.service.command({
      requestId: 'json-update-original',
      action: 'create_task',
      payload: { title: 'Before' },
    });
    const first = target.previewImport({ format: 'json', content: source.exportJson() });
    target.applyImport({ previewId: first.id, requestId: 'json-initial' });
    const original = f.service.snapshot({ all: true }).tasks[0];
    f.service.command({
      requestId: 'json-update-new',
      action: 'update_task',
      payload: { id: original.id, expectedRevision: original.revision, patch: { title: 'After' } },
    });
    const updated = target.previewImport({
      format: 'json',
      content: source.exportJson(),
      mergeMode: 'update',
    });
    expect(updated.changes.find((change) => change.kind === 'task')?.diff).toContainEqual({
      field: 'title',
      before: 'Before',
      after: 'After',
    });
    target.applyImport({ previewId: updated.id, requestId: 'json-update-confirm' });
    expect(g.service.snapshot({ all: true }).tasks).toHaveLength(1);
    expect(g.service.getEntity('task', created.ids[0])).toMatchObject({ title: 'After' });
    const calendar = (title: string, time: string) =>
      `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:stable-uid\r\nDTSTART:20261029T${time}0000Z\r\nSUMMARY:${title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    const initial = target.previewImport({
      format: 'ics',
      sourceId: 'stable-source',
      content: calendar('First event', '09'),
      timeZone: 'UTC',
    });
    target.applyImport({ previewId: initial.id, requestId: 'ics-first' });
    const event = g.service.snapshot({ all: true }).calendarEvents[0];
    const next = target.previewImport({
      format: 'ics',
      sourceId: 'stable-source',
      content: calendar('Changed event', '11'),
      timeZone: 'UTC',
      mergeMode: 'update',
    });
    expect(next.changes.find((change) => change.kind === 'calendarEvent')).toMatchObject({
      id: event.id,
      expectedRevision: event.revision,
    });
    target.applyImport({ previewId: next.id, requestId: 'ics-update' });
    expect(g.service.snapshot({ all: true }).calendarEvents).toHaveLength(1);
    expect(g.service.snapshot({ all: true }).calendarEvents[0].start.time).toBe('11:00');
  });
});

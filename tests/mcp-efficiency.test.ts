import { expect, it, vi } from 'vitest';
import { createOperations } from '../apps/server/mcp/operations.js';
import { hostClient } from '../apps/server/mcp/service.js';
import { catalogFor, toolPage } from '../apps/server/mcp/catalog.js';
import { makeAgentInstructions } from '../apps/server/mcp/agent-guidance.js';
import { budgets, mcpResult } from '../apps/server/mcp/budgets.js';
import type { IntegrationServices } from '../packages/core/integration-ports.js';
import type { McpToolProfile } from '../shared/feature-config.js';
import { resourceScopes } from '../shared/authorization-scopes.js';

const principal = {
  id: 'owner',
  clientId: 'reader',
  scopes: ['knowledge:read'],
  allowedPrefixes: ['00-Inbox'],
};
function registryWith(knowledge: unknown = {}) {
  const services = { knowledge } as IntegrationServices;
  return createOperations(
    { objectIdSecret: 'fixture-only-for-local-tool-pagination' },
    hostClient(
      () => services,
      () => ({}),
    ),
  );
}
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

it('keeps the core discovery frame bounded even at full scope and filters both required scopes', () => {
  const { operations } = registryWith();
  const read = (profile: McpToolProfile, scopes = principal.scopes) => {
    const catalog = catalogFor(operations, { ...principal, scopes }, profile);
    const names: string[] = [];
    let cursor: string | undefined,
      total = 0,
      pages = 0;
    do {
      const page = toolPage(catalog, cursor);
      expect(bytes({ jsonrpc: '2.0', id: '\0'.repeat(128), result: page })).toBeLessThanOrEqual(
        budgets.response,
      );
      total += bytes(page);
      pages++;
      for (const tool of page.tools) {
        expect(tool.inputSchema.type).toBe('object');
        expect(!!tool.outputSchema).toBe(profile !== 'core');
        names.push(tool.name);
      }
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(names).size).toBe(names.length);
    return { names, pages, total };
  };
  const full = read('full');
  expect(full.names).toEqual(operations.map((op) => op.name));
  const core = read('core');
  expect(core.pages).toBe(1);
  expect(core.total).toBeLessThan(full.total * 0.1);
  expect(core.names).toEqual(
    expect.arrayContaining([
      'search',
      'fetch',
      'get_mcp_context',
      'list_notes',
      'search_notes',
      'read_note',
      'operation_status',
    ]),
  );
  expect(core.names).not.toContain('create_note');
  expect(read('core', resourceScopes).pages).toBe(1);
  const granted = read('granted');
  expect(granted.total).toBeLessThan(full.total);
  expect(granted.names).not.toContain('create_note');
  expect(granted.names).toContain('list_note_revisions');
  expect(read('granted', ['blog:read']).names).not.toContain('list_blog_posts');
  expect(read('granted', ['knowledge:read', 'blog:read']).names).toContain('list_blog_posts');
  expect(read('core', ['to-doo:read', 'to-doo:write']).names).toContain('set_to_doo_status');
  expect(read('full')).toEqual(full);
  const cursor = toolPage(catalogFor(operations, principal, 'granted')).nextCursor!;
  expect(cursor).toBeTruthy();
  for (const cat of [
    catalogFor(operations, principal, 'full'),
    catalogFor(operations, { ...principal, scopes: resourceScopes }, 'granted'),
  ])
    expect(() => toolPage(cat, cursor)).toThrow('INVALID_INPUT');
  console.log(
    'Discovery: bytes / pages / tools',
    ...[full, granted, core].map((r) => [r.total, r.pages, r.names.length]),
  );
});
it('guides only relevant workflows without suggesting redundant reads', () => {
  const k = makeAgentInstructions({ toolProfile: 'core' }, principal.scopes);
  expect(k).toContain('detail="brief"');
  expect(k).not.toMatch(/query_to_doos|create_to_doo_task|organize_library|patch_note/);
  const tasks = makeAgentInstructions({ toolProfile: 'core' }, ['to-doo:read', 'to-doo:write']);
  expect(tasks).toContain('receiptRequestId');
  expect(tasks).not.toContain('read_note');
  expect(Buffer.byteLength(makeAgentInstructions({}, resourceScopes))).toBeLessThanOrEqual(4096);
});

it('projects brief results after host validation, preserves paging, diagnostics, and object boundaries', async () => {
  const notes = Array.from({ length: 10 }, (_, i) => ({
    noteId: 'note-' + i,
    title: '项目会议记录' + i,
    relativePath: '00-Inbox/项目会议记录' + i + '.md',
  }));
  const results = notes.map((n) => ({
    ...n,
    matches: Array.from({ length: 3 }, (_, i) => ({
      ...n,
      chunkId: 'chunk-' + i,
      headingPath: ['实施计划'],
      startLine: i + 1,
      endLine: i + 5,
      matchLine: i + 3,
      snippet: '任务分解与进度记录，'.repeat(8),
      sourceHash: 'b'.repeat(64),
      sourceRevision: 1,
      matchedBy: ['text'],
    })),
  }));
  const searchPage = {
    results,
    index: { checkedAt: null, pending: 1, generation: '1' },
    reasons: ['VECTOR_NOT_CONFIGURED'],
    degraded: true,
    nextCursor: 'search-page-2',
  };
  const search = vi.fn(async () => searchPage);
  const list = vi.fn(async () => ({
    items: notes.map(({ noteId, ...n }) => ({
      ...n,
      id: noteId,
      sizeBytes: 123,
      modifiedAt: '123',
      contentHash: 'f'.repeat(64),
      editorMode: 'full',
      longestLineBytes: 100,
      readState: 'ready',
      sourceRevision: 1,
    })),
    nextCursor: 'list-page-2',
  }));
  const registry = registryWith({ search, list });
  const call = (tool: string, args: object) =>
    registry.execute(tool, principal, args) as Promise<any>;
  const normal = await call('search_notes', { query: '任务' });
  const brief = await call('search_notes', { query: '任务', detail: 'brief' });
  expect(normal.data).toEqual(searchPage);
  expect(brief.data).toMatchObject({
    ...searchPage,
    detail: 'brief',
    results: notes.map((n) => ({
      ...n,
      line: 3,
      matchCount: 3,
      snippet: results[0].matches[0].snippet,
    })),
  });
  expect(brief.data.results[0]).not.toHaveProperty('matches');
  expect(bytes(mcpResult(brief))).toBeLessThan(bytes(mcpResult(normal)) / 2);
  expect(search).toHaveBeenCalledTimes(2);
  expect(search).toHaveBeenLastCalledWith(
    { query: '任务', limit: 10, mode: 'hybrid', freshness: 'indexed' },
    expect.anything(),
  );
  const page = await call('list_notes', { detail: 'brief' });
  const detail = await call('list_notes', {});
  expect(page.data.items[0]).not.toHaveProperty('contentHash');
  expect(bytes(mcpResult(page))).toBeLessThan(bytes(mcpResult(detail)) * 0.6);
  expect(page.data.nextCursor).toMatch(/^dklist1\./);
  await call('list_notes', { detail: 'brief', cursor: page.data.nextCursor });
  expect(list).toHaveBeenLastCalledWith({ limit: 10, cursor: 'list-page-2' }, expect.anything());
  await expect(
    call('list_notes', { detail: 'brief', cursor: page.data.nextCursor, limit: 2 }),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(call('search_notes', { query: 'x', detail: 'all' })).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  });
  results[0].relativePath = 'private/other.md';
  await expect(call('search_notes', { query: 'x', detail: 'brief' })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  console.log(
    'Structured + text bytes: search full, brief; list full, brief',
    ...[normal, brief, detail, page].map((v) => bytes(mcpResult(v))),
  );
});

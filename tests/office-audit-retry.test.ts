import { it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { openDatabase } from '../packages/core/db';
import { officeSearchIndex } from '../packages/core/office/search';
import { officeDigest } from '../packages/core/office/documents';
import { pdf } from './support/pdf-sample';
import { recognizePdfPages } from '../packages/core/office/pdf-ocr';
vi.mock('../packages/core/office/pdf-ocr', () => ({
  pdfOcrConfiguration: () => ({
    enabled: true,
    available: true,
    cacheKey: 'fixture',
    maxPages: 32,
  }),
  recognizePdfPages: vi.fn(async () => ({ pages: [], incomplete: true, unavailable: false })),
}));
it('records PDF coverage, retries missing pages once and rejects an out-of-date digest', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'dk-audit-retry-'));
  const root = join(folder, 'library');
  mkdirSync(root);
  const name = '资料.pdf',
    bytes = pdf(''),
    id = 'file-' + officeDigest(name),
    digest = officeDigest(bytes);
  writeFileSync(join(root, name), bytes);
  const db = openDatabase(join(folder, 'data'));
  const index = officeSearchIndex({ knowledgeRoot: root, origin: 'http://localhost:3030' }, db);
  try {
    index.schedule();
    await expect.poll(() => index.audit(id, digest).status, { timeout: 8000 }).toBe('partial');
    expect(index.audit(id, digest)).toMatchObject({
      retryable: true,
      pdf: { pages: 1, pending: [1] },
    });
    vi.mocked(recognizePdfPages).mockResolvedValueOnce({
      pages: [{ page: 1, text: 'exampleextract' }],
      incomplete: false,
      unavailable: false,
    });
    expect(index.retry(id, digest).status).toBe('pending');
    await expect.poll(() => index.audit(id, digest).status).toBe('ready');
    expect(index.audit(id, digest).pdf?.pending).toEqual([]);
    expect(vi.mocked(recognizePdfPages).mock.calls[1][1]).toEqual([1]);
    expect((await index.search({ query: 'exampleextract' })).results).toHaveLength(1);
    expect(() => index.retry(id, digest)).toThrow(/可重试/);
    writeFileSync(join(root, name), pdf('revision'));
    expect(() => index.retry(id, digest)).toThrow(/文件已修改/);
  } finally {
    await index.close();
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { newField, newTable } from '../apps/web/studio/mini';
import { makePending, restorePending } from '../apps/web/studio/studio-draft';
import { emptyStudio } from '../shared/studio';
import { rebaseStudio, studioChanges } from '../shared/studio-changes';
import { quoteMarkdown, parseQuoteTags } from '../apps/web/studio/quote-library';

const scope = 'fixture';
function example(count = 3) {
  const a = emptyStudio(),
    key = newField('名称'),
    detail = newField('说明');
  const table = newTable('资料', [key, detail]);
  table.rows = Array.from({ length: count }, (_, i) => ({
    id: randomUUID(),
    cells: { [key.id]: '项目' + i, [detail.id]: count > 4 ? 'Z'.repeat(12000) : '示例' },
  }));
  a.databases = [{ id: randomUUID(), name: '资料库', tables: [table] }];
  return { a, table, key, detail };
}
describe('per-record pending draft', () => {
  it('keeps a six-megabyte table out of a one-row draft and replays once', () => {
    const { a, key } = example(500),
      b = structuredClone(a);
    const added = { id: randomUUID(), cells: { [key.id]: '补充' } };
    b.databases[0].tables[0].rows.push(added);
    const raw = JSON.stringify(makePending(scope, 1, a, b));
    expect(raw.length).toBeLessThan(1200);
    expect(raw).not.toContain('ZZZ');
    const restored = restorePending(scope, a, raw);
    expect(restored.draft.databases[0].tables[0].rows.at(-1)).toEqual(added);
    const ack = restorePending(scope, b, raw);
    expect(rebaseStudio(ack.original, ack.draft, b).data.databases[0].tables[0].rows).toHaveLength(
      501,
    );
  });
  it('keeps remote changes to other cells, detects conflicting changes and guards the scope', () => {
    const { a, key, detail } = example(),
      b = structuredClone(a),
      server = structuredClone(a);
    b.databases[0].tables[0].rows[1].cells[key.id] = '本地';
    server.databases[0].tables[0].rows[1].cells[detail.id] = '远端说明';
    const raw = JSON.stringify(makePending(scope, 4, a, b));
    const { original, draft } = restorePending(scope, server, raw);
    const result = rebaseStudio(original, draft, server);
    expect(result.data.databases[0].tables[0].rows[1].cells).toEqual({
      [key.id]: '本地',
      [detail.id]: '远端说明',
    });
    server.databases[0].tables[0].rows[1].cells[key.id] = '另改';
    expect(rebaseStudio(original, draft, server).conflicts).toHaveLength(1);
    expect(() => restorePending('wrong', server, raw)).toThrow();
  });
  it('restores table metadata, reordered and deleted rows, and old drafts', () => {
    const { a } = example(),
      b = structuredClone(a);
    const table = b.databases[0].tables[0];
    b.databases[0].name = '新标题';
    table.name = '第二版';
    table.rows.reverse().pop();
    const restored = restorePending(scope, a, JSON.stringify(makePending(scope, 3, a, b)));
    expect(restored.original).toEqual(a);
    expect(restored.draft).toEqual(b);
    expect(
      restorePending(
        scope,
        a,
        JSON.stringify({ version: 3, baseline: a, changes: studioChanges(a, b) }),
      ).draft,
    ).toEqual(b);
  });
});
it('exports only selected quotes as text, with source position, projects and tags', () => {
  const tags = parseQuoteTags('阅读， #案例, 阅读');
  expect(tags).toEqual(['阅读', '案例']);
  const quote = { text: '**原文**\n第二行', line: 7, comment: '感想', tags };
  const md = quoteMarkdown([
    {
      quote,
      entry: {
        id: randomUUID(),
        source: 'https://example.org',
        progress: 0,
        name: '资料',
        quotes: [quote],
      },
      href: 'https://example.org/a(1)',
      changed: false,
      projects: [{ name: '项目甲' }],
    },
  ]);
  expect(md).toContain('https://example.org/a%281%29');
  expect(md).toContain('> 第二行');
  expect(md).toContain('#案例');
  expect(md).toContain('项目甲');
  expect(md).toContain('第 7 行');
});

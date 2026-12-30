import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { makePending, restorePending } from '../apps/web/studio/studio-draft';
import { emptyStudio } from '../shared/studio';
import { rebaseStudio, studioChanges } from '../shared/studio-changes';
import { quoteMarkdown, parseQuoteTags } from '../apps/web/studio/quote-library';

const scope = 'fixture';
function example(count = 3) {
  const a = emptyStudio();
  a.reading = Array.from({ length: count }, (_, i) => ({
    id: randomUUID(),
    name: '书' + i,
    progress: 0,
    source: 'source-' + i,
    quotes: [{ text: count > 4 ? 'Z'.repeat(12000) : '示例', line: 0, comment: '' }],
  }));
  return a;
}
describe('per-record pending draft', () => {
  it('keeps six megabytes of unchanged quotes out of a draft and replays once', () => {
    const a = example(500),
      b = structuredClone(a);
    const added = { id: randomUUID(), name: '补充', source: 'new', progress: 0, quotes: [] };
    b.reading.push(added);
    const raw = JSON.stringify(makePending(scope, 1, a, b));
    expect(raw.length).toBeLessThan(1200);
    expect(raw).not.toContain('ZZZ');
    const restored = restorePending(scope, a, raw);
    expect(restored.draft.reading.at(-1)).toEqual(added);
    const ack = restorePending(scope, b, raw);
    expect(rebaseStudio(ack.original, ack.draft, b).data.reading).toHaveLength(501);
  });
  it('keeps remote progress, detects conflicting changes and guards the scope', () => {
    const a = example(),
      b = structuredClone(a),
      server = structuredClone(a);
    b.reading[1].name = '本地';
    server.reading[1].progress = 42;
    const raw = JSON.stringify(makePending(scope, 4, a, b));
    const { original, draft } = restorePending(scope, server, raw);
    const result = rebaseStudio(original, draft, server);
    expect(result.data.reading[1]).toMatchObject({ name: '本地', progress: 42 });
    server.reading[1].name = '另改';
    expect(rebaseStudio(original, draft, server).conflicts).toHaveLength(1);
    expect(() => restorePending('wrong', server, raw)).toThrow();
  });
  it('does not silently discard edits to a retired section', () => {
    const data = example();
    const pending = makePending(scope, 1, data, data);
    const changes = [{ target: { kind: 'rows' }, edits: [] }];
    expect(() => restorePending(scope, data, JSON.stringify({ ...pending, changes }))).toThrow();
  });
  it('restores reordered and deleted entries, and old drafts', () => {
    const a = example(),
      b = structuredClone(a);
    b.reading[1].name = '第二版';
    b.reading.reverse().pop();
    const restored = restorePending(scope, a, JSON.stringify(makePending(scope, 3, a, b)));
    expect(restored.original).toEqual(a);
    expect(restored.draft).toEqual(b);
    expect(
      restorePending(
        scope,
        a,
        JSON.stringify({
          version: 3,
          baseline: { ...a, databases: [] },
          changes: studioChanges(a, b),
        }),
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

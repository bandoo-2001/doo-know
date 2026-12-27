import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { inlineChange, mergeParts } from '../apps/web/note-merge';
import { publishedVersion } from '../apps/web/web-version';
import { emptyStudio } from '../shared/studio';
import { rebaseStudio } from '../shared/studio-changes';

it('keeps complete values, addresses logs by time and refuses missing resolutions', () => {
  const base = emptyStudio(),
    common = '相同'.repeat(170);
  base.projects.push({
    id: randomUUID(),
    name: '测试',
    tasks: [],
    notes: [],
    files: [],
    journal: [
      { at: '2026-10-20T10:00:00.000Z', text: common },
      { at: '2026-10-19T10:00:00.000Z', text: '另一条' },
    ],
  });
  const a = structuredClone(base),
    b = structuredClone(base);
  a.projects[0].journal[0].text += '甲';
  a.projects[0].journal[1].text += '已改';
  b.projects[0].journal[0].text += '乙';
  b.projects[0].journal.unshift({ at: '2026-10-21T10:00:00.000Z', text: '新增' });
  a.projects[0].name = '本地名';
  b.projects[0].name = '服务器名';
  const x = rebaseStudio(base, a, b);
  expect(x.conflicts.map((c) => c.local)).toEqual(['本地名', common + '甲']);
  const y = rebaseStudio(base, a, b, ['remote', { text: common + '甲乙' }]).data.projects[0];
  expect(y.name).toBe('服务器名');
  expect(y.journal.map((e) => e.text)).toEqual(['新增', common + '甲乙', '另一条已改']);
  expect(() => rebaseStudio(base, a, b, ['remote'])).toThrow();
  expect(() => rebaseStudio(base, a, b, [{ text: ' ' }, 'local'])).toThrow();
});

it('shows divergent suffixes and preserves complete text when line diffs are combined', () => {
  const prefix = '😀'.repeat(400);
  expect(inlineChange(prefix + '甲', prefix + '乙')).toMatchObject({
    local: '甲',
    remote: '乙',
    compact: true,
  });
  expect(inlineChange('😀', '😁')).toMatchObject({ local: '😀', remote: '😁' });
  const a = '本地\n相同\n尾行',
    b = '远端\n相同\n别处';
  expect(
    mergeParts(a, b)
      .map((p, i) => (i === 0 ? p.local : p.remote))
      .join(''),
  ).toBe('本地\n相同\n别处');
});

it('only suggests reload for a different complete and healthy deployed build', () => {
  const value = { shell: 'a'.repeat(20), build: 'b'.repeat(16), release: '2.0' };
  const health = { phase: 'ready', maintenance: false, version: '2.0' };
  expect(publishedVersion(value, health, value.build)?.newer).toBe(false);
  expect(publishedVersion(value, health, 'previous')?.newer).toBe(true);
  expect(publishedVersion(value, { ...health, version: '1.0' }, 'previous')).toBeUndefined();
  expect(publishedVersion(value, { ...health, maintenance: true }, 'previous')).toBeUndefined();
  expect(publishedVersion({ ...value, shell: 'incomplete' }, health, 'previous')).toBeUndefined();
});

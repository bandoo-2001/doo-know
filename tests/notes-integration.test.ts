import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { periodInfo, renderTemplate } from '../apps/web/note-templates';
import { createFixture, loginFixtureOwner } from './support/fixture';

it('resolves monthly and ISO-week boundaries and custom variables', () => {
  const week = periodInfo('weekly', '2021-01-01');
  expect(week.name).toBe('2020-W53 周记');
  expect(week.range).toMatchObject({ from: '2020-12-28', to: '2021-01-03' });
  expect(periodInfo('monthly', '2024-02-25').range.to).toBe('2024-02-29');
  expect(periodInfo('weekly', '2024-12-30').name).toBe('2025-W01 周记');
  expect(
    renderTemplate('custom', '2024-02-04', '测试.md', '# {{标题}} {{星期}} {{周次}} {{未知}}'),
  ).toBe('# 测试 星期日 2024-W05 {{未知}}');
  expect(renderTemplate('blank', '2024-02-04', '默认.md')).toBe('# 默认\n\n');
});
it('projects owner tasks by note, search, plan and completion without leaking quotes to search', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const url = '/api/to-doo/note-tasks';
    const post = async (payload: object, route = url) => {
      const res = await f.app.inject({ method: 'POST', url: route, headers, payload });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    expect((await f.app.inject({ method: 'POST', url, payload: { q: 'test' } })).statusCode).toBe(
      401,
    );
    const noteId = randomUUID();
    const command = (action: string, payload: unknown) =>
      post({ action, payload, requestId: randomUUID() }, '/api/to-doo/commands');
    const { ids } = await command('create_task', {
      title: '查阅书单',
      due: { date: '2024-01-01', time: null, timeZone: 'UTC' },
      noteRefs: [{ noteId, role: 'source' }],
      source: { noteId, quote: 'private-quote', startLineHint: 4 },
    });
    const page = await post({ noteId });
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ task: ids[0], status: 'todo', sourceLine: 4 });
    expect((await post({ noteId: randomUUID() })).total).toBe(0);
    const search = await post({ q: '书单' });
    expect(search.total).toBe(1);
    expect(JSON.stringify(search)).not.toContain('private-quote');
    const range = periodInfo('daily', '2024-01-01').range;
    expect((await post(range)).total).toBe(1);
    await command('set_occurrence_status', {
      id: page.items[0].occurrence,
      expectedRevision: page.items[0].revision,
      status: 'done',
    });
    expect((await post({ noteId })).done).toBe(1);
    await command('create_task', { title: '其他任务', description: '查阅书单' });
    await command('create_task', { title: '跟进查阅书单' });
    const ranked = await post({ q: '查阅书单' });
    expect(ranked.items.map((t: { title: string }) => t.title)).toEqual([
      '查阅书单',
      '跟进查阅书单',
      '其他任务',
    ]);
    expect((await post(range)).total).toBe(0);
    const recent = await post({
      ...range,
      start: new Date(Date.now() - 60000).toISOString(),
      end: new Date(Date.now() + 60000).toISOString(),
    });
    expect(renderTemplate('daily', '2024-01-01', '记录', '', recent)).toContain('查阅书单');
  } finally {
    await f.close();
  }
});

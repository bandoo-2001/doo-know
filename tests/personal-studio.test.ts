import { describe, it, expect } from 'vitest';
import { mergeParts } from '../apps/web/note-merge';
import { smartNames } from '../apps/web/smart-filename';
import {
  newTable,
  newField,
  importRows,
  evaluate,
  summary,
  validateCell,
} from '../apps/web/studio/mini';
import { emptyStudio, studioSchema } from '../shared/studio';
describe('personal workspace', () => {
  it('keeps exact bytes for either merge selection including line endings', () => {
    for (const [a, b] of [
      ['one\r\ntwo\n', 'one\nthree\n'],
      ['a\nb\nc', 'a\nd\nc'],
      ['', 'added'],
      ['remove', ''],
    ]) {
      const parts = mergeParts(a, b);
      expect(parts.map((p) => p.local).join('')).toBe(a);
      expect(parts.map((p) => p.remote).join('')).toBe(b);
    }
  });
  it('ranks Chinese initials, syllables and mixed terms without overriding literal mode', () => {
    const files = [{ type: 'note' as const, id: 'a', name: '项目计划.md', path: '项目计划.md' }];
    for (const q of ['xmjh', 'xiangmu', '计划 项目'])
      expect(smartNames(files, q, 10)).toHaveLength(1);
    expect(smartNames(files, '"xmjh"', 10)).toHaveLength(0);
  });
  it('validates fields, computes from stable IDs and rejects invalid imports before writing', () => {
    const fields = [
      newField('数量', '数字'),
      newField('价格', '数字'),
      newField('金额', '公式', '乘(数量,价格)'),
    ];
    const t = newTable('测试', fields);
    const [r] = importRows(t, [
      ['价格', '数量'],
      ['2.1', '3'],
    ]);
    expect(evaluate(t, r, fields[2])).toBe('6.3');
    expect(summary(['1', '', '3'])).toContain('平均 2');
    expect(() => importRows(t, [['价格'], ['1'], ['x']])).toThrow('第 3 行');
    expect(t.rows).toHaveLength(0);
    expect(validateCell(newField('时间', '日期'), '2026-02-29')).toBeTruthy();
    expect(validateCell(newField('网址', '网址'), 'javascript:alert(1)')).toBeTruthy();
    fields[2].options = '乘(金额,价格)';
    expect(evaluate(t, r, fields[2])).toMatch(/^#/);
    expect(studioSchema.safeParse({ ...emptyStudio(), authorization: true }).success).toBe(false);
  });
});
import { parseClip } from '../apps/web/incoming-clip';
import { unlockOffline } from '../apps/web/offline-notes';
import { changeCheck, mismatches } from '../apps/web/task-checks';
import { syncGuard } from '../apps/web/studio/sync';
import { habitTrend, suggest, focusMinutes } from '../apps/web/studio/planning';
import type { ToDooSnapshot } from '../shared/to-doo-contracts';
import type { GitRemoteStatus } from '../shared/git-contracts';
import type { NoteTask } from '../shared/note-tasks';
import { vi } from 'vitest';
it('offline edits stay encrypted, require a password and resist stale writes', async () => {
  let value: string | null = null;
  vi.stubGlobal('localStorage', {
    getItem: () => value,
    setItem: (_: string, v: string) => {
      value = v;
    },
  });
  try {
    const first = await unlockOffline('local-only-example', null);
    const other = await unlockOffline('local-only-example', null);
    await first.seal([
      {
        id: 'a',
        scope: 'owner',
        title: 'private note',
        content: 'draft body',
        modifiedAt: '1',
        requestId: 'test',
        changed: true,
      },
    ]);
    expect(value).not.toContain('draft body');
    expect((await unlockOffline('local-only-example', value)).notes[0].content).toBe('draft body');
    await expect(unlockOffline('incorrect-password', value)).rejects.toThrow();
    await expect(other.seal([])).rejects.toThrow('其他页面');
  } finally {
    vi.unstubAllGlobals();
  }
});
it('never takes executable addresses from share payloads', () => {
  expect(parseClip('#clip?url=javascript:alert(1)')).toBeUndefined();
  expect(parseClip('#clip?text=message&url=https://example.org')?.sourceUrl).toBe(
    'https://example.org/',
  );
  expect(parseClip('#other')).toBeUndefined();
});
it('requires unique linked task excerpts and preserves CRLF', () => {
  const item = { quote: '- [ ] 示例', sourceLine: 1, status: 'todo' } as NoteTask;
  const check = { text: '- [x] 示例', line: 1, from: 0, to: 9 };
  expect(mismatches([check], [item])).toHaveLength(1);
  expect(mismatches([check, check], [item])).toHaveLength(0);
  expect(changeCheck('- [x] 示例\r\n后文', check, false)).toBe('- [ ] 示例\r\n后文');
  expect(() => changeCheck('changed', check, false)).toThrow();
});
it('pauses divergent sync and a change of branch', () => {
  const state = {
    enabled: true,
    repository: 'ready',
    branch: 'main',
    jobs: [],
    connection: { credentialAvailable: true, branch: 'main', ahead: 1, behind: 1 },
  } as unknown as GitRemoteStatus;
  expect(() => syncGuard(state)).toThrow('分歧');
  expect(() => syncGuard({ ...state, branch: 'other' })).toThrow('关联');
});
it('avoids occupied time and accounts for dependent tasks and focus sessions', () => {
  const day = '2026-12-26';
  const data = {
    settings: { timeZone: 'UTC' },
    tasks: [
      { id: 'a', dependencies: [], estimateMinutes: 45, priority: 'normal' },
      { id: 'b', dependencies: [{ taskId: 'a' }], priority: 'high' },
    ],
    occurrences: [
      { id: 'c', taskId: 'a', status: 'todo', revision: 'rev' },
      { id: 'd', taskId: 'b', status: 'doing' },
    ],
    timeBlocks: [{ start: { date: day, time: '09:00', timeZone: 'UTC' }, durationMinutes: 30 }],
    calendarEvents: [],
    focusSessions: [{ occurrenceId: 'c', status: 'finished', correctedMinutes: 25 }],
    habitEntries: [
      { habitId: 'h', localDate: day },
      { habitId: 'h', localDate: '2026-12-25' },
    ],
  } as unknown as ToDooSnapshot;
  expect(suggest(data, day, 540)).toMatchObject([{ occurrenceId: 'c', start: { time: '09:30' } }]);
  expect(focusMinutes(data, 'c')).toBe(25);
  expect(habitTrend(data, 'h', day).streak).toBe(2);
});

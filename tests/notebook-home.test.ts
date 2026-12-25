import { expect, it } from 'vitest';
import { newestEntries, noteDate } from '../apps/web/notebook-home';
import type { TreeEntry } from '../shared/contracts';

it('limits recent notes without reordering the tree and breaks ties in directory order', () => {
  const entries: TreeEntry[] = Array.from({ length: 10000 }, (_, i) => ({
    type: 'note',
    path: String(i),
    name: String(i),
    updatedAt: new Date(i).toISOString(),
  }));
  entries[9998].updatedAt = entries[9999].updatedAt;
  expect(newestEntries(entries, 3).map((entry) => entry.name)).toEqual(['9998', '9999', '9997']);
  expect(entries[0].name).toBe('0');
  expect(newestEntries(entries, 0)).toEqual([]);
  entries[0].updatedAt = 'invalid';
  expect(newestEntries(entries.slice(0, 2), 3)).toEqual([entries[1], entries[0]]);
});

it('labels local calendar days across midnight, year boundaries and invalid timestamps', () => {
  const now = new Date(2026, 0, 1, 0, 1);
  expect(noteDate(now.toISOString(), now)).toBe('今天 00:01');
  expect(noteDate(new Date(2025, 11, 31, 23, 59).toISOString(), now)).toBe('昨天 23:59');
  expect(noteDate(new Date(2025, 11, 30).toISOString(), now)).toBe('2025/12/30');
  expect(noteDate(undefined, now)).toBe('时间未知');
});

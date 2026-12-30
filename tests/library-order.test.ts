import { it, expect } from 'vitest';
import { folderDrop, rowDrop } from '../apps/web/library-drag';
import {
  sortSiblings,
  reorderedNames,
  relocatePreferences,
  entryParent,
} from '../apps/web/library-order';
import type { TreeEntry } from '../shared/contracts';

const dir: TreeEntry = { type: 'folder', path: 'Work/Docs', name: 'Docs' };
const note: TreeEntry = { type: 'note', path: 'Work/a.md', name: 'a.md', id: 'a' };
const other: TreeEntry = { type: 'file', path: 'Work/b.txt', name: 'b.txt' };
const entries = [dir, note, other];

it('places siblings above and below folders, and reserves their center for moving inside', () => {
  expect(rowDrop(note, dir, 0.1, entries)).toEqual({ kind: 'before', target: dir });
  expect(rowDrop(other, dir, 0.5, entries)).toEqual({ kind: 'inside', folder: dir.path });
  expect(rowDrop(other, dir, 0.9, entries)).toEqual({ kind: 'after', target: dir });
  expect(rowDrop(note, other, 0.5, entries)).toEqual({ kind: 'after', target: other });
  expect(rowDrop(other, note, 0.5, entries)).toEqual({ kind: 'before', target: note });
  expect(rowDrop(note, note, 0.5, entries)).toBeUndefined();
});
it('keeps different parents and protected locations out of the sort action', () => {
  const outside = { ...note, path: 'Other/a.md' };
  expect(rowDrop(outside, note, 0.1, entries)?.kind).toBe('blocked');
  expect(rowDrop(outside, dir, 0.1, entries)).toEqual({ kind: 'inside', folder: 'Work/Docs' });
  expect(folderDrop(dir, 'Work/Docs/sub').kind).toBe('blocked');
  expect(folderDrop(dir, 'Work/Docs2').kind).toBe('inside');
  expect(folderDrop(note, 'Work').kind).toBe('blocked');
  expect(folderDrop(note, '').kind).toBe('blocked');
  expect(folderDrop({ ...dir, path: '99-System/rules' }, 'Work').kind).toBe('blocked');
  expect(folderDrop({ ...dir, path: '90-Archive' }, 'Work').kind).toBe('blocked');
  expect(entryParent({ ...dir, path: 'Work' })).toBe('');
});
it('preserves a mixed manual order with hidden, deleted and newly inserted siblings', () => {
  const order = reorderedNames(entries, other.path, dir.path, false);
  expect(order).toEqual(['b.txt', 'Docs', 'a.md']);
  expect(sortSiblings(entries, { mode: 'manual', order })).toEqual([other, dir, note]);
  expect(sortSiblings([dir, other], { mode: 'manual', order })).toEqual([other, dir]);
  expect(sortSiblings(entries, { mode: 'manual', order: ['missing', 'a.md'] })).toEqual([
    note,
    dir,
    other,
  ]);
  expect(sortSiblings(entries, { mode: 'name-desc', order })).toEqual([dir, other, note]);
  expect(reorderedNames(entries, dir.path, other.path, true)).toEqual(['a.md', 'b.txt', 'Docs']);
  expect(reorderedNames(entries, note.path, dir.path, true)).toBeUndefined();
  expect(reorderedNames(entries, note.path, 'missing', true)).toBeUndefined();
  expect(entries).toEqual([dir, note, other]);
});
it('keeps child preferences after a folder move, even when the name is a JS object property', () => {
  const manual = (order: string[]) => ({ mode: 'manual' as const, order });
  const prefs = new Map([
    ['', manual(['Work', 'Other'])],
    ['Work', manual(['Docs', 'a.md'])],
    ['Work/Docs', manual(['B', 'A'])],
    ['Work/Docs/sub', manual(['b', 'a'])],
    ['Work/Docs2', manual(['unchanged'])],
  ]);
  const changed = relocatePreferences(prefs, 'Work/Docs', 'Work/__proto__');
  expect(changed.get('Work')?.order).toEqual(['__proto__', 'a.md']);
  const moved = relocatePreferences(changed, 'Work/__proto__', 'Other/Docs');
  expect(moved.get('Work')?.order).toEqual(['a.md']);
  expect(moved.get('Work/Docs2')?.order).toEqual(['unchanged']);
  expect(moved.get('Other/Docs')?.order).toEqual(['B', 'A']);
  expect(moved.get('Other/Docs/sub')?.order).toEqual(['b', 'a']);
  expect(moved.has('Work/__proto__')).toBe(false);
});

import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { emptyStudio } from '../shared/studio';
import { studioChanges, applyChanges, rebaseStudio } from '../shared/studio-changes';
function setup() {
  const data = emptyStudio();
  data.projects.push({
    id: randomUUID(),
    name: '甲',
    tasks: [],
    notes: [],
    files: [],
    journal: [],
  });
  data.reading.push({ id: randomUUID(), name: '书', progress: 0, source: 'x', quotes: [] });
  return data;
}
it('merges edits across modules, preserves new changes and makes replay idempotent', () => {
  const base = setup(),
    draft = structuredClone(base),
    latest = structuredClone(base);
  draft.projects[0].journal.unshift({ at: new Date().toISOString(), text: '记录进展' });
  latest.reading[0].progress = 100;
  const delta = studioChanges(base, draft);
  expect(delta.map((op) => op.collection)).toEqual(['projects']);
  expect(applyChanges(base, delta)).toEqual(draft);
  const first = rebaseStudio(base, draft, latest);
  expect(first.conflicts).toEqual([]);
  expect(first.data.reading[0].progress).toBe(100);
  expect(first.data.projects[0].journal).toHaveLength(1);
  expect(rebaseStudio(base, draft, first.data).data).toEqual(first.data);
});
it('keeps same-record conflicts explicit and does not discard remote edits in other modules', () => {
  const base = setup(),
    local = structuredClone(base),
    server = structuredClone(base);
  local.projects[0].name = '修改一';
  server.projects[0].name = '修改二';
  server.reading[0].progress = 34;
  const result = rebaseStudio(base, local, server);
  expect(result.conflicts.length).toBe(1);
  expect(result.data.projects[0].name).toBe('修改一');
  expect(result.data.reading[0].progress).toBe(34);
  expect(rebaseStudio(base, local, server, 'remote').data).toEqual(server);
});
it('applies changes in the requested order and rejects unknown IDs', () => {
  const base = setup();
  const next = structuredClone(base);
  next.projects.unshift({ ...base.projects[0], name: '乙', id: randomUUID() });
  expect(applyChanges(base, studioChanges(base, next))).toEqual(next);
  expect(() => applyChanges(base, [{ collection: 'projects', remove: [randomUUID()] }])).toThrow();
});

it('merges the first list links on a legacy project and keeps journal note references', () => {
  const base = setup(),
    local = structuredClone(base),
    remote = structuredClone(base);
  local.projects[0].listIds = ['list-a'];
  remote.projects[0].listIds = ['list-b'];
  remote.projects[0].journal.push({
    at: new Date().toISOString(),
    noteId: 'note-id',
    text: '摘要',
  });
  const result = rebaseStudio(base, local, remote);
  expect(result.conflicts).toEqual([]);
  expect(result.data.projects[0].listIds).toEqual(['list-a', 'list-b']);
  expect(result.data.projects[0].journal).toEqual(remote.projects[0].journal);
});

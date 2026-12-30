import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import type { AiInput, AiPreferences, AiSource } from '../../../shared/ai-contracts.js';
import type { AssistantMemory } from '../../../shared/assistant-study.js';
import { toDooId } from '../../../shared/to-doo-contracts.js';
import { hash, allowed } from './evidence.js';
import { calendarDay } from './models.js';

export const memoryRefs = z
  .array(z.strictObject({ id: z.uuid(), revision: z.int().positive() }))
  .max(4)
  .refine((a) => new Set(a.map((x) => x.id)).size === a.length);
const record = z
  .strictObject({
    title: z.string().trim().min(1).max(80),
    text: z.string().trim().min(1).max(1500),
    source: z.string().trim().max(160),
    kind: z.enum(['personal', 'topic', 'project']),
    target: z.union([toDooId, z.literal('')]),
    enabled: z.boolean(),
    localOnly: z.boolean(),
    expires: z.union([z.iso.date(), z.literal('')]),
  })
  .refine((r) => (r.kind === 'personal' ? !r.target : !!r.target));
const identity = { scope: z.string().length(64), id: z.uuid(), revision: z.int().positive() };
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), scope: identity.scope, item: record }),
  z.strictObject({ action: z.literal('update'), ...identity, item: record }),
  z.strictObject({ action: z.literal('delete'), ...identity }),
]);

export function scopedMemories(db: AppDatabase, binding?: () => string) {
  db.exec(`CREATE TABLE IF NOT EXISTS ai_memories(
    scope TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,updated TEXT NOT NULL,
    body TEXT NOT NULL,PRIMARY KEY(scope,id))`);
  const scopeOf = (owner: string) => {
    if (!binding) fail(409, 'AI_MEMORY_SCOPE', '无法确认知识库，请重新打开助手');
    return hash(JSON.stringify([owner, binding()]));
  };
  type Row = { id: string; revision: number; body: string };
  const read = (r: Row): AssistantMemory => ({
    ...record.parse(JSON.parse(r.body)),
    id: r.id,
    revision: r.revision,
  });
  const notePath = db
    .prepare("SELECT path FROM notes WHERE id=? AND active=1 AND lower(path) LIKE '%.md'")
    .pluck();
  function list(owner: string) {
    const scope = scopeOf(owner);
    const items = (
      db
        .prepare('SELECT id,revision,body FROM ai_memories WHERE scope=? ORDER BY updated DESC,id')
        .all(scope) as Row[]
    ).map(read);
    return { scope, items, day: calendarDay() };
  }
  function change(owner: string, raw: unknown) {
    const data = command.parse(raw);
    return db
      .transaction(() => {
        const scope = scopeOf(owner);
        if (scope !== data.scope) fail(409, 'AI_MEMORY_SCOPE', '知识库已切换，请刷新后核对。');
        let changed = 0;
        if (data.action === 'delete') {
          changed = db
            .prepare('DELETE FROM ai_memories WHERE scope=? AND id=? AND revision=?')
            .run(scope, data.id, data.revision).changes;
        } else {
          const item = data.item;
          if (item.kind === 'topic' && !notePath.get(item.target))
            fail(409, 'AI_MEMORY_TOPIC', '专题笔记已不可用');
          if (
            item.kind === 'project' &&
            !db
              .prepare(
                "SELECT 1 FROM personal_studio s,json_each(s.payload,'$.projects') p WHERE s.scope=? AND json_extract(p.value,'$.id')=?",
              )
              .get(scope, item.target)
          )
            fail(409, 'AI_MEMORY_PROJECT', '项目已不可用');
          const body = JSON.stringify(item),
            now = new Date().toISOString();
          if (data.action === 'create') {
            if (
              (db
                .prepare('SELECT count(*) FROM ai_memories WHERE scope=?')
                .pluck()
                .get(scope) as number) >= 120
            )
              fail(409, 'AI_MEMORY_LIMIT', '已达到 120 条，请先整理已有记忆。');
            changed = db
              .prepare('INSERT INTO ai_memories VALUES(?,?,1,?,?)')
              .run(scope, randomUUID(), now, body).changes;
          } else {
            changed = db
              .prepare(
                'UPDATE ai_memories SET body=?,updated=?,revision=revision+1 WHERE scope=? AND id=? AND revision=?',
              )
              .run(body, now, scope, data.id, data.revision).changes;
          }
        }
        if (!changed) fail(409, 'AI_MEMORY_STALE', '记忆已被修改或删除，请刷新后核对。');
        return list(owner);
      })
      .immediate();
  }
  function sources(
    owner: string,
    input: AiInput,
    prefs: AiPreferences,
    local: boolean,
  ): Omit<AiSource, 'index'>[] {
    if (!input.memories?.length) return [];
    const scope = scopeOf(owner);
    const query = db.prepare('SELECT id,revision,body FROM ai_memories WHERE scope=? AND id=?');
    return input.memories.map((ref) => {
      const row = query.get(scope, ref.id) as Row | undefined;
      if (!row || row.revision !== ref.revision)
        fail(409, 'AI_MEMORY_STALE', '记忆已变化，请重新选择和预览。');
      const item = read(row);
      if (!item.enabled || (item.expires && item.expires < calendarDay()))
        fail(409, 'AI_MEMORY_EXPIRED', '记忆已经停用或过期。');
      if (!local && item.localOnly) fail(403, 'AI_MEMORY_LOCAL', '已选记忆仅供本机模型使用。');
      if (
        input.project
          ? item.kind !== 'project' || input.project.id !== item.target
          : item.kind === 'project'
      )
        fail(403, 'AI_MEMORY_SCOPE', '记忆不属于当前项目范围。');
      if (item.kind === 'topic') {
        const path = notePath.get(item.target) as string | undefined;
        const selected =
          input.scope === 'picked'
            ? input.noteIds?.includes(item.target)
            : (input.scope === 'note' || input.scope === 'selection') &&
              input.noteId === item.target;
        if (!selected || !path || !allowed(path, prefs, local))
          fail(403, 'AI_MEMORY_TOPIC', '请选择对应专题笔记并核对目录权限。');
      }
      if (item.kind === 'project' && !local) {
        const data = db
          .prepare(
            "SELECT p.value FROM personal_studio s,json_each(s.payload,'$.projects') p WHERE s.scope=? AND json_extract(p.value,'$.id')=?",
          )
          .pluck()
          .get(scope, item.target) as string | undefined;
        const project = data ? JSON.parse(data) : null;
        if (
          !project ||
          project.notes.some((id: string) => {
            const path = notePath.get(id) as string | undefined;
            return !path || !allowed(path, prefs, local);
          }) ||
          project.files.some((path: string) => !allowed(path, prefs, local))
        )
          fail(403, 'AI_MEMORY_PRIVATE', '项目含私人或失效资料，项目记忆仅可在本机使用。');
      }
      return {
        kind: 'memory' as const,
        title: '记忆 · ' + item.title,
        text: item.text,
        hash: hash(JSON.stringify([scope, ref.id, ref.revision])),
      };
    });
  }
  return { list, change, sources };
}

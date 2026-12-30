import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { readKnowledgeRootIdentity } from '../../../packages/core/indexing/root-identity.js';
import { officeDigest } from '../../../packages/core/office/documents.js';
import type { AiHistoryHit, AiHistoryPage } from '../../../shared/ai-contracts.js';
import { workspaceReadSync } from '../../../packages/core/workspace/gate.js';
import { hash } from './evidence.js';

const filter = z
  .strictObject({
    q: z.string().trim().max(256).default(''),
    project: z.uuid().optional(),
    note: z.string().min(1).max(128).optional(),
    plan: z.uuid().optional(),
    pending: z.boolean().optional(),
    topic: z.string().min(1).max(128).optional(),
    from: z.iso.datetime().optional(),
    until: z.iso.datetime().optional(),
    offset: z.int().nonnegative().default(0),
  })
  .refine((v) => !v.from || !v.until || v.from < v.until, '结束日期不能早于开始日期');

// Owner-only local search. Temporary chats never enter ai_turns. Check the original
// sources against the current library even for title matches and imported threads.
export function searchHistory(
  db: AppDatabase,
  owner: string,
  input: unknown,
  root: string,
  studioBinding?: () => string,
): AiHistoryPage {
  const query = filter.parse(input);
  return workspaceReadSync(db, { kind: 'ai.history.search' }, () => {
    const scope = hash(JSON.stringify([owner, studioBinding?.() ?? root]));
    const hasOffice = db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='onlyoffice_search_sources'",
      )
      .get();
    const officeAllowed = hasOffice
      ? `EXISTS (
      SELECT 1 FROM onlyoffice_search_sources o
      WHERE o.root=@root AND o.document_id=json_extract(s.value,'$.officeId') AND o.status='ready'
    )`
      : '0';
    const pageSize = 12;
    // Use bound parameters and literal substring matching (including %, _ and quotes).
    const rows = db
      .prepare(
        `
      WITH visibleProjects AS (
        SELECT json_extract(p.value,'$.id') AS id
        FROM personal_studio ps, json_each(ps.payload,'$.projects') p WHERE ps.scope=@scope
      )
      SELECT t.id AS threadId, t.title, a.seq, json_extract(a.data,'$.id') AS turnId,
             json_extract(a.data,'$.created') AS created,
             json_extract(a.data,'$.question') AS question,
             json_extract(a.data,'$.answer') AS answer
        FROM ai_threads t JOIN ai_turns a ON t.owner=a.owner AND t.id=a.thread
        JOIN ai_thread_libraries l ON l.owner=t.owner AND l.thread=t.id AND l.scope=@scope
        WHERE t.owner=@owner
          AND (@topic IS NULL OR EXISTS (SELECT 1 FROM ai_thread_options x
                WHERE x.thread=t.id AND x.owner=t.owner AND x.topic=@topic))
          AND (@pending=0 OR coalesce(
            (SELECT r.pending FROM ai_answer_reviews r WHERE r.owner=t.owner AND r.thread=t.id AND r.seq=a.seq),
            json_array_length(a.data,'$.tasks')>0 OR coalesce(json_array_length(a.data,'$.proposals'),0)>0
          )=1)
          AND (@q='' OR (a.seq=1 AND instr(lower(t.title),lower(@q))>0)
            OR instr(lower(json_extract(a.data,'$.question')),lower(@q))>0
            OR instr(lower(json_extract(a.data,'$.answer')),lower(@q))>0)
          AND (@start IS NULL OR julianday(json_extract(a.data,'$.created'))>=julianday(@start))
          AND (@until IS NULL OR julianday(json_extract(a.data,'$.created'))<julianday(@until))
          AND (@project IS NULL OR json_extract(a.data,'$.project.id')=@project)
          AND (json_extract(a.data,'$.project.id') IS NULL OR json_extract(a.data,'$.project.id') IN (SELECT id FROM visibleProjects))
          AND (@plan IS NULL OR (a.seq=1 AND EXISTS (
            SELECT 1 FROM ai_schedule_results r
            WHERE r.owner=t.owner AND r.threadId=t.id AND r.id=@plan AND r.state='success')))
          AND (@note IS NULL OR EXISTS (
            SELECT 1 FROM json_each(a.data,'$.sources') src
            WHERE json_extract(src.value,'$.noteId')=@note))
          AND NOT EXISTS (
            SELECT 1 FROM json_each(a.data,'$.sources') s
            WHERE (json_extract(s.value,'$.kind') IN ('note','selection') AND NOT EXISTS (
              SELECT 1 FROM notes n WHERE n.active=1 AND n.id=json_extract(s.value,'$.noteId')
                AND n.path=json_extract(s.value,'$.path')))
              OR (json_extract(s.value,'$.kind')='office' AND NOT ${officeAllowed})
          )
        ORDER BY t.updated DESC,t.id,a.seq DESC LIMIT @limit OFFSET @offset
    `,
      )
      .all({
        owner,
        scope,
        root: hasOffice ? officeDigest(readKnowledgeRootIdentity(root)) : '',
        q: query.q,
        start: query.from ?? null,
        until: query.until ?? null,
        note: query.note ?? null,
        project: query.project ?? null,
        topic: query.topic ?? null,
        pending: Number(!!query.pending),
        plan: query.plan ?? null,
        limit: pageSize + 1,
        offset: query.offset,
      }) as AiHistoryHit[];
    return { items: rows.slice(0, pageSize), more: rows.length > pageSize };
  });
}

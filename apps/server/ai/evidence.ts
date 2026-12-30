import { createHash } from 'node:crypto';
import { readOfficeDocument, officeIdPattern } from '../../../packages/core/office/documents.js';
import { extractIndexedOfficeText } from '../../../packages/core/office/extract.js';
import { statSync } from 'node:fs';
import type { AppDatabase } from '../../../packages/core/db.js';
import { webPrincipal } from '../../../packages/core/knowledge/core.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import type { AiInput, AiSource, AiPreferences, AiCitation } from '../../../shared/ai-contracts.js';
import type { platformRuntime } from '../platform/runtime.js';
import { cells } from './citations.js';
import { calendarDay } from './models.js';
import { focusReport } from './focus.js';
import { reportDates } from '../../../shared/assistant-study.js';

export type Runtime = ReturnType<ReturnType<typeof platformRuntime>['get']>;
export const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function inside(path: string, folder: string) {
  return (
    !folder ||
    path.normalize('NFC') === folder.normalize('NFC') ||
    path.normalize('NFC').startsWith(folder.normalize('NFC') + '/')
  );
}
export function allowed(path: string, p: AiPreferences, local: boolean) {
  return local || !p.privateFolders.some((f) => inside(path, f));
}
function currentScope(path: string, noteId: string, input: AiInput) {
  if (input.scope === 'library') return true;
  if (input.scope === 'picked') return !!input.noteIds?.includes(noteId);
  if (input.scope === 'folder') return !!input.folder && inside(path, input.folder);
  return input.scope !== 'none' && noteId === input.noteId;
}
export function checkSources(
  runtime: Runtime,
  sources: AiCitation[],
  input: AiInput,
  p: AiPreferences,
  local: boolean,
) {
  const seen = new Map<string, { path: string; hash: string }>();
  for (const item of sources) {
    if (item.kind === 'tasks' && hash(runtime.toDoo.getVersion!()) !== item.hash)
      fail(409, 'AI_STALE', '任务或日程已变化，请重新预览');
    if (item.kind === 'office') {
      const id = item.officeId;
      if (!id || !id.startsWith('file-') || !officeIdPattern.test(id))
        fail(409, 'AI_STALE', '来源文件无效');
      let current = seen.get(id);
      if (!current) {
        const file = readOfficeDocument(runtime.config.knowledgeRoot, id);
        current = { path: file.metadata.relativePath || '', hash: file.digest };
        seen.set(id, current);
      }
      if (
        !current.path ||
        current.path !== item.path ||
        current.hash !== item.hash ||
        !currentScope(current.path, id, input) ||
        !allowed(current.path, p, local)
      )
        fail(409, 'AI_STALE', '来源文档或权限已变化，请重新预览');
      continue;
    }
    if (!item.noteId) continue;
    let now = seen.get(item.noteId);
    if (!now) {
      const note = runtime.notes.row(item.noteId);
      now = { hash: runtime.notes.readableVersion(item.noteId).contentHash, path: note.path };
      seen.set(item.noteId, now);
    }
    if (
      now.path !== item.path ||
      now.hash !== item.hash ||
      !currentScope(now.path, item.noteId, input) ||
      !allowed(now.path, p, local)
    )
      fail(409, 'AI_STALE', '原文或目录权限已变化，请重新预览');
  }
}
function terms(query: string) {
  const words = Array.from(
    new Intl.Segmenter('zh', { granularity: 'word' }).segment(query.toLowerCase()),
  );
  // Some technical terms are split into consecutive single Han characters.
  // Keep short uninterrupted runs so those terms remain searchable without an index.
  const joined: string[] = [];
  let run = '';
  for (const token of words) {
    if (token.isWordLike && /^\p{Script=Han}$/u.test(token.segment)) {
      run += token.segment;
      continue;
    }
    if (run.length >= 2 && run.length <= 4) joined.push(run);
    run = '';
  }
  if (run.length >= 2 && run.length <= 4) joined.push(run);
  const chars = words
    .filter(
      (x) =>
        x.isWordLike &&
        x.segment.length >= 2 &&
        !/^(怎么|今天|上次|为什么|什么|哪个|一下|哪些|如何|还有|完成|需要|帮我|这个|最近|根据|请问)$/.test(
          x.segment,
        ),
    )
    .map((x) => x.segment);
  return [...new Set([query.slice(0, 100).toLowerCase(), ...chars, ...joined])].slice(0, 18);
}
function score(value: string, keys: string[]) {
  const lower = value.toLowerCase();
  return keys.reduce((n, k) => n + (k && lower.includes(k) ? Math.min(12, k.length) : 0), 0);
}
export function sections(content: string, keys: string[], match?: number) {
  const output: { line: number; score: number; text: string }[] = [];
  let line = 1;
  for (let start = 0; start < content.length; ) {
    let end = Math.min(start + 3200, content.length);
    if (end < content.length) {
      // Prefer a heading or paragraph boundary over cutting a paragraph,
      // table or list in half. A single very long line still has a hard cap.
      const fragment = content.slice(start, end);
      let boundary = 0;
      for (const m of fragment.matchAll(/\n(?= {0,3}#{1,6}[ \t]|[ \t]*\r?\n)/g))
        if (m.index! >= 1600) boundary = m.index! + 1;
      if (!boundary) boundary = fragment.lastIndexOf('\n') + 1;
      if (boundary > 1600) end = start + boundary;
      if (/[\uD800-\uDBFF]/.test(content[end - 1])) end--;
    }
    const text = content.slice(start, end);
    const next = line + text.split('\n').length - 1;
    if (text.trim())
      output.push({
        text,
        line,
        score:
          score(text, keys) +
          (match && match >= line && match <= next ? 20 : 0) +
          Math.min(10, score(text.match(/^ {0,3}#{1,6} .+$/gm)?.join(' ') || '', keys)),
      });
    start = end;
    line = next;
  }
  return output.sort((a, b) => b.score - a.score);
}
export async function collectNotes(
  runtime: Runtime,
  db: AppDatabase,
  input: AiInput,
  p: AiPreferences,
  local: boolean,
) {
  const sources: AiSource[] = [];
  const coverage: NonNullable<import('../../../shared/ai-contracts.js').AiPreview['coverage']> = [];
  const warnings = new Set<string>();
  if (
    input.passage &&
    (!['picked', 'note'].includes(input.scope) || !currentScope('', input.passage.id, input))
  )
    fail(400, 'AI_PASSAGE', '请先明确选择要补读的资料');
  if (input.scope === 'none') return { sources, warnings, coverage };
  if (input.scope === 'folder' && !input.folder) fail(400, 'AI_FOLDER', '请指定目录');
  const single = input.scope === 'note' || input.scope === 'selection';
  const picked = input.scope === 'picked';
  if (picked && !input.noteIds?.length) fail(400, 'AI_PICK', '请选择一至八篇笔记');
  if (single && !input.noteId) fail(400, 'AI_NOTE', '请先打开笔记');
  if (input.scope === 'selection' && !input.selection?.trim())
    fail(400, 'AI_SELECTION', '请先选择文字');
  const keys = terms(input.question);
  const folder = input.scope === 'folder' ? input.folder! : '';
  const rank = new Map<string, number>();
  const hits = new Map<string, number>();
  const broad = ['review', 'weekly', 'plan', 'organize'].includes(input.job);
  if (!picked && !single && !broad && runtime.config.indexing?.enabled !== false) {
    try {
      const found = await runtime.knowledge.search.search(webPrincipal, {
        mode: 'hybrid',
        query: input.question.slice(0, 240),
        limit: 12,
        ...(folder ? { filters: { directory: folder } } : {}),
      });
      if (found.degraded) warnings.add('语义检索未完全就绪');
      for (const [i, r] of found.results.entries()) {
        if (!allowed(r.relativePath, p, local)) continue;
        rank.set(r.noteId, 30 - i);
        const first = r.matches[0];
        if (first) hits.set(r.noteId, first.matchLine ?? first.startLine);
      }
    } catch {
      warnings.add('索引不可用，已按文件名和近期正文匹配');
    }
  }
  if (picked) for (const id of input.noteIds!) rank.set(id, 100);
  else if (single) rank.set(input.noteId!, 100);
  else {
    const candidates = db
      .prepare(
        "SELECT n.id,n.path,d.title,d.content_hash,d.mtime_ns FROM notes n LEFT JOIN document_state d ON d.note_id=n.id AND d.active=1 AND d.conflict=0 WHERE n.active=1 AND lower(n.path) LIKE '%.md' AND substr(n.path,1,length(?))=? ORDER BY cast(d.mtime_ns as integer) DESC,n.rowid DESC LIMIT 2001",
      )
      .all(folder ? folder + '/' : '', folder ? folder + '/' : '') as {
      id: string;
      path: string;
      title: string | null;
      content_hash: string | null;
      mtime_ns: string | null;
    }[];
    const duplicateCandidates = new Map<string, string>();
    let scanned = 0;
    for (const r of candidates) {
      if (!allowed(r.path, p, local)) continue;
      // Index times may be stale. Prioritize matches, then verify file mtimes below.
      if (input.report && r.mtime_ns) {
        const modified = calendarDay(new Date(Number(r.mtime_ns) / 1e6));
        if (modified >= input.report.first && modified <= input.report.last) rank.set(r.id, 100);
      }
      const relevance = score(r.path + ' ' + (r.title || ''), keys);
      if (scanned++ < 40 || relevance > 0) rank.set(r.id, (rank.get(r.id) || 0) + relevance * 2);
      // Use the index only to shortlist duplicates. Compare the actual files below.
      if (input.job === 'review' && r.content_hash) {
        const earlier = duplicateCandidates.get(r.content_hash);
        if (earlier) {
          rank.set(earlier, 80);
          rank.set(r.id, 80);
        } else duplicateCandidates.set(r.content_hash, r.id);
      }
    }
    if (candidates.length > 40 || broad) warnings.add('按相关度和近期修改选取，未逐篇检查全库');
  }
  const entries = [...rank].sort((a, b) => b[1] - a[1]).slice(0, 40);
  let bytes = 0;
  const docs: {
    id: string;
    title: string;
    path: string;
    hash: string;
    weight: number;
    parts: (ReturnType<typeof sections>[number] & {
      location?: string;
      segment?: number;
      spreadsheet?: boolean;
    })[];
    office?: boolean;
  }[] = [];
  for (const [id, weight] of entries) {
    try {
      if ((picked || (!single && !broad)) && id.startsWith('file-') && officeIdPattern.test(id)) {
        const file = readOfficeDocument(runtime.config.knowledgeRoot, id);
        const path = file.metadata.relativePath;
        if (!path || !currentScope(path, id, input) || !allowed(path, p, local))
          fail(403, 'AI_PRIVATE', '文档位于私人目录，请换用本地模型或移除该文件');
        if (bytes + file.bytes.length > 5 * 1024 * 1024)
          fail(413, 'AI_LARGE', '所选文档原件合计超过 5 MiB，请缩小范围');
        bytes += file.bytes.length;
        const parsed = await extractIndexedOfficeText(file.bytes, file.metadata.fileType, {
          signal: AbortSignal.timeout(20000),
        });
        const parts = parsed.segments
          .flatMap((seg, segment) =>
            sections(seg.text, keys).map((part) => ({
              ...part,
              location: seg.heading?.slice(0, 256),
              segment,
              spreadsheet: file.metadata.fileType === 'xlsx',
            })),
          )
          .sort((a, b) => b.score - a.score);
        if (!parts.length) fail(400, 'AI_FORMAT', '未能提取可引用文字，请检查文档和 OCR 设置');
        if (parsed.ocrIncomplete || parsed.ocrPending) warnings.add('部分扫描页尚未识别');
        docs.push({
          id,
          office: true,
          path,
          title: file.metadata.name.slice(0, 512),
          hash: file.digest,
          weight: weight + parts[0].score,
          parts,
        });
        continue;
      }
      const row = runtime.notes.row(id);
      if (!currentScope(row.path, id, input)) continue;
      if (!allowed(row.path, p, local)) {
        if (single || picked)
          fail(403, 'AI_PRIVATE', '所选资料包含私人目录笔记，请选择本机 Ollama 或移除相关笔记');
        continue;
      }
      const file = runtime.notes.readableSource(id);
      const info = statSync(file.file);
      if (info.size > 1024 * 1024 || bytes + info.size > 5 * 1024 * 1024) {
        if (single || picked)
          fail(413, 'AI_LARGE', '请选取单篇不超过 1 MiB、总共不超过 5 MiB 的普通 Markdown 笔记');
        warnings.add('部分大文件未读取');
        continue;
      }
      if (!picked && !single && input.report) {
        const modified = calendarDay(info.mtime);
        if (modified < input.report.first || modified > input.report.last) continue;
      } else if (
        !picked &&
        !single &&
        ['plan', 'weekly'].includes(input.job) &&
        info.mtimeMs < Date.now() - (input.job === 'weekly' ? 7 : 2) * 86400000
      )
        continue;
      bytes += info.size;
      const note = runtime.notes.getNote(id);
      if (note.relativePath !== row.path) fail(409, 'AI_STALE', '笔记已移动，请重试');
      if (note.documentType && note.documentType !== 'markdown') {
        if (single || picked) fail(400, 'AI_FORMAT', '请打开普通 Markdown 笔记');
        continue;
      }
      const parts =
        input.scope === 'selection'
          ? [{ text: input.selection!, line: input.line ?? 1, score: 1 }]
          : sections(note.content, keys, hits.get(id));
      if (!parts.length || (!broad && !single && !weight && !parts[0].score)) continue;
      docs.push({
        id,
        path: row.path,
        title: note.title.slice(0, 512),
        hash: hash(note.content),
        weight: weight + parts[0].score,
        parts,
      });
    } catch (e) {
      if (single || picked) throw e;
      warnings.add('部分原文暂时不可读取');
    }
  }
  if (input.job === 'review') {
    const counts = new Map<string, number>();
    for (const d of docs) counts.set(d.hash, 1 + (counts.get(d.hash) || 0));
    for (const d of docs)
      if (counts.get(d.hash)! > 1) {
        d.weight += 100;
        warnings.add('发现正文完全相同的笔记，已优先选取');
      }
  }
  docs.sort((a, b) => b.weight - a.weight);
  if (input.passage) {
    const { id, hash: expected, part } = input.passage;
    const d = docs.find((entry) => entry.id === id);
    if (!d || d.hash !== expected) fail(409, 'AI_PASSAGE', '要补读的原文已变化，请重新选择。');
    const byLocation = d.parts
      .slice()
      .sort((a, b) => (a.segment ?? 0) - (b.segment ?? 0) || a.line - b.line);
    const focus = byLocation[part - 1];
    if (!focus) fail(400, 'AI_PASSAGE', '片段超出原文范围。');
    d.parts = [focus, ...d.parts.filter((p) => p !== focus)];
    docs.splice(docs.indexOf(d), 1);
    docs.unshift(d);
    warnings.add('已将指定片段置顶，发送前请核对原文。');
  }
  const positions = new Map(
    docs.map((d) => [
      d,
      d.parts.slice().sort((a, b) => (a.segment ?? 0) - (b.segment ?? 0) || a.line - b.line),
    ]),
  );
  let remaining = 24000;
  const seenParts = new Set<string>();
  for (let depth = 0; depth < 8; depth++) {
    for (const d of docs) {
      const part = d.parts[depth];
      if (!part) continue;
      if (!single && !picked && !broad) {
        const key = hash(part.text.trim());
        if (seenParts.has(key)) {
          warnings.add('已合并重复的原文片段');
          continue;
        }
        seenParts.add(key);
      }
      if (depth === 0 && picked && part.text.length > Math.floor(24000 / docs.length)) {
        const max = Math.floor(24000 / docs.length);
        part.text = part.text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
        warnings.add('仅选取部分原文');
      }
      if (remaining < part.text.length || sources.length >= 12) {
        warnings.add('仅选取部分原文');
        continue;
      }
      remaining -= part.text.length;
      if (input.scope !== 'selection') {
        let row = coverage.find((v) => v.id === d.id);
        if (!row) {
          row = { id: d.id, title: d.title, hash: d.hash, total: d.parts.length, parts: [] };
          coverage.push(row);
        }
        row.parts.push(positions.get(d)!.indexOf(part) + 1);
      }
      let bestLine = part.line;
      if (input.scope !== 'selection') {
        let best = 0;
        for (const [offset, text] of part.text.split('\n').entries()) {
          const relevance = score(text, keys) + (hits.get(d.id) === part.line + offset ? 20 : 0);
          if (relevance > best) {
            best = relevance;
            bestLine = part.line + offset;
          }
        }
      }
      const cell = part.spreadsheet
        ? cells(part.text.split('\n')[bestLine - part.line] || '')
            .map((cell) => ({
              ...cell,
              score: score(cell.text, keys) + (keys.includes(cell.name.toLowerCase()) ? 30 : 0),
            }))
            .filter((c) => c.score > 0)
            .sort((a, b) => b.score - a.score)[0]?.name
        : undefined;
      sources.push({
        kind: d.office ? 'office' : input.scope === 'selection' ? 'selection' : 'note',
        index: sources.length + 1,
        ...(d.office
          ? { officeId: d.id, location: part.location, segment: part.segment, cell }
          : { noteId: d.id }),
        path: d.path,
        title: d.office && part.location ? d.title + ' · ' + part.location : d.title,
        text: part.text,
        ...(d.office || input.scope === 'selection' ? {} : { startLine: part.line }),
        line: bestLine,
        hash: d.hash,
      });
    }
  }
  if (docs.some((d) => d.parts.length > 8)) warnings.add('仅选取部分原文');
  return { sources, warnings, coverage };
}

// Only small, reviewable title/date projections leave To Doo. Skip references
// that cannot be attributed to an allowed note, including linked time blocks.
export function taskDigest(
  runtime: Runtime,
  db: AppDatabase,
  input: AiInput,
  p: AiPreferences,
  local: boolean,
) {
  const version = runtime.toDoo.getVersion!();
  const now = new Date(),
    period = input.report ?? reportDates(input.job === 'weekly' ? 'seven' : 'today', now);
  const first = new Date(period.first + 'T00:00:00'),
    end = new Date(period.last + 'T00:00:00');
  end.setDate(end.getDate() + 1);
  const safe = (raw: string | null) => {
    if (!raw || local || !p.privateFolders.length) return true;
    const task = JSON.parse(raw);
    const ids = [
      task.source?.noteId,
      ...(task.noteRefs || []).map((r: { noteId: string }) => r.noteId),
    ].filter(Boolean);
    return ids.every((id) => {
      const n = db.prepare('SELECT path FROM notes WHERE id=? AND active=1').get(id) as
        | { path: string }
        | undefined;
      return n && allowed(n.path, p, local);
    });
  };
  const rows = db
    .prepare(
      `SELECT t.data task, o.data occurrence FROM todo_entities o
       INNER JOIN todo_entities t ON t.id=json_extract(o.data,'$.taskId') AND t.kind='task'
       WHERE o.kind='occurrence' AND json_extract(o.data,'$.deletedAt') IS NULL
       AND json_extract(t.data,'$.deletedAt') IS NULL AND json_extract(t.data,'$.archivedAt') IS NULL
       AND ((json_extract(o.data,'$.status')='done' AND json_extract(o.data,'$.completedAt')>=@first AND json_extract(o.data,'$.completedAt')<@end)
       OR (json_extract(o.data,'$.status') IN ('todo','doing','blocked') AND (
         (@current AND coalesce(json_extract(o.data,'$.scheduledDate'),json_extract(o.data,'$.due.date'),'')<=@last)
         OR json_extract(o.data,'$.scheduledDate') BETWEEN @start AND @last
         OR json_extract(o.data,'$.due.date') BETWEEN @start AND @last
       ))) ORDER BY json_extract(o.data,'$.updatedAt') DESC,o.id LIMIT 100`,
    )
    .all({
      first: first.toISOString(),
      end: end.toISOString(),
      start: period.first,
      last: period.last,
      current: Number(period.first <= calendarDay(now) && period.last >= calendarDay(now)),
    }) as { task: string; occurrence: string }[];
  const lines: string[] = [];
  for (const row of rows) {
    if (!safe(row.task)) continue;
    const t = JSON.parse(row.task),
      o = JSON.parse(row.occurrence);
    lines.push(
      [
        o.status,
        o.titleOverride || t.title,
        o.scheduledDate && '计划 ' + o.scheduledDate,
        !o.completedAt && o.due?.date && o.due.date < calendarDay(now) && '目前已逾期',
        o.due?.date && '到期 ' + o.due.date,
        o.completedAt && '完成 ' + calendarDay(new Date(o.completedAt)),
      ]
        .filter(Boolean)
        .join(' · '),
    );
  }
  const events = db
    .prepare(
      "SELECT b.data event,t.data task FROM todo_entities b LEFT JOIN todo_entities o ON o.kind='occurrence' AND o.id=json_extract(b.data,'$.occurrenceId') LEFT JOIN todo_entities t ON t.kind='task' AND t.id=json_extract(o.data,'$.taskId') WHERE b.kind IN ('timeBlock','calendarEvent') AND json_extract(b.data,'$.deletedAt') IS NULL AND json_extract(b.data,'$.start.date') BETWEEN ? AND ? ORDER BY json_extract(b.data,'$.start.date'),json_extract(b.data,'$.start.time') LIMIT 100",
    )
    .all(period.first, period.last) as { event: string; task: string | null }[];
  for (const row of events) {
    const ev = JSON.parse(row.event);
    if (!safe(row.task) || !safe(row.event) || (ev.occurrenceId && !row.task)) continue;
    const t = row.task ? JSON.parse(row.task) : undefined;
    if (t?.deletedAt || t?.archivedAt) continue;
    lines.unshift(
      [
        '日程',
        ev.start.date,
        ev.start.time,
        ev.title || t?.title,
        ev.durationMinutes && '计划 ' + ev.durationMinutes + ' 分钟',
      ]
        .filter(Boolean)
        .join(' · '),
    );
  }
  if (input.includeFocus) {
    const summary = focusReport(db, period, Intl.DateTimeFormat().resolvedOptions().timeZone, safe);
    if (summary) lines.unshift(summary);
  }
  if (
    lines.length &&
    (rows.length === 100 || events.length === 100 || lines.join('\n').length > 6500)
  )
    lines.unshift('仅列出部分日程和任务，请勿据此推算全量完成率。');
  return {
    kind: 'tasks' as const,
    title: 'To Doo · ' + period.first + ' 至 ' + period.last + ' 的日程、完成及未完成任务',
    text: lines.join('\n').slice(0, 6500),
    hash: hash(version),
  };
}

// Each selected occurrence is a separate citation and does not opt the user into a calendar digest.
export function pickedTask(
  runtime: Runtime,
  db: AppDatabase,
  id: string,
  p: AiPreferences,
  local: boolean,
) {
  const version = runtime.toDoo.getVersion!();
  const row = db
    .prepare(
      `SELECT t.data task,o.data occurrence FROM todo_entities o
 JOIN todo_entities t ON t.kind='task' AND t.id=json_extract(o.data,'$.taskId')
 WHERE o.id=? AND o.kind='occurrence' AND json_extract(o.data,'$.deletedAt') IS NULL
 AND json_extract(t.data,'$.deletedAt') IS NULL AND json_extract(t.data,'$.archivedAt') IS NULL`,
    )
    .get(id) as { task: string; occurrence: string } | undefined;
  if (!row) fail(409, 'AI_TASK_CHANGED', '任务已删除或归档，请重新选择。');
  const t = JSON.parse(row.task) as import('../../../shared/to-doo-contracts.js').ToDooTask;
  const o = JSON.parse(
    row.occurrence,
  ) as import('../../../shared/to-doo-contracts.js').ToDooOccurrence;
  if (!local) {
    const refs = [t.source?.noteId, ...t.noteRefs.map((n) => n.noteId)];
    for (const ref of refs)
      if (ref) {
        const path = db
          .prepare('SELECT path FROM notes WHERE id=? AND active=1')
          .pluck()
          .get(ref) as string | undefined;
        if (!path || !allowed(path, p, local))
          fail(403, 'AI_PRIVATE', '所选任务关联了私人或失效笔记，请使用本机模型或移除。');
      }
  }
  const title = o.titleOverride || t.title;
  const text = [
    title,
    o.status,
    '优先级 ' + t.priority,
    t.estimateMinutes && '估时 ' + t.estimateMinutes + ' 分钟',
    o.scheduledDate && '计划 ' + o.scheduledDate,
    o.due?.date && '到期 ' + o.due.date,
    o.completedAt && '完成 ' + calendarDay(new Date(o.completedAt)),
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    kind: 'tasks' as const,
    taskId: t.id,
    occurrenceId: id,
    title: 'To Doo · ' + title,
    text,
    hash: hash(version),
  };
}

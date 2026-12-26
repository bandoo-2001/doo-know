import { statSync } from 'node:fs';
import { setImmediate as yieldToIo } from 'node:timers/promises';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { AppDatabase } from '../../../packages/core/db.js';
import { workspaceRead } from '../../../packages/core/workspace/gate.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import { terms } from '../../../packages/core/graph/analysis-content.js';
import { toDooId } from '../../../shared/to-doo-contracts.js';
import type {
  KnowledgeFact,
  KnowledgeReview,
  KnowledgeTopic,
} from '../../../shared/ai-contracts.js';
import { hash, type Runtime } from './evidence.js';
import { calendarDay } from './models.js';

const stop = new Set([
  '目前',
  '我们',
  '本次',
  '项目',
  '文件',
  '资料',
  '内容',
  '工作',
  '更新',
  '创建',
  '说明',
  'status',
  'title',
  'tags',
  'time',
  'https',
  'http',
  '期限',
  '日期',
  '状态',
  '标题',
  '标签',
  '一份',
  '关于',
  '进行',
  '中间',
  '记录',
]);
const simplify = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const facts =
  /^\s*(?:[-*+]\s+)?([\p{L}\p{N}][\p{L}\p{N} ·／/_-]{1,42})\s*[：:=]\s*(.{1,160}?)\s*$/u;
const expiry =
  /(?:截止|有效期|到期|截至|下次复核|复查日期).{0,10}?(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/;
const short = (value: string) => value.slice(0, 180).replace(/[\uD800-\uDBFF]$/, '');
export function extractReview(
  id: string,
  body: string,
  modified: number,
  age: number,
  now = Date.now(),
) {
  const words = new Map<string, KnowledgeTopic>(),
    observations: KnowledgeFact[] = [],
    issues: KnowledgeReview['issues'] = [];
  const doc = body.slice(0, 32768);
  const updated = calendarDay(new Date(modified)),
    today = calendarDay(new Date(now));
  if (now - modified > age * 86400000)
    issues.push({ id, line: 1, quote: '最后修改 ' + updated, kind: '长期未更新' });
  let fence = '';
  const lines = doc.split('\n');
  for (const [i, raw] of lines.entries()) {
    const opening = raw.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (opening) {
      if (!fence) fence = opening[1];
      else if (opening[1].startsWith(fence)) fence = '';
      continue;
    }
    if (fence || !raw.trim()) continue;
    const text = raw.slice(0, 1200);
    const quote = short(text.trim()),
      line = i + 1;
    const record = { id, line, quote };
    if (issues.length < 16) {
      if (/\b(?:TODO|FIXME|TBD)\b|待补(?:录|充|齐)|尚未确认|未填写|缺少依据|待核实/i.test(text))
        issues.push({ ...record, kind: '待补充' });
      const found = text.match(expiry);
      if (found) {
        const date = found[1] + '-' + found[2].padStart(2, '0') + '-' + found[3].padStart(2, '0');
        if (date < today && toDooDateValid(date)) issues.push({ ...record, kind: '已过标注日期' });
      }
    }
    const match = facts.exec(text);
    if (match && observations.length < 60 && !stop.has(simplify(match[1])))
      observations.push({ ...record, key: simplify(match[1]), value: simplify(match[2]) });
    for (const token of terms(text)) {
      const key = simplify(token);
      if (stop.has(key) || key.length > 30) continue;
      const previous = words.get(key);
      if (previous) previous.count++;
      else if (words.size < 1200) words.set(key, { key, line, count: 1 });
    }
  }
  const topics = [...words.values()]
    .sort((a, b) => b.count - a.count || a.line - b.line)
    .slice(0, 48);
  return {
    topics,
    observations,
    issues,
    partial: doc.length < body.length || words.size >= 1200 || lines.some((l) => l.length > 1200),
  };
}
function toDooDateValid(date: string) {
  const d = new Date(date + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === date;
}
export function conflictingFacts(observations: KnowledgeFact[]) {
  const issues: KnowledgeReview['issues'] = [];
  const prior = new Map<string, KnowledgeFact>();
  for (const item of observations) {
    const old = prior.get(item.key);
    if (!old) {
      prior.set(item.key, item);
      continue;
    }
    if (old.value !== item.value)
      issues.push({
        id: item.id,
        line: item.line,
        quote: item.quote,
        kind: '同名字段取值不同',
        other: old,
      });
    if (issues.length >= 120) break;
  }
  return issues;
}
export function registerKnowledgeReview(
  app: FastifyInstance,
  db: AppDatabase,
  runtime: () => Runtime,
) {
  const schema = z.strictObject({
    ids: z.array(toDooId).min(1).max(40),
    days: z.int().min(1).max(3650),
  });
  app.post(
    '/api/ai/knowledge-review',
    { bodyLimit: 8192, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      if (!(req as typeof req & { ownerId?: string }).ownerId)
        fail(401, 'AI_SESSION', '请重新登录');
      const { ids, days } = schema.parse(req.body);
      return workspaceRead(db, { kind: 'ai.knowledge-review' }, async () => {
        const rt = runtime(),
          out: KnowledgeReview = { docs: [], issues: [], skipped: [] };
        const observations: KnowledgeFact[] = [],
          seen = new Map<string, string>();
        let budget = 5 * 1024 * 1024;
        for (const id of new Set(ids)) {
          try {
            const source = rt.notes.readableSource(id),
              info = statSync(source.file);
            if (info.size > 512 * 1024 || info.size > budget) throw Error();
            budget -= info.size;
            const note = rt.notes.getNote(id);
            if (note.documentType && note.documentType !== 'markdown') throw Error();
            const digest = hash(note.content);
            const same = seen.get(digest);
            if (same && note.content.trim())
              (out.duplicates ??= []).push({ left: same, right: id });
            else seen.set(digest, id);
            const review = extractReview(id, note.content, info.mtimeMs, days);
            out.docs.push({ id, topics: review.topics, partial: review.partial });
            out.issues.push(...review.issues);
            observations.push(...review.observations);
          } catch {
            out.skipped.push(id);
          }
          await yieldToIo();
        }
        out.issues.push(...conflictingFacts(observations));
        return out;
      });
    },
  );
}

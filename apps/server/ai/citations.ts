import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { AppDatabase } from '../../../packages/core/db.js';
import { workspaceRead } from '../../../packages/core/workspace/gate.js';
import { readOfficeDocument } from '../../../packages/core/office/documents.js';
import { extractIndexedOfficeText } from '../../../packages/core/office/extract.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import type { Runtime } from './evidence.js';

const address = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;
export function cells(row: string) {
  const result: { name: string; text: string }[] = [];
  const positions = [...row.matchAll(/(?:^| \| )([A-Z]{1,3}[1-9][0-9]{0,6}): /g)];
  for (const [i, token] of positions.entries()) {
    result.push({
      name: token[1],
      text: row.slice(token.index! + token[0].length, positions[i + 1]?.index ?? row.length),
    });
  }
  return result;
}

export function registerOfficeCitations(
  app: FastifyInstance,
  db: AppDatabase,
  runtime: () => Runtime,
) {
  // Read through the owner's existing library context. No external model participates.
  app.post(
    '/api/ai/office-citation',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, bodyLimit: 4096 },
    async (req) => {
      if (!(req as typeof req & { ownerId?: string }).ownerId)
        fail(401, 'AI_SESSION', '请重新登录');
      const input = z
        .strictObject({
          officeId: z.string().regex(/^file-[a-f0-9]{64}$/),
          hash: z.string().regex(/^[a-f0-9]{64}$/),
          segment: z.int().nonnegative(),
          line: z.int().positive(),
          cell: z.string().regex(address).optional(),
        })
        .parse(req.body);
      return workspaceRead(db, { kind: 'ai.office-citation' }, async () => {
        const root = runtime().config.knowledgeRoot;
        const file = readOfficeDocument(root, input.officeId);
        if (file.digest !== input.hash) fail(409, 'AI_STALE', '来源文件已更新，请重新研究后定位');
        if (file.bytes.length > 5 * 1024 * 1024) fail(413, 'AI_LARGE', '文档超过引用预览范围');
        const extracted = await extractIndexedOfficeText(file.bytes, file.metadata.fileType, {
          signal: AbortSignal.timeout(20000),
        });
        const segment = extracted.segments[input.segment];
        const lines = segment?.text.split('\n');
        if (!segment || !lines || input.line > lines.length)
          fail(409, 'AI_STALE', '原文位置已变化，请重新研究');
        if (
          runtime().config.knowledgeRoot !== root ||
          readOfficeDocument(root, input.officeId).digest !== input.hash
        )
          fail(409, 'AI_STALE', '来源已变化，请重新预览');
        const first = Math.max(1, input.line - 2);
        return {
          title: file.metadata.name,
          heading: segment.heading.slice(0, 256),
          rows: lines.slice(first - 1, input.line + 2).map((text, i) => {
            const all = file.metadata.fileType === 'xlsx' ? cells(text) : [];
            const active = input.cell ? all.findIndex((c) => c.name === input.cell) : -1;
            const start = Math.max(0, active - 3);
            return {
              number: first + i,
              text: text.slice(0, 1200),
              cells: all
                .slice(start, start + 7)
                .map((c) => ({ ...c, text: c.text.slice(0, 1200) })),
              partial: all.length > 7 || text.length > 1200,
            };
          }),
        };
      });
    },
  );
}

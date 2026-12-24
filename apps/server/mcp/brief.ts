import { z } from 'zod';
import * as c from './contracts.js';

// Project only after the host has validated the full result and all paths.
// No synthetic fetch handles, implicit reads, or extra index lookups.
const detail = z
  .enum(['brief', 'full'])
  .optional()
  .describe('建议先用 brief 减少返回内容；省略或 full 保留完整结果。');
export const searchInput = c.searchInput.extend({ detail });
export const listInput = c.listInput.extend({ detail });

const hit = c.searchOutput.shape.results.element;
const briefHit = hit
  .pick({ noteId: true, title: true, relativePath: true, url: true })
  .extend({
    matchCount: z.number().int().min(0).max(3),
    line: z.number().int().optional(),
    snippet: hit.shape.matches.element.shape.snippet.optional(),
  })
  .strict();
const briefSearch = c.searchOutput
  .extend({
    detail: z.literal('brief'),
    results: z.array(briefHit).max(50),
  })
  .strict();
const briefList = c.listOutput.extend({
  detail: z.literal('brief'),
  items: z
    .array(
      c.noteInfo
        .pick({
          id: true,
          title: true,
          relativePath: true,
          sizeBytes: true,
          documentType: true,
          publication: true,
        })
        .strict(),
    )
    .max(50),
});
export const searchOutput = z.union([briefSearch, c.searchOutput]);
export const listOutput = z.union([briefList, c.listOutput]);

export function searchSummary(page: z.infer<typeof c.searchOutput>): z.infer<typeof briefSearch> {
  return {
    detail: 'brief',
    index: page.index,
    degraded: page.degraded,
    reasons: page.reasons,
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    results: page.results.map(({ noteId, title, relativePath, url, matches }) => {
      const top = matches[0];
      return {
        noteId,
        title,
        relativePath,
        ...(url ? { url } : {}),
        matchCount: matches.length,
        ...(top ? { line: top.matchLine ?? top.startLine, snippet: top.snippet } : {}),
      };
    }),
  };
}
export function listSummary(page: z.infer<typeof c.listOutput>): z.infer<typeof briefList> {
  return {
    detail: 'brief',
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    items: page.items.map(({ id, title, relativePath, sizeBytes, documentType, publication }) => ({
      id,
      title,
      relativePath,
      sizeBytes,
      ...(documentType ? { documentType } : {}),
      ...(publication ? { publication } : {}),
    })),
  };
}

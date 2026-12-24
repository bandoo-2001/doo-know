import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { NoteService } from '../../../packages/core/notes.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { workspaceRead } from '../../../packages/core/workspace/gate.js';
import { readDocumentProperties } from '../../../shared/frontmatter.js';
import { frontmatterOpening, frontmatterRange } from '../../../shared/frontmatter-range.js';
import type { NoteFields } from '../../../shared/folder-views.js';

// Folder views need only the YAML prefix, even when the body is many megabytes.
async function fields(
  source: ReturnType<NoteService['readableSource']> | undefined,
  id: string,
): Promise<NoteFields> {
  try {
    if (!source || source.expectedHash) throw Error();
    const file = await open(
      source.file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw Error();
      const size = Math.min(65537, stat.size);
      const prefix = Buffer.alloc(Math.min(2048, size));
      const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
      if (bytesRead !== prefix.length) throw Error();
      let text = prefix.toString('utf8');
      if (size > prefix.length) {
        if (!/^\uFEFF?---/.test(text)) return { id, present: false, properties: [] };
        const end = frontmatterRange(text)?.end;
        // A closing marker at the chunk boundary might be a longer line.
        if (!end || end === text.length) {
          const tail = Buffer.alloc(size - prefix.length);
          const read = await file.read(tail, 0, tail.length, prefix.length);
          if (read.bytesRead !== tail.length) throw Error();
          text = Buffer.concat([prefix, tail]).toString('utf8');
        }
      }
      const range = frontmatterRange(text);
      if (frontmatterOpening.test(text) && size > 65536 && (!range || range.end >= text.length))
        return { id, present: true, properties: [], error: '属性超过 64 KiB 或未闭合' };
      return { id, ...readDocumentProperties(text) };
    } finally {
      await file.close();
    }
  } catch {
    return { id, present: false, properties: [], error: '原文暂不可读，请打开笔记核对' };
  }
}
export function registerNoteProperties(app: FastifyInstance, db: AppDatabase, notes: NoteService) {
  app.post('/api/note-properties', async (req) => {
    const ids = z.array(z.string().min(1).max(128)).max(40).parse(req.body);
    return workspaceRead(db, { kind: 'notes.properties' }, async () => {
      const rows: NoteFields[] = [];
      const sources = notes.readableSources(ids);
      for (let i = 0; i < ids.length; i += 4) {
        rows.push(
          ...(await Promise.all(
            sources.slice(i, i + 4).map((source, j) => fields(source, ids[i + j])),
          )),
        );
      }
      return rows;
    });
  });
}

import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { validatePng } from '../../../packages/core/knowledge/diagram-artifacts.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import {
  officeFileName,
  maxOfficeFileBytes,
  validateOfficeFile,
} from '../../../packages/core/office/formats.js';
import { extractOoxmlText } from '../../../packages/core/office/extract-ooxml.js';
import {
  materialLimit,
  materialCharacters,
  materialImageLength,
  materialProblem,
  canSeePictures,
} from '../../../shared/ai-materials.js';
import type { Models } from './models.js';

export const materialsSchema = z
  .array(
    z.strictObject({
      title: z.string().trim().min(1).max(180),
      text: z.string().trim().min(1).max(materialCharacters),
      location: z.string().max(220).optional(),
      image: z.string().min(1).max(materialImageLength).optional(),
      retained: z.uuid().optional(),
    }),
  )
  .max(materialLimit)
  .superRefine((items, ctx) => {
    const message = materialProblem(items);
    if (message) ctx.addIssue({ code: 'custom', message });
    for (const item of items) {
      if (!item.image) continue;
      const bytes = Buffer.from(item.image, 'base64');
      if (bytes.toString('base64') !== item.image) fail(400, 'AI_IMAGE', '图片编码无效');
      validatePng(bytes);
      if (Math.max(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) > 2048)
        fail(413, 'AI_IMAGE', '图片长边请缩至 2048 像素以内');
    }
  });

export function companionScope(req: FastifyRequest, owner: string, binding?: string) {
  const session = (req as FastifyRequest & { ownerSessionToken?: string }).ownerSessionToken;
  if (!session || !binding) fail(409, 'AI_BINDING', '请重新登录并连接知识库');
  return createHash('sha256')
    .update(JSON.stringify([owner, session, binding]))
    .digest('hex');
}

export function registerMaterials(
  app: FastifyInstance,
  models: Models,
  owner: (req: FastifyRequest) => string,
  binding?: () => string,
) {
  // Expose only the selectable model labels. No preferences, prior messages or credentials.
  app.get('/api/ai/companion', (req) => {
    const user = owner(req),
      scope = companionScope(req, user, binding?.());
    const state = models.state(user);
    return {
      protocol: 1,
      scope,
      preferred: state.preferences.roles.chat,
      options: state.connections
        .filter((c) => c.local || c.remoteAllowed)
        .flatMap((c) =>
          c.models.map((m) => ({
            label:
              c.name +
              ' · ' +
              (m.label || m.name) +
              (canSeePictures(c.provider, m) ? ' · 视觉' : ''),
            value: c.id + '/' + m.name,
          })),
        ),
    };
  });
  // A one-shot, authenticated read. This endpoint neither creates a note nor indexes the upload.
  app.post(
    '/api/ai/document-text',
    {
      bodyLimit: maxOfficeFileBytes + 8192,
      config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
    },
    async (req) => {
      owner(req);
      const part = await req.file({
        limits: { files: 1, fields: 0, fileSize: maxOfficeFileBytes + 1 },
      });
      if (!part || part.fieldname !== 'file') fail(400, 'AI_FILE', '请选择要提取的文件');
      const { fileType } = officeFileName(part.filename);
      if (fileType === 'pdf') fail(400, 'AI_FILE', 'PDF 请在浏览器选择页面');
      const bytes = await part.toBuffer();
      if (part.file.truncated || bytes.length > maxOfficeFileBytes)
        fail(413, 'AI_FILE', '办公文档不能超过 10 MiB');
      validateOfficeFile(bytes, fileType);
      const segments = extractOoxmlText(bytes, fileType, true);
      if (!segments.length) fail(422, 'AI_FILE', '没有可提取的正文。可改用截图。');
      return { segments };
    },
  );
}

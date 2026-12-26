import type { FastifyInstance } from 'fastify';
import { HttpError } from '../../../packages/core/errors.js';
import { z } from 'zod';
function endpoint() {
  const path = process.env.DOOKNOW_TRANSCRIPTION_URL;
  if (!path || !URL.canParse(path)) return;
  const url = new URL(path);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
  )
    return;
  return url;
}
export function registerTranscription(app: FastifyInstance) {
  let running = false;
  app.get('/api/studio/transcription', async () => ({ destination: endpoint()?.origin || null }));
  app.post(
    '/api/studio/transcription',
    { bodyLimit: 25 * 1024 * 1024 + 16384 },
    async (req, reply) => {
      const url = endpoint();
      if (!url || req.headers['x-confirm-transcription'] !== url.origin)
        throw new HttpError(409, '请核对转录服务地址');
      if (running) throw new HttpError(409, '已有转录正在处理');
      running = true;
      const controller = new AbortController();
      const cancel = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      reply.raw.once('close', cancel);
      try {
        const file = await req.file({
          limits: { files: 1, fields: 0, fileSize: 25 * 1024 * 1024 },
        });
        if (
          !file ||
          !/^audio\/(?:wav|x-wav|mpeg|webm|mp4|ogg|flac|m4a|x-m4a)$|^video\/(?:webm|mp4)$/.test(
            file.mimetype,
          )
        )
          throw new HttpError(400, '请选择 WAV、MP3、MP4、WebM、OGG 或 FLAC');
        const bytes = await file.toBuffer();
        if (file.file.truncated || !bytes.length)
          throw new HttpError(413, '转录文件为空或超过 25 MB');
        const input = new FormData();
        const type = file.mimetype.split('/')[1];
        input.set(
          'file',
          new Blob([new Uint8Array(bytes)], { type: file.mimetype }),
          'meeting.' +
            (type === 'mpeg' ? 'mp3' : type === 'x-wav' ? 'wav' : type === 'x-m4a' ? 'm4a' : type),
        );
        input.set('model', process.env.DOOKNOW_TRANSCRIPTION_MODEL || 'whisper-1');
        input.set('response_format', 'json');
        const token = process.env.DOOKNOW_TRANSCRIPTION_KEY;
        if (controller.signal.aborted || reply.raw.destroyed)
          throw new HttpError(409, '转录已取消');
        const result = await fetch(url, {
          method: 'POST',
          body: input,
          headers: token ? { authorization: 'Bearer ' + token } : {},
          redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(150000)]),
        });
        if (!result.ok || !result.body) throw new HttpError(502, '转录服务暂不可用');
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = result.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if ((size += value.length) > 2 * 1024 * 1024) {
            await reader.cancel();
            throw new HttpError(413, '转录结果过长');
          }
          chunks.push(value);
        }
        return z
          .object({ text: z.string().max(500000) })
          .parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } finally {
        reply.raw.removeListener('close', cancel);
        running = false;
      }
    },
  );
}

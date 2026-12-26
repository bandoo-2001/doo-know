import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { remoteAuthGeneration } from '../../../packages/core/auth/remote-auth.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import { createToDooReminders } from '../../../packages/core/to-doo/reminders.js';
import type { ToDooNotifications } from '../../../packages/core/to-doo/notifications.js';
import type { ToDooService } from '../../../shared/to-doo-contracts.js';
import { readWatchState, runWatchCommand } from '../../../packages/core/to-doo/watch.js';

const deviceApi = '/api/to-doo/watch/v1';
const ownerApi = '/api/to-doo/watch/devices';
export const watchDeviceRoutes = new Set(
  ['/pair/start', '/pair/claim', '/state', '/command'].map((suffix) => deviceApi + suffix),
);
const pairLifetime = 300;
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const limited = (max: number) => ({
  bodyLimit: 8192,
  config: { rateLimit: { max, timeWindow: '1 minute' } },
});

export function registerWatchRoutes(
  app: FastifyInstance,
  db: AppDatabase,
  runtime: () => { toDoo: ToDooService; toDooNotifications: ToDooNotifications },
  ownerOrigin: string,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS to_doo_watch_devices (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      expires_at INTEGER,
      user_code TEXT UNIQUE,
      claim_hash TEXT UNIQUE,
      owner_id TEXT REFERENCES user(id) ON DELETE CASCADE,
      auth_generation INTEGER,
      root_identity TEXT,
      token_hash TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS to_doo_watch_reminder_access (
      device_id TEXT PRIMARY KEY REFERENCES to_doo_watch_devices(id) ON DELETE CASCADE,
      last_request TEXT, last_action TEXT
    )
  `);
  const cleanup = () =>
    db.prepare('DELETE FROM to_doo_watch_devices WHERE expires_at <= ?').run(Date.now());
  function authorize(header: string | undefined) {
    const token = /^Bearer (dkw_[A-Za-z0-9_-]{43})$/i.exec(header ?? '')?.[1];
    const bound =
      token &&
      (db
        .prepare(
          `SELECT id,device_id,last_request,last_action FROM to_doo_watch_devices
        LEFT JOIN to_doo_watch_reminder_access ON device_id=id
        WHERE token_hash=? AND auth_generation=?
        AND root_identity=(SELECT value FROM index_meta WHERE key='root_identity')`,
        )
        .get(hash(token), remoteAuthGeneration(db)) as
        | {
            id: string;
            device_id: string | null;
            last_request: string | null;
            last_action: string | null;
          }
        | undefined);
    if (!bound) throw new HttpError(401, '手表未配对或授权已失效');
    return { device: bound, service: runtime().toDoo };
  }

  // Reuse the same overdue, quiet-hour and occurrence checks as the web client.
  // Only the visible, current task/habit title and delivery identity reach the watch.
  function watchReminders(service: ToDooService) {
    const feed = createToDooReminders(service, { db }).pending();
    const formatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone: feed.timeZone,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const snapshot = service.snapshot({
      all: true,
      kinds: ['task', 'occurrence', 'list', 'habit'],
    });
    const lists = new Set(
      snapshot.lists.filter((l) => !l.archivedAt && !l.deletedAt).map((l) => l.id),
    );
    const names = new Map(
      snapshot.habits
        .filter((h) => !h.deletedAt && (!h.listId || h.listId === 'inbox' || lists.has(h.listId)))
        .map((h) => [h.id, h.name]),
    );
    const tasks = new Map(
      snapshot.tasks
        .filter(
          (t) =>
            !t.deletedAt &&
            !t.archivedAt &&
            (!t.listId || t.listId === 'inbox' || lists.has(t.listId)),
        )
        .map((t) => [t.id, t.title]),
    );
    const periods = new Map(
      snapshot.occurrences
        .filter((o) => !o.deletedAt && ['todo', 'doing', 'blocked'].includes(o.status))
        .map((o) => [o.id, o]),
    );
    const seen = new Set<string>();
    return feed.reminders
      .flatMap((card) => {
        const event = card.event;
        if (seen.has(event.id)) return [];
        seen.add(event.id);
        const period = card.occurrenceId ? periods.get(card.occurrenceId) : undefined;
        const title =
          event.sourceType === 'habit'
            ? names.get(event.sourceId)
            : event.sourceType === 'task' && period && tasks.has(period.taskId)
              ? period.titleOverride || tasks.get(period.taskId)
              : undefined;
        if (!title) return [];
        return [
          {
            id: event.id,
            revision: event.revision,
            title: Array.from(title).slice(0, 80).join(''),
            type: event.sourceType,
            time: formatter.format(new Date(event.snoozedUntil || event.scheduledAt)),
          },
        ];
      })
      .slice(0, 12);
  }

  app.post(deviceApi + '/pair/start', limited(8), async (req) => {
    z.object({})
      .strict()
      .parse(req.body ?? {});
    cleanup();
    const pending = db
      .prepare('SELECT COUNT(*) AS count FROM to_doo_watch_devices WHERE expires_at IS NOT NULL')
      .get() as { count: number };
    if (pending.count >= 256) throw new HttpError(429, '配对请求过多，请稍后再试');
    const userCode = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
    const deviceCode = randomBytes(32).toString('base64url');
    db.prepare(
      `INSERT INTO to_doo_watch_devices (id, created_at, expires_at, user_code, claim_hash)
      VALUES (?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      new Date().toISOString(),
      Date.now() + pairLifetime * 1000,
      userCode,
      hash(deviceCode),
    );
    return { userCode, deviceCode, expiresIn: pairLifetime };
  });
  app.post(deviceApi + '/pair/claim', limited(40), async (req) => {
    const { deviceCode } = z
      .object({ deviceCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
      .strict()
      .parse(req.body);
    return db
      .transaction(() => {
        const request = db
          .prepare(
            `SELECT id, owner_id, auth_generation,
              root_identity=(SELECT value FROM index_meta WHERE key='root_identity') AS same_root
              FROM to_doo_watch_devices
        WHERE claim_hash=? AND expires_at>?`,
          )
          .get(hash(deviceCode), Date.now()) as
          | {
              id: string;
              owner_id: string | null;
              auth_generation: number | null;
              same_root: number | null;
            }
          | undefined;
        if (!request) throw new HttpError(410, '配对码已过期或已使用');
        if (!request.owner_id) return { status: 'pending' };
        if (!request.same_root || request.auth_generation !== remoteAuthGeneration(db))
          throw new HttpError(410, '授权已失效，请重新配对');
        runtime();
        const token = 'dkw_' + randomBytes(32).toString('base64url');
        db.prepare(
          `UPDATE to_doo_watch_devices SET token_hash=?, expires_at=NULL, claim_hash=NULL
        WHERE id=?`,
        ).run(hash(token), request.id);
        return { status: 'paired', token };
      })
      .immediate();
  });

  app.post(ownerApi + '/approve', limited(10), async (req) => {
    if (req.headers.origin !== ownerOrigin) throw new HttpError(403, '请在当前站点确认手表配对');
    const { userCode } = z
      .object({
        userCode: z
          .string()
          .trim()
          .max(12)
          .transform((value) => value.toUpperCase().replace(/[ -]/g, ''))
          .pipe(z.string().regex(/^[A-HJ-NP-Z2-9]{8}$/)),
      })
      .strict()
      .parse(req.body);
    const row = db
      .prepare(
        `UPDATE to_doo_watch_devices SET owner_id=?, auth_generation=?,
          root_identity=(SELECT value FROM index_meta WHERE key='root_identity'), user_code=NULL
      WHERE user_code=? AND expires_at>? AND owner_id IS NULL RETURNING id`,
      )
      .get((req as { ownerId?: string }).ownerId, remoteAuthGeneration(db), userCode, Date.now());
    if (!row) throw new HttpError(404, '配对码无效或已过期');
    return row;
  });
  app.get(ownerApi, async (req) => {
    cleanup();
    const devices = db
      .prepare(
        `SELECT id, created_at AS createdAt, device_id FROM to_doo_watch_devices
          LEFT JOIN to_doo_watch_reminder_access ON device_id=id
      WHERE owner_id=? AND auth_generation=?
        AND root_identity=(SELECT value FROM index_meta WHERE key='root_identity') ORDER BY created_at DESC`,
      )
      .all((req as { ownerId?: string }).ownerId, remoteAuthGeneration(db)) as {
      id: string;
      createdAt: string;
      device_id: string | null;
    }[];
    return {
      devices: devices.map(({ id, createdAt, device_id }) => ({
        id,
        createdAt,
        ...(device_id ? { reminders: true } : {}),
      })),
    };
  });
  app.put<{ Params: { id: string } }>(ownerApi + '/:id/reminders', async (req) => {
    if (req.headers.origin !== ownerOrigin) throw new HttpError(403, '请在当前站点确认手表提醒');
    const id = z.uuid().parse(req.params.id),
      { enabled } = z.strictObject({ enabled: z.boolean() }).parse(req.body);
    const allowed = db
      .prepare(
        `SELECT 1 FROM to_doo_watch_devices WHERE id=? AND owner_id=? AND token_hash IS NOT NULL
      AND auth_generation=? AND root_identity=(SELECT value FROM index_meta WHERE key='root_identity')`,
      )
      .get(id, (req as { ownerId?: string }).ownerId, remoteAuthGeneration(db));
    if (!allowed) throw new HttpError(404, '请先完成手表配对，再刷新设备列表');
    if (enabled)
      db.prepare('INSERT OR IGNORE INTO to_doo_watch_reminder_access(device_id) VALUES (?)').run(
        id,
      );
    else db.prepare('DELETE FROM to_doo_watch_reminder_access WHERE device_id=?').run(id);
    return { enabled };
  });
  app.delete<{ Params: { id: string } }>(ownerApi + '/:id', async (req) => {
    const { changes } = db
      .prepare('DELETE FROM to_doo_watch_devices WHERE id=? AND owner_id=?')
      .run(z.uuid().parse(req.params.id), (req as { ownerId?: string }).ownerId);
    if (!changes) throw new HttpError(404, '未找到这台手表');
    return { ok: true };
  });
  app.get(deviceApi + '/state', limited(90), async (req) => {
    const { device, service } = authorize(req.headers.authorization);
    const state = readWatchState(service, req.query);
    if (!device.device_id) return state;
    return { ...state, reminders: watchReminders(service) };
  });
  app.post(deviceApi + '/command', limited(60), async (req) => {
    const { device, service } = authorize(req.headers.authorization);
    if ((req.body as { action?: string } | null)?.action !== 'acknowledge_reminder')
      return runWatchCommand(service, req.body);
    if (!device.device_id) throw new HttpError(403, '当前设备未开启提醒');
    const identity = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
    const command = z
      .strictObject({
        action: z.literal('acknowledge_reminder'),
        requestId: identity,
        payload: z.strictObject({ id: identity, expectedRevision: identity }),
      })
      .parse(req.body);
    const { id, expectedRevision } = command.payload;
    const requestId = 'watch_rem_' + hash(device.id + ':' + command.requestId);
    const fingerprint = hash(JSON.stringify([id, expectedRevision]));
    if (device.last_request === requestId) {
      if (device.last_action !== fingerprint) throw new HttpError(409, '请求内容有变，请刷新手表');
      return { ok: true, replayed: true };
    }
    if (
      !watchReminders(service).some((item) => item.id === id && item.revision === expectedRevision)
    )
      throw new HttpError(409, '提醒已变化，请刷新手表');
    runtime().toDooNotifications.action(id, { action: 'acknowledge', requestId, expectedRevision });
    db.prepare(
      'UPDATE to_doo_watch_reminder_access SET last_request=?,last_action=? WHERE device_id=?',
    ).run(requestId, fingerprint, device.id);
    return { ok: true, replayed: false };
  });
}

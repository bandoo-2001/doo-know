import type { FastifyRequest } from 'fastify';

// Both settings are opt-in, per installation. Never grant a wildcard parent.
export function deskFrameConfig(origin?: string, parents?: string) {
  if (!origin || !parents) return;
  const hosts = parents.trim().split(/\s+/);
  for (const item of [origin, ...hosts]) {
    const parsed = URL.parse(item);
    if (!parsed || parsed.protocol !== 'https:' || parsed.origin !== item || item.includes('*'))
      throw new Error('工作台必须配置明确的 HTTPS 来源');
  }
  return { origin, host: new URL(origin).host, ancestors: hosts.join(' ') };
}
const deskEndpoints = new Set([
  '/api/auth/sign-in/username', '/api/auth/get-session', '/api/auth/change-password',
  '/api/auth/sign-out', '/api/security/csrf',
]);
export function deskCookie(req: Pick<FastifyRequest,'url'|'headers'|'method'>, origin: string) {
  return req.headers['x-dooknow-workspace'] === '1' &&
    req.headers['sec-fetch-site'] === 'same-origin' &&
    (req.method === 'GET' || req.headers.origin === origin) &&
    deskEndpoints.has(req.url.split('?')[0]);
}
export function cookieForDesk(cookie: string) {
  if (!/;\s*HttpOnly(?:;|$)/i.test(cookie) || /;\s*Domain=/i.test(cookie)) return cookie;
  return cookie.replace(/;\s*SameSite=[^;]*/ig,'').replace(/;\s*Partitioned(?=;|$)/ig,'') +
    '; SameSite=None; Partitioned';
}

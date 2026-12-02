import type { AppConfig } from '../../../shared/contracts.js';
import type { HostConfig } from '../../../shared/platform-contracts.js';

type RequestOriginConfig = Pick<HostConfig, 'origin' | 'allowedOrigins' | 'autoAllowedOrigins'>;
type OriginRequest = {
  headers: { host?: string; origin?: string; 'x-forwarded-proto'?: string | string[] };
  protocol: string;
  raw: { socket: { remoteAddress?: string } };
};

export function normalizeAllowedOrigins(origin: string, additional: unknown = []): string[] {
  if (!Array.isArray(additional) || additional.some((value) => typeof value !== 'string'))
    throw new Error('允许访问地址必须为完整来源列表');
  const values = [origin, ...additional] as string[];
  for (const value of values) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error('允许访问地址必须为完整来源，不含路径或通配符');
    }
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.origin !== value ||
      parsed.hostname.includes('*')
    )
      throw new Error('允许访问地址必须为完整来源，不含路径或通配符');
  }
  return [...new Set(values)];
}

export function allowedOrigins(config: Pick<AppConfig, 'origin' | 'allowedOrigins'>): string[] {
  return normalizeAllowedOrigins(config.origin, config.allowedOrigins);
}

export function requestOrigin(request: OriginRequest): string | undefined {
  const host = request.headers.host;
  if (!host || /[\s/\\?#@,%]/.test(host)) return;
  const peer = request.raw.socket.remoteAddress;
  // A local TLS terminator may supply the scheme. Never use forwarded hosts,
  // or forwarded schemes from a direct network client.
  const loopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const protocol =
    loopback && request.headers['x-forwarded-proto'] === 'https' ? 'https' : request.protocol;
  if (protocol !== 'http' && protocol !== 'https') return;
  try {
    return new URL(`${protocol}://${host}`).origin;
  } catch {
    return;
  }
}

export function matchingRequestOrigin(
  config: RequestOriginConfig,
  request: OriginRequest,
): string | undefined {
  if (!config.autoAllowedOrigins) return;
  const origin = requestOrigin(request);
  if (
    origin &&
    origin === request.headers.origin &&
    (!config.origin.startsWith('https:') || origin.startsWith('https:'))
  )
    return origin;
}

export function isAllowedOrigin(config: RequestOriginConfig, request: OriginRequest): boolean {
  const origin = request.headers.origin;
  return (
    typeof origin === 'string' &&
    (allowedOrigins(config).includes(origin) || matchingRequestOrigin(config, request) === origin)
  );
}

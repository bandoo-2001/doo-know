import { describe, it, expect } from 'vitest';
import { createFixture, loginFixtureOwner, origin, testPassword } from './support/fixture.js';
import { initializeOwner, resetOwnerPassword } from '../apps/server/auth.js';
import { openDatabase } from '../packages/core/db.js';
import { hashPassword } from 'better-auth/crypto';
describe('single owner authentication', () => {
  it('rejects anonymous access to every private surface', async () => {
    const f = await createFixture();
    try {
      for (const url of [
        '/api/tree',
        '/api/notes',
        '/api/search?q=x',
        '/api/trash',
        '/api/notes/unknown/revisions',
        '/api/assets/unknown',
      ])
        expect((await f.app.inject({ url })).statusCode).toBe(401);
    } finally {
      await f.close();
    }
  });
  it('logs in and revokes the old session on logout', async () => {
    const f = await createFixture();
    try {
      const h = await loginFixtureOwner(f);
      expect((await f.app.inject({ url: '/api/tree', headers: h })).statusCode).toBe(200);
      expect(
        (await f.app.inject({ method: 'POST', url: '/api/auth/sign-out', headers: h, payload: {} }))
          .statusCode,
      ).toBe(200);
      expect((await f.app.inject({ url: '/api/tree', headers: h })).statusCode).toBe(401);
    } finally {
      await f.close();
    }
  });
  it('blocks sign up, wrong passwords and foreign origin', async () => {
    const f = await createFixture();
    try {
      await loginFixtureOwner(f);
      const bad = await f.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/username',
        headers: { origin },
        payload: { username: 'owner', password: 'wrong-password' },
      });
      expect(bad.statusCode).toBe(401);
      for (const url of ['/api/auth/sign-up/email', '/api/auth/sign-in/email'])
        expect(
          (
            await f.app.inject({
              method: 'POST',
              url,
              headers: { origin },
              payload: { email: 'other@example.invalid', password: testPassword, name: 'other' },
            })
          ).statusCode,
        ).toBe(404);
      expect(
        (
          await f.app.inject({
            method: 'POST',
            url: '/api/auth/sign-in/username',
            headers: { origin: 'http://evil.invalid' },
            payload: { username: 'owner', password: testPassword },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await f.close();
    }
  });
  it('requires both origin and csrf for writes', async () => {
    const f = await createFixture();
    try {
      const h = await loginFixtureOwner(f);
      expect(
        (
          await f.app.inject({
            method: 'POST',
            url: '/api/folders',
            headers: { cookie: h.cookie, origin },
            payload: { parent: '00-Inbox', name: 'test' },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await f.close();
    }
  });

  it('allows detected HTTP and local HTTPS proxy origins while protecting sessions and writes', async () => {
    const f = await createFixture({ autoAllowedOrigins: true });
    const browser = { host: 'know.example.invalid', origin: 'https://know.example.invalid', 'x-forwarded-proto': 'https' };
    const signIn = { username: 'owner', password: testPassword };
    try {
      await initializeOwner(f.config, 'owner', testPassword);
      const direct = await f.app.inject({
        method: 'POST', url: '/api/auth/sign-in/username', remoteAddress: '192.0.2.10',
        headers: { host: 'server.lan:5173', origin: 'http://server.lan:5173' }, payload: signIn,
      });
      expect(direct.statusCode, direct.body).toBe(200);
      expect(direct.cookies[0].secure).toBeFalsy();

      const login = await f.app.inject({
        method: 'POST', url: '/api/auth/sign-in/username', remoteAddress: '127.0.0.1',
        headers: browser, payload: signIn,
      });
      expect(login.statusCode, login.body).toBe(200);
      expect(login.cookies[0].secure).toBe(true);
      const session = login.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
      const csrf = await f.app.inject({
        url: '/api/security/csrf', remoteAddress: '127.0.0.1',
        headers: { ...browser, cookie: session },
      });
      expect(csrf.statusCode, csrf.body).toBe(200);
      expect(csrf.cookies[0].secure).toBe(true);
      const cookies = [session, ...csrf.cookies.map(({ name, value }) => `${name}=${value}`)].join('; ');
      const write = {
        method: 'POST' as const, url: '/api/folders', remoteAddress: '127.0.0.1',
        payload: { parent: '00-Inbox', name: 'same-origin' },
      };
      expect((await f.app.inject({ ...write, headers: { ...browser, cookie: cookies } })).statusCode).toBe(403);
      const written = await f.app.inject({
        ...write, headers: { ...browser, cookie: cookies, 'x-csrf-token': csrf.json().token },
      });
      expect(written.statusCode, written.body).toBe(201);

      for (const headers of [
        browser,
        { ...browser, origin: 'http://evil.invalid', 'x-forwarded-host': 'evil.invalid' },
        { ...browser, origin: 'null' },
      ]) {
        const rejected = await f.app.inject({
          method: 'POST', url: '/api/auth/sign-in/username', remoteAddress: '192.0.2.10',
          headers, payload: signIn,
        });
        expect(rejected.statusCode, rejected.body).toBe(403);
        expect(rejected.json().error).toBe('请求来源不被允许');
      }
      expect((await f.app.inject({
        ...write, headers: { ...browser, origin: 'https://evil.invalid', cookie: cookies, 'x-csrf-token': csrf.json().token },
      })).statusCode).toBe(403);
    } finally {
      await f.close();
    }
  });

  it('keeps an explicit allowlist or HTTPS-only origin restricted', async () => {
    for (const config of [{ autoAllowedOrigins: false }, { autoAllowedOrigins: true, origin: 'https://know.example.invalid' }]) {
      const f = await createFixture(config);
      try {
        const result = await f.app.inject({
          method: 'POST', url: '/api/auth/sign-in/username',
          headers: { host: 'server.lan', origin: 'http://server.lan' },
          payload: { username: 'owner', password: testPassword },
        });
        expect(result.statusCode).toBe(403);
        expect(result.json().error).toBe('请求来源不被允许');
      } finally {
        await f.close();
      }
    }
  });
});

it('rejects short initialization, reset and web changes while retaining an existing short-password login', async () => {
  const f = await createFixture();
  try {
    await expect(initializeOwner(f.config, 'owner', '1234567')).rejects.toThrow('密码至少需要 8 个字符');
    const headers = await loginFixtureOwner(f);
    await expect(resetOwnerPassword(f.config, '1234567')).rejects.toThrow('密码至少需要 8 个字符');
    expect((await f.app.inject({ url: '/api/tree', headers })).statusCode).toBe(200);
    const changed = await f.app.inject({ method: 'POST', url: '/api/auth/change-password', headers,
      payload: { currentPassword: testPassword, newPassword: '1234567' } });
    expect(changed.statusCode).toBe(400);
    expect(changed.json().code).toBe('PASSWORD_TOO_SHORT');
    // Reproduce an account created before the policy update without bypassing the new initializer.
    const db = openDatabase(f.dataRoot);
    try { db.prepare("UPDATE account SET password=? WHERE providerId='credential'").run(await hashPassword('old')); }
    finally { db.close(); }
    const login = await f.app.inject({ method: 'POST', url: '/api/auth/sign-in/username',
      headers: { origin }, payload: { username: 'owner', password: 'old' } });
    expect(login.statusCode).toBe(200);
    await resetOwnerPassword(f.config, '12345678');
    expect((await f.app.inject({ method: 'POST', url: '/api/auth/sign-in/username',
      headers: { origin }, payload: { username: 'owner', password: '12345678' } })).statusCode).toBe(200);
  } finally { await f.close(); }
});

it('local password reset revokes sessions and prevents a second owner', async () => {
  const f = await createFixture();
  try {
    const h = await loginFixtureOwner(f);
    const { resetOwnerPassword, initializeOwner } = await import('../apps/server/auth.js');
    await expect(initializeOwner(f.config, 'second', testPassword)).rejects.toThrow('账号已存在');
    await resetOwnerPassword(f.config, 'New-Fixture-Password-123');
    expect((await f.app.inject({ url: '/api/tree', headers: h })).statusCode).toBe(401);
    expect(
      (
        await f.app.inject({
          method: 'POST',
          url: '/api/auth/sign-in/username',
          headers: { origin },
          payload: { username: 'owner', password: testPassword },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await f.app.inject({
          method: 'POST',
          url: '/api/auth/sign-in/username',
          headers: { origin },
          payload: { username: 'owner', password: 'New-Fixture-Password-123' },
        })
      ).statusCode,
    ).toBe(200);
  } finally {
    await f.close();
  }
});

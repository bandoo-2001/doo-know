import { expect, it } from 'vitest';
import { createFixture, testPassword } from './support/fixture.js';
import { initializeOwner } from '../apps/server/auth.js';

it('logs in, saves and logs out in production regardless of the request Origin', async () => {
  const origins = ['https://proxy.example', undefined, 'null'];
  const f = await createFixture({ environment: 'production', origin: 'https://canonical.example' });
  try {
    await initializeOwner(f.config, 'owner', testPassword);
    for (const [index, origin] of origins.entries()) {
      const source = { host: 'another-host.example', ...(origin === undefined ? {} : { origin }) };
      const login = await f.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/username',
        headers: source,
        payload: { username: 'owner', password: testPassword },
      });
      expect(login.statusCode, login.body).toBe(200);
      let cookie = login.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const csrf = await f.app.inject({ url: '/api/security/csrf', headers: { cookie } });
      cookie += '; ' + csrf.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const headers = { ...source, cookie, 'x-csrf-token': csrf.json().token };
      expect(
        (
          await f.app.inject({
            method: 'POST',
            url: '/api/folders',
            headers: { ...source, cookie },
            payload: { parent: '00-Inbox', name: `missing-csrf-${index}` },
          })
        ).statusCode,
      ).toBe(403);
      const write = await f.app.inject({
        method: 'POST',
        url: '/api/folders',
        headers,
        payload: { parent: '00-Inbox', name: `alias-${index}` },
      });
      expect(write.statusCode, write.body).toBe(201);
      expect(
        (await f.app.inject({ method: 'POST', url: '/api/auth/sign-out', headers, payload: {} }))
          .statusCode,
      ).toBe(200);
      expect((await f.app.inject({ url: '/api/tree', headers: { cookie } })).statusCode).toBe(401);
    }
    const callback = await f.app.inject({
      method: 'POST', url: '/api/auth/sign-in/username',
      payload: { username: 'owner', password: testPassword, callbackURL: 'https://other.example' },
    });
    expect(callback.statusCode).toBe(403);
    expect(callback.json().code).toBe('INVALID_CALLBACK_URL');
  } finally {
    await f.close();
  }
});

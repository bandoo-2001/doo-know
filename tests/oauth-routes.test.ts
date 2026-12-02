import { it, expect } from 'vitest';
import { createFixture, loginFixtureOwner } from './support/fixture.js';
it('serves fixed OAuth discovery and public client registration while protecting cookie consent', async () => {
  const f = await createFixture();
  try {
    const metadata = await f.app.inject({ url: '/.well-known/oauth-authorization-server/api/auth' });
    expect(metadata.statusCode).toBe(200);
    expect(metadata.json().issuer).toBe(f.config.origin + '/api/auth');
    expect(metadata.json()).toMatchObject({
      authorization_response_iss_parameter_supported: true,
      code_challenge_methods_supported: ['S256'],
      registration_endpoint: f.config.origin + '/api/auth/oauth2/register',
    });
    expect(metadata.json().token_endpoint_auth_methods_supported).toContain('none');
    const resource = await f.app.inject({ url: '/.well-known/oauth-protected-resource/mcp' });
    expect(resource.statusCode).toBe(200); expect(resource.json().resource).toBe(f.config.origin + '/mcp');
    expect(resource.json().authorization_servers).toEqual([metadata.json().issuer]);
    const headers = await loginFixtureOwner(f);
    const enabled = await f.app.inject({
      method: 'PUT', url: '/api/platform/mcp/enabled', headers, payload: { enabled: true },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
    const client = await f.app.inject({ method: 'POST', url: '/api/auth/oauth2/register',
      payload: { client_name: 'fixture', redirect_uris: ['https://client.example/callback'], token_endpoint_auth_method: 'none', scope: 'knowledge:read offline_access' } });
    expect(client.statusCode, client.body).toBe(201);
    expect((await f.app.inject({ method: 'POST', url: '/api/platform/mcp/oauth/consent',
      headers: { cookie: headers.cookie, origin: f.config.origin }, payload: {} })).statusCode).toBe(403);
    expect((await f.app.inject({ method: 'POST', url: '/api/auth/sign-up/email', payload: {} })).statusCode).toBe(404);
  } finally { await f.close(); }
});

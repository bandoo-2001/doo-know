import { expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  Client as NextClient,
  StreamableHTTPClientTransport as NextHTTPTransport,
} from '@modelcontextprotocol/client';
import { request as httpRequest } from 'node:http';
import { createFixture, loginFixtureOwner } from './support/fixture.js';
import { createAuth } from '../apps/server/auth.js';
import { openDatabase } from '../packages/core/db.js';
import { oauthGrantStore } from '../apps/server/platform/oauth-grants.js';
import { currentToDooInstanceId } from '../packages/core/auth/permissions.js';
import { verifyMcpToDooWorkflow } from '../scripts/support/verify-mcp-to-doo-workflow.js';

async function connectedFixture(options: { toDoo?: boolean } = {}) {
  const f = await createFixture();
  let db: ReturnType<typeof openDatabase> | undefined;
  try {
    const headers = await loginFixtureOwner(f);
    const post = (url: string, payload: Record<string, unknown> = {}) =>
      f.app.inject({ method: 'POST', url, headers, payload });
    const { mcp } = (await f.app.inject({ url: '/api/platform/features', headers })).json();
    expect(mcp.config).toMatchObject({ oauthEnabled: true, apiKeyEnabled: true });
    expect(mcp.config).not.toHaveProperty('tunnelToken');
    let configVersion = mcp.configVersion;
    const switchMcp = (enabled: boolean) =>
      f.app.inject({ method: 'PUT', url: '/api/platform/mcp/enabled', headers, payload: { enabled } });
    const configure = async (values: Record<string, unknown>) => {
      const response = await f.app.inject({
        method: 'PUT',
        url: '/api/platform/mcp/config',
        headers,
        payload: { configVersion, values },
      });
      expect(response.statusCode, response.body).toBe(200);
      configVersion = response.json().configVersion;
    };
    const inventory = await f.app.inject({ url: '/api/platform/mcp/permissions', headers });
    expect(inventory.statusCode, inventory.body).toBe(200);
    const permissionPolicy = inventory.json().policy;
    db = openDatabase(f.dataRoot);
    const owner = (db.prepare('SELECT id FROM user').get() as { id: string }).id;
    if (options.toDoo)
      permissionPolicy.domains['to-doo'] = {
        enabled: true,
        ownerId: owner,
        instanceId: currentToDooInstanceId(db),
        actions: ['read', 'write', 'share', 'integrations'],
        resources: { mode: 'all' },
      };
    await configure({
      permissionPolicy,
      ...(options.toDoo
        ? {
            toDooDomains: [
              'tasks',
              'records',
              'focus',
              'habits',
              'anniversaries',
              'calendar',
              'statistics',
              'settings',
            ],
          }
        : {}),
    });
    expect((await switchMcp(true)).statusCode).toBe(200);
    const created = await post('/api/platform/mcp/api-clients', {
      name: 'HTTP fixture',
      permissionPolicy,
      expiresAt: null,
    });
    expect(created.statusCode, created.body).toBe(200);
    const apiKey = created.json().key as string;
    const auth = await createAuth(f.config, db);
    const grant = oauthGrantStore(db).approveV2(owner, 'transport-oauth-fixture', permissionPolicy);
    const now = Math.floor(Date.now() / 1000);
    const { token: oauthToken } = await auth.api.signJWT({
      body: {
        payload: {
          sub: owner,
          client_id: grant.clientId,
          iat: now,
          exp: now + 300,
          scope:
            'knowledge:read' +
            (options.toDoo ? ' to-doo:read to-doo:write to-doo:share to-doo:integrations' : ''),
          dk_grant_id: grant.id,
          dk_grant_version: grant.version,
          iss: f.config.origin + '/api/auth',
          aud: f.config.origin + '/mcp',
        },
      },
    });
    const address = await f.app.listen({ host: '127.0.0.1', port: 0 });
    // Connect to the ephemeral listener regardless of the public request URL.
    const httpFetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const request = new Request(input, init);
      const body =
        request.method === 'GET' || request.method === 'HEAD'
          ? undefined
          : Buffer.from(await request.arrayBuffer());
      return new Promise((resolve, reject) => {
        const target = new URL(request.url);
        const network = httpRequest(
          address + target.pathname + target.search,
          {
            method: request.method,
            headers: {
              ...Object.fromEntries(request.headers),
              host: request.headers.get('host') ?? target.host,
            },
            signal: request.signal,
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
            response.on('error', reject);
            response.on('end', () => {
              const responseHeaders = new Headers();
              for (const [name, value] of Object.entries(response.headers)) {
                if (Array.isArray(value))
                  for (const item of value) responseHeaders.append(name, item);
                else if (value !== undefined) responseHeaders.set(name, value);
              }
              const status = response.statusCode || 500;
              resolve(
                new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), {
                  status,
                  headers: responseHeaders,
                }),
              );
            });
          },
        );
        network.setTimeout(10000, () =>
          network.destroy(new Error('Fixture MCP request timed out')),
        );
        network.on('error', reject);
        network.end(body);
      });
    };
    const rpc = (
      path: string,
      token: string,
      body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      extra: Record<string, string> = {},
    ) =>
      httpFetch(f.config.origin + path, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...extra,
        },
        body: JSON.stringify(body),
      });
    return {
      f,
      headers,
      post,
      configure,
      switchMcp,
      apiKey,
      apiClient: created.json().client,
      permissionPolicy,
      oauthToken,
      httpFetch,
      rpc,
      address,
      close: async () => {
        db?.close();
        await f.close();
      },
    };
  } catch (error) {
    db?.close();
    await f.close();
    throw error;
  }
}

it('serves both packaged MCP endpoints through the SDK with independent authentication and live tool permissions', async () => {
  const fixture = await connectedFixture();
  const { f, apiKey, oauthToken, rpc } = fixture;
  try {
    for (const [path, token] of [
      ['/mcp', oauthToken],
      ['/mcp/api-key', apiKey],
    ]) {
      const client = new Client({ name: 'transport-sdk-fixture', version: '1' });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(f.config.origin + path), {
            fetch: fixture.httpFetch,
            requestInit: { headers: { authorization: 'Bearer ' + token } },
          }),
        );
        expect(client.getServerVersion()).toMatchObject({ name: 'doo-know', version: '2.0.5' });
        const names: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await client.listTools(cursor ? { cursor } : {});
          expect(
            Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 1, result: page })),
          ).toBeLessThanOrEqual(65536);
          names.push(...page.tools.map((tool) => tool.name));
          cursor = page.nextCursor;
        } while (cursor);
        expect(names).toEqual(
          expect.arrayContaining([
            'list_notes',
            'get_mcp_context',
            'create_note',
            'publish_blog_post',
            'query_to_doos',
          ]),
        );
        expect(new Set(names).size).toBe(names.length);
        expect(await client.callTool({ name: 'list_notes', arguments: {} })).toMatchObject({
          structuredContent: { data: { items: [] } },
        });
        expect(
          await client.callTool({
            name: 'create_note',
            arguments: {
              directory: '00-Inbox',
              fileName: 'denied.md',
              content: 'private-body',
              requestId: 'denied-request',
            },
          }),
        ).toMatchObject({
          isError: true,
          structuredContent: {
            error: { code: 'INSUFFICIENT_SCOPE', requiredScope: 'knowledge:write' },
          },
        });
      } finally {
        await client.close();
      }
    }
    const apiOnOAuth = await rpc('/mcp', apiKey);
    expect(apiOnOAuth.status).toBe(401);
    expect(apiOnOAuth.headers.get('www-authenticate')).toContain(
      '/.well-known/oauth-protected-resource/mcp',
    );
    const oauthOnApi = await rpc('/mcp/api-key', oauthToken);
    expect(oauthOnApi.status).toBe(401);
    expect(oauthOnApi.headers.get('www-authenticate')).toBe('Bearer realm="DooKnow MCP API Key"');
    expect(oauthOnApi.headers.get('cache-control')).toBe('no-store');
    const logs = await fixture.post('/api/platform/mcp/actions', {
      kind: 'provider',
      id: 'mcp.calls',
      input: {},
    });
    expect(logs.json().items.some((row: any) => row.tool === 'list_notes')).toBe(true);
    expect(JSON.stringify(logs.json())).not.toContain(apiKey);
    expect(JSON.stringify(logs.json())).not.toContain('private-body');
    const status = await fixture.post('/api/platform/mcp/actions', {
      kind: 'provider',
      id: 'mcp.status',
      input: {},
    });
    expect(status.json().connection).toMatchObject({
      oauth: { ready: false },
      apiKey: { ready: true, address: f.config.origin + '/mcp/api-key' },
    });
    expect(status.json().connection).not.toHaveProperty('tunnel');
    expect(status.json().clients).toHaveLength(1);
  } finally {
    await fixture.close();
  }
}, 60000);

it('switches discovery profiles on both transports without changing the existing grants', async () => {
  const f = await connectedFixture();
  try {
    await f.configure({ toolProfile: 'core' });
    for (const [path, token] of [['/mcp', f.oauthToken], ['/mcp/api-key', f.apiKey]]) {
      const client = new Client({ name: 'lean-reader', version: '1' });
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(f.f.config.origin + path), {
          fetch: f.httpFetch,
          requestInit: { headers: { authorization: 'Bearer ' + token } },
        }));
        expect(client.getInstructions()).toContain('detail="brief"');
        expect(client.getInstructions()).not.toContain('query_to_doos');
        const page = await client.listTools();
        expect(page.nextCursor).toBeUndefined();
        const names = page.tools.map(t => t.name);
        expect(names).toContain('list_notes');
        expect(names).not.toContain('create_note');
        expect(names).not.toContain('manage_to_doo');
        expect(page.tools.every(t => t.outputSchema === undefined)).toBe(true);
        const brief = await client.callTool({name:'list_notes',arguments:{detail:'brief'}});
        expect(brief.structuredContent).toEqual({data:{detail:'brief',items:[]}});
        expect(brief.content).toEqual([{ type:'text', text:JSON.stringify(brief.structuredContent)}]);
        expect(await client.callTool({name:'create_note',arguments:{}})).toMatchObject({
          isError:true, structuredContent:{error:{code:'INSUFFICIENT_SCOPE'}},
        });
      } finally {
        await client.close();
      }
    }
    const logs = await f.post('/api/platform/mcp/actions', {kind:'provider',id:'mcp.calls',input:{}});
    const read=logs.json().items.find((item: {tool:string})=>item.tool==='list_notes');
    expect(read.resultBytes).toBe(Buffer.byteLength(JSON.stringify({data:{detail:'brief',items:[]}})));
    expect(read).not.toHaveProperty('arguments');
    expect(read).not.toHaveProperty('result');
    await f.configure({toolProfile:'granted'});
    const granted = await (await f.rpc('/mcp',f.oauthToken)).json() as any;
    expect(granted.result.tools.find((t:any)=>t.name==='list_notes').outputSchema).toBeDefined();
    expect(granted.result.tools.some((t:any)=>t.name==='create_note')).toBe(false);
    await f.configure({toolProfile:'full'});
    const full = await (await f.rpc('/mcp/api-key', f.apiKey)).json() as any;
    expect(full.result.tools).toHaveLength(18);
    expect(full.result.tools.some((t:any)=>t.name==='create_note')).toBe(true);
  } finally {
    await f.close();
  }
}, 60000);

it('accepts arbitrary hosts and origins while preserving MCP protocol validation', async () => {
  const fixture = await connectedFixture();
  try {
    for (const [path, token] of [
      ['/mcp', fixture.oauthToken],
      ['/mcp/api-key', fixture.apiKey],
    ]) {
      for (const method of ['GET', 'DELETE']) {
        const response = await fixture.httpFetch(fixture.f.config.origin + path, {
          method,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.status).toBe(405);
        expect(response.headers.get('allow')).toBe('POST');
      }
      expect(
        (await fixture.rpc(path, token, { jsonrpc: '2.0', method: 'notifications/initialized' }))
          .status,
      ).toBe(202);
      const address = { host: 'another.example', origin: 'https://proxy.example' };
      const result = await fixture.rpc(path, token, undefined, address);
      expect(result.status).toBe(200);
      expect(result.headers.get('access-control-allow-origin')).toBe('*');
      const anonymous = await fixture.rpc(path, 'invalid-token', undefined, address);
      expect(anonymous.status).toBe(401);
      expect(anonymous.headers.get('access-control-allow-origin')).toBe('*');
      const preflight = await fixture.httpFetch(fixture.f.config.origin + path, {
        method: 'OPTIONS',
        headers: {
          origin: address.origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers':
            'authorization,content-type,mcp-protocol-version,mcp-method,mcp-name',
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
      const deniedPreflight = await fixture.httpFetch(fixture.f.config.origin + path, {
        method: 'OPTIONS',
        headers: { origin: fixture.f.config.origin, 'access-control-request-method': 'DELETE' },
      });
      expect(deniedPreflight.status).toBe(403);
      expect(
        (await fixture.rpc(path + '?access_token=do-not-accept-query-tokens', token)).status,
      ).toBe(401);
      expect(
        (await fixture.rpc(path, token, undefined, { 'content-encoding': 'gzip' })).status,
      ).toBe(415);
      expect(
        (await fixture.rpc(path, token, undefined, { accept: 'application/json' })).status,
      ).toBe(406);
      expect(
        (await fixture.rpc(path, token, undefined, { 'mcp-protocol-version': 'unsupported' }))
          .status,
      ).toBe(400);
    }
    const loopback = await fetch(fixture.address + '/mcp/api-key', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + fixture.apiKey,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    expect(loopback.status).toBe(200);
    for (const path of ['/openapi.json', '/api/v1/tools/list_notes']) {
      const response = await fixture.f.app.inject({
        method: path.startsWith('/api/') ? 'POST' : 'GET',
        url: path,
        headers: {
          ...fixture.headers,
          host: 'localhost:3010',
          authorization: 'Bearer ' + fixture.apiKey,
        },
      });
      expect(response.statusCode).toBe(404);
    }
  } finally {
    await fixture.close();
  }
}, 60000);

it('applies independent mode switches, MCP service switch and bounded authentication failure throttling', async () => {
  const fixture = await connectedFixture();
  try {
    await fixture.configure({ oauthEnabled: false });
    expect((await fixture.rpc('/mcp', fixture.oauthToken)).status).toBe(404);
    expect((await fixture.rpc('/mcp/api-key', fixture.apiKey)).status).toBe(200);
    await fixture.configure({ oauthEnabled: true, apiKeyEnabled: false });
    expect((await fixture.rpc('/mcp', fixture.oauthToken)).status).toBe(200);
    expect((await fixture.rpc('/mcp/api-key', fixture.apiKey)).status).toBe(404);
    await fixture.configure({ apiKeyEnabled: true });
    for (let attempt = 0; attempt < 20; attempt++)
      expect((await fixture.rpc('/mcp/api-key', 'invalid-key')).status).toBe(401);
    const throttled = await fixture.rpc('/mcp/api-key', 'invalid-key');
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await fixture.rpc('/mcp', fixture.oauthToken)).status).toBe(200);
    expect((await fixture.switchMcp(false)).statusCode).toBe(200);
    expect((await fixture.rpc('/mcp', fixture.oauthToken)).status).toBe(404);
    expect((await fixture.rpc('/mcp/api-key', fixture.apiKey)).status).toBe(404);
  } finally {
    await fixture.close();
  }
}, 60000);

it.each(['oauth', 'api-key'] as const)(
  'limits authenticated %s requests by stable client without affecting another client',
  async (mode) => {
    const fixture = await connectedFixture();
    try {
      const path = mode === 'oauth' ? '/mcp' : '/mcp/api-key';
      const token = mode === 'oauth' ? fixture.oauthToken : fixture.apiKey;
      const get = (endpoint: string, credential: string) =>
        fixture.httpFetch(fixture.f.config.origin + endpoint, {
          method: 'GET',
          headers: { authorization: 'Bearer ' + credential },
        });
      for (let attempt = 0; attempt < 120; attempt++)
        expect((await get(path, token)).status).toBe(405);
      const throttled = await get(path, token);
      expect(throttled.status).toBe(429);
      expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(Number(throttled.headers.get('retry-after'))).toBeLessThanOrEqual(60);
      expect(await throttled.json()).toMatchObject({
        error: { data: { code: 'MCP_CLIENT_RATE_LIMIT', retryable: true } },
      });
      const other = await fixture.post('/api/platform/mcp/api-clients', {
        name: 'Independent client',
        permissionPolicy: fixture.permissionPolicy,
        expiresAt: null,
      });
      expect(other.statusCode).toBe(200);
      expect((await get('/mcp/api-key', other.json().key)).status).toBe(405);
      if (mode === 'api-key') {
        const rotated = await fixture.post(
          '/api/platform/mcp/api-clients/' +
            encodeURIComponent(fixture.apiClient.clientId) +
            '/rotate-key',
          {
            expiresAt: null,
            expectedVersion: fixture.apiClient.version,
          },
        );
        expect(rotated.statusCode).toBe(200);
        expect(rotated.json().client.clientId).toBe(fixture.apiClient.clientId);
        expect((await get(path, rotated.json().key)).status).toBe(429);
        expect((await get(path, token)).status).toBe(401);
      }
    } finally {
      await fixture.close();
    }
  },
  60000,
);

it('accepts current v2 clients in their supported legacy and automatic fallback modes on both authentication endpoints', async () => {
  const fixture = await connectedFixture();
  try {
    for (const mode of ['legacy', 'auto'] as const) {
      for (const [path, token] of [
        ['/mcp', fixture.oauthToken],
        ['/mcp/api-key', fixture.apiKey],
      ]) {
        const client = new NextClient(
          { name: 'next-sdk-compatibility', version: '2.4.0' },
          { versionNegotiation: { mode } },
        );
        try {
          await client.connect(
            new NextHTTPTransport(new URL(fixture.f.config.origin + path), {
              fetch: fixture.httpFetch,
              requestInit: { headers: { authorization: 'Bearer ' + token } },
            }),
          );
          expect(client.getProtocolEra()).toBe('legacy');
          expect(client.getNegotiatedProtocolVersion()).toBe('2025-11-25');
          expect(await client.callTool({ name: 'list_notes', arguments: {} })).toMatchObject({
            structuredContent: { data: { items: [] } },
          });
          expect(
            await client.callTool({
              name: 'create_note',
              arguments: {
                directory: '00-Inbox',
                fileName: 'not-authorized.md',
                content: 'not written',
                requestId: 'next-sdk-denied-' + mode + '-' + path.replaceAll('/', '_'),
              },
            }),
          ).toMatchObject({
            isError: true,
            structuredContent: { error: { code: 'INSUFFICIENT_SCOPE' } },
          });
        } finally {
          await client.close();
        }
      }
    }
  } finally {
    await fixture.close();
  }
}, 60000);

it('does not claim native 2026 protocol support when a client explicitly disables legacy fallback', async () => {
  const fixture = await connectedFixture();
  const client = new NextClient(
    { name: 'modern-only-fixture', version: '2.4.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  try {
    await expect(
      client.connect(
        new NextHTTPTransport(new URL(fixture.f.config.origin + '/mcp/api-key'), {
          fetch: fixture.httpFetch,
          requestInit: { headers: { authorization: 'Bearer ' + fixture.apiKey } },
        }),
      ),
    ).rejects.toThrow();
    expect(client.getProtocolEra()).not.toBe('modern');
  } finally {
    await client.close();
    await fixture.close();
  }
}, 60000);

it('runs hierarchical goals, focus, habit, anniversary images and reviews through the built-in HTTP service with both credential types and SDK generations', async () => {
  const fixture = await connectedFixture({ toDoo: true });
  try {
    for (const mode of ['v1', 'legacy', 'auto'] as const)
      for (const [path, token] of [
        ['/mcp', fixture.oauthToken],
        ['/mcp/api-key', fixture.apiKey],
      ]) {
        const client =
          mode === 'v1'
            ? new Client({ name: 'release-todoo', version: '1' })
            : new NextClient(
                { name: 'release-todoo', version: '2' },
                { versionNegotiation: { mode } },
              );
        const prefix = 'http-' + mode + path.replaceAll('/', '-');
        try {
          const options = {
            fetch: fixture.httpFetch,
            requestInit: { headers: { authorization: 'Bearer ' + token } },
          };
          if (client instanceof Client)
            await client.connect(
              new StreamableHTTPClientTransport(new URL(fixture.f.config.origin + path), options),
            );
          else
            await client.connect(
              new NextHTTPTransport(new URL(fixture.f.config.origin + path), options),
            );
          const call = async (name: string, args: Record<string, unknown>) => {
            const result = await client.callTool({ name, arguments: args });
            expect(result.isError, JSON.stringify(result)).not.toBe(true);
            return (result.structuredContent as any).data;
          };
          const cleanup = mode === 'auto' && path === '/mcp/api-key';
          const proof = await verifyMcpToDooWorkflow(call, prefix, { cleanup });
          expect(proof.created).toBeGreaterThan(8);
          if (cleanup) expect(proof.cleaned).toBe(proof.created);
          expect(proof.checks).toContain('habit revision and decimal statistics');
        } finally {
          await client.close();
        }
      }
  } finally {
    await fixture.close();
  }
}, 60000);

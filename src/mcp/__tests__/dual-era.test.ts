// Dual-era serving at the HTTP boundary: 2026-07-28 `server/discover` and the
// 2025-era initialize handshake must both work, and gateway credentials must be
// read per request from the handler context.
import { describe, it, expect, afterEach } from 'vitest';
import { RocketCyberMcpServer, S2S_AUDIENCE } from '../server.js';
import { signV3 } from './s2s-signers.js';

const SECRET = 'test-dual-era-secret-do-not-use-in-prod';
const HOST = '127.0.0.1';
const realFetch = globalThis.fetch;
const silent = { debug() {}, info() {}, warn() {}, error() {} };

let running: RocketCyberMcpServer[] = [];
afterEach(async () => {
  for (const s of running) await s.stop();
  running = [];
  delete process.env.CONDUIT_S2S_SECRET;
});

async function boot(gateway = false) {
  process.env.CONDUIT_S2S_SECRET = SECRET;
  const envConfig = {
    rocketcyber: { apiKey: undefined, region: 'us' },
    server: { name: 'rocketcyber-mcp', version: 'test' },
    transport: { type: 'http' as const, port: 0, host: HOST },
    logging: { level: 'error' as const, format: 'json' as const },
    auth: { mode: gateway ? ('gateway' as const) : ('env' as const) },
  };
  const server = new RocketCyberMcpServer(
    { name: 'rocketcyber-mcp', version: 'test', rocketcyber: { apiKey: undefined, region: 'us' } },
    silent as never,
    envConfig,
  );
  await server.start();
  running.push(server);
  const port = server.getHttpAddress()!.port;
  const post = (payload: unknown, headers: Record<string, string> = {}) => {
    const body = JSON.stringify(payload);
    return realFetch(`http://${HOST}:${port}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'x-gateway-s2s': signV3(SECRET, { aud: S2S_AUDIENCE, method: 'POST', path: '/mcp', body, headers }),
        ...headers,
      },
      body,
    });
  };
  return { post };
}

/** Parse a 2025-era response: single-message SSE frame, or plain JSON. */
async function rpc(r: Response): Promise<any> {
  const text = await r.text();
  if ((r.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const data = text.split('\n').filter((l) => l.startsWith('data:')).pop();
    return JSON.parse((data ?? '').slice(5).trim());
  }
  return JSON.parse(text);
}

describe('2026-07-28 era', () => {
  it('answers server/discover with 200 and server info', async () => {
    const { post } = await boot();
    const r = await post(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'vitest', version: '0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      },
      { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' },
    );
    expect(r.status, await r.clone().text()).toBe(200);
    const msg = await rpc(r);
    expect(msg.error).toBeUndefined();
    expect(msg.result._meta['io.modelcontextprotocol/serverInfo'].name).toBe('rocketcyber-mcp');
    expect(msg.result.supportedVersions).toContain('2026-07-28');
  });
});

describe('2025-06-18 era (legacy stateless)', () => {
  it('serves initialize -> notifications/initialized -> tools/list', async () => {
    const { post } = await boot();
    const init = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vitest', version: '0' } },
    });
    expect(init.status).toBe(200);
    const initMsg = await rpc(init);
    expect(initMsg.result.serverInfo.name).toBe('rocketcyber-mcp');

    const notif = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif.status).toBeGreaterThanOrEqual(200);
    expect(notif.status).toBeLessThan(300);

    const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(list.status).toBe(200);
    const tools = (await rpc(list)).result.tools as Array<{ name: string }>;
    expect(tools.length).toBe(10);
    expect(tools.every((t) => t.name.startsWith('rocketcyber_'))).toBe(true);
  });
});

describe('gateway credentials come from the request context', () => {
  const ctxFor = (headers: Record<string, string>) =>
    ({ requestInfo: { headers: new Headers(headers) } }) as never;
  const makeServer = () =>
    new RocketCyberMcpServer(
      { name: 'rocketcyber-mcp', version: 'test', rocketcyber: { apiKey: 'operator-env-key', region: 'us' } },
      silent as never,
      {
        rocketcyber: { apiKey: 'operator-env-key', region: 'us' },
        server: { name: 'rocketcyber-mcp', version: 'test' },
        transport: { type: 'http', port: 0, host: HOST },
        logging: { level: 'error', format: 'json' },
        auth: { mode: 'gateway' },
      } as never,
    );

  it('refuses a request without a key instead of falling back to the env key', () => {
    const factory = makeServer().requestFactory();
    expect(() => factory(ctxFor({}))).toThrow(/missing X-RocketCyber-API-Key/);
  });

  it('fails closed in gateway mode when there is no request context', () => {
    const factory = makeServer().requestFactory();
    expect(() => factory({} as never)).toThrow(/no request context/);
  });

  it('builds an isolated server per request from that request headers', () => {
    const rc = makeServer();
    const built: Array<string | undefined> = [];
    const original = (rc as any).buildPerRequestHandlers.bind(rc);
    (rc as any).buildPerRequestHandlers = (c: { apiKey?: string }) => {
      built.push(c.apiKey);
      return original(c);
    };
    const factory = rc.requestFactory();
    factory(ctxFor({ 'x-rocketcyber-api-key': 'tenant-a-key' }));
    factory(ctxFor({ 'x-rocketcyber-api-key': 'tenant-b-key' }));
    expect(built).toEqual(['tenant-a-key', 'tenant-b-key']);
  });

  it('serves a signed gateway request end to end', async () => {
    const { post } = await boot(true);
    const key = { 'x-rocketcyber-api-key': 'test-key-not-real' };
    const r = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, key);
    expect(r.status).toBe(200);
    expect((await rpc(r)).result.tools.length).toBe(10);
  });
});

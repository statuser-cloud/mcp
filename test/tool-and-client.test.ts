import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { StatuserClient } from '../src/client.js';
import { buildConfig } from '../src/config.js';
import { StatuserApiError } from '../src/errors.js';
import {
  registerTool,
  type ToolContext,
  type ToolOutcome,
} from '../src/tool.js';

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

async function startTestServer(
  handler: (
    req: IncomingMessage,
    body: string,
    res: ServerResponse,
    attempt: number,
  ) => void,
) {
  const requests: RecordedRequest[] = [];
  let attempt = 0;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      attempt += 1;
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body,
      });
      handler(req, body, res, attempt);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function createMockMcpServer() {
  const handlers = new Map<
    string,
    {
      config: { inputSchema: z.ZodRawShape };
      handler: (rawArgs: Record<string, unknown>) => Promise<{
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
      }>;
    }
  >();

  const mock = {
    registerTool: vi.fn(
      (
        name: string,
        config: { inputSchema: z.ZodRawShape },
        handler: (rawArgs: Record<string, unknown>) => Promise<{
          isError?: boolean;
          content: Array<{ type: string; text: string }>;
        }>,
      ) => {
        handlers.set(name, { config, handler });
      },
    ),
  };

  return { server: mock as unknown as McpServer, mock, handlers };
}

describe('registerTool', () => {
  it('skips localOnly tools on http transport', () => {
    const { server, mock } = createMockMcpServer();
    const ctx: ToolContext = {
      client: {} as StatuserClient,
      config: buildConfig({ apiKey: 'sk_test' }),
      transport: 'http',
    };

    registerTool(server, ctx, {
      name: 'read_local',
      title: 'Read',
      description: 'Read local file',
      localOnly: true,
      inputSchema: {},
      handler: async () => 'ok',
    });

    expect(mock.registerTool).not.toHaveBeenCalled();
  });

  it('enforces write gate unless allowWrite or { confirm: true }', async () => {
    const outcomes: ToolOutcome[] = [];
    const { server, handlers } = createMockMcpServer();
    const ctx: ToolContext = {
      client: {} as StatuserClient,
      config: buildConfig({
        apiKey: 'sk_test',
        onToolCall: (_tool, outcome) => outcomes.push(outcome),
      }),
      transport: 'stdio',
    };

    registerTool(server, ctx, {
      name: 'delete_monitor',
      title: 'Delete',
      description: 'Delete monitor',
      write: true,
      inputSchema: { id: z.number() },
      handler: async ({ id }) => ({ deleted: id }),
    });

    const entry = handlers.get('delete_monitor');
    expect(entry).toBeDefined();

    // Verify registered inputSchema includes the boolean `confirm` field.
    const schema = z.object(entry!.config.inputSchema);
    const parsedArgs = schema.parse({ id: 5, confirm: true });
    expect(parsedArgs).toEqual({ id: 5, confirm: true });

    const refused = await entry!.handler(schema.parse({ id: 5 }));
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain('STATUSER_ALLOW_WRITE=1');

    const ok = await entry!.handler(parsedArgs);
    expect(ok.isError).toBeUndefined();
    expect(JSON.parse(ok.content[0]!.text)).toEqual({ deleted: 5 });

    // Also allow writes without per-call `confirm` when allowWrite is true.
    const allowedMock = createMockMcpServer();
    registerTool(
      allowedMock.server,
      {
        client: {} as StatuserClient,
        config: buildConfig({ apiKey: 'sk_test', allowWrite: true }),
        transport: 'stdio',
      },
      {
        name: 'delete_monitor',
        title: 'Delete',
        description: 'Delete monitor',
        write: true,
        inputSchema: { id: z.number() },
        handler: async ({ id }) => ({ deleted: id }),
      },
    );
    const allowedRes = await allowedMock.handlers
      .get('delete_monitor')!
      .handler({ id: 7 });
    expect(allowedRes.isError).toBeUndefined();
    expect(JSON.parse(allowedRes.content[0]!.text)).toEqual({ deleted: 7 });
    expect(outcomes).toEqual(['refused', 'ok']);
  });

  it('classifies zod errors, api errors, and formats primitive results', async () => {
    const outcomes: ToolOutcome[] = [];
    const { server, handlers } = createMockMcpServer();
    const ctx: ToolContext = {
      client: {} as StatuserClient,
      config: buildConfig({
        apiKey: 'sk_test',
        onToolCall: (_tool, outcome) => outcomes.push(outcome),
      }),
      transport: 'http',
    };

    registerTool(server, ctx, {
      name: 'probe',
      title: 'Probe',
      description: 'Probe',
      inputSchema: { mode: z.enum(['null', 'str', '4xx', '5xx']) },
      handler: async ({ mode }) => {
        if (mode === 'null') return null;
        if (mode === 'str') return 'plain';
        if (mode === '4xx') throw new StatuserApiError(404, 'Missing');
        throw new StatuserApiError(502, 'Bad gateway');
      },
    });

    const fn = handlers.get('probe')!.handler;
    expect((await fn({ mode: 'null' })).content[0]?.text).toBe('OK');
    expect((await fn({ mode: 'str' })).content[0]?.text).toBe('plain');
    expect((await fn({ mode: 'invalid' })).isError).toBe(true);
    expect((await fn({ mode: '4xx' })).isError).toBe(true);
    expect((await fn({ mode: '5xx' })).isError).toBe(true);
    expect(outcomes).toEqual([
      'ok',
      'ok',
      'invalid_args',
      'api_4xx',
      'api_5xx',
    ]);
  });
});

describe('StatuserClient', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const close = closers.pop();
      if (close) await close();
    }
  });

  it('sends authorization, apiHeaders for same origin, query arrays, and handles 204', async () => {
    const srv = await startTestServer((req, _body, res) => {
      if (req.url?.startsWith('/v1/empty')) {
        res.statusCode = 204;
        res.end();
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
    closers.push(srv.close);

    const client = new StatuserClient(
      buildConfig({
        apiKey: 'sk_live_secret',
        baseUrl: srv.baseUrl,
        apiHeaders: {
          'x-forwarded-for': '203.0.113.10',
          authorization: 'Bearer spoofed',
        },
      }),
    );

    const data = await client.call<{ ok: boolean }>({
      method: 'POST',
      path: '/v1/servers',
      query: { tag: ['a', 'b'], skipped: undefined },
      body: { name: 'api' },
    });
    expect(data).toEqual({ ok: true });
    expect(srv.requests[0]?.url).toBe('/v1/servers?tag=a&tag=b');
    expect(srv.requests[0]?.headers.authorization).toBe(
      'Bearer sk_live_secret',
    );
    expect(srv.requests[0]?.headers['x-forwarded-for']).toBe('203.0.113.10');

    const empty = await client.call({ method: 'DELETE', path: 'v1/empty' });
    expect(empty).toBeNull();
  });

  it('retries 429 with ratelimit-reset: 0 and parses binary responses', async () => {
    const srv = await startTestServer((req, _body, res, attempt) => {
      if (req.url === '/v1/retry' && attempt === 1) {
        res.statusCode = 429;
        res.setHeader('ratelimit-reset', '0');
        res.end('slow down');
        return;
      }
      if (req.url === '/v1/pdf') {
        res.setHeader('content-type', 'application/pdf');
        res.setHeader(
          'content-disposition',
          "attachment; filename*=UTF-8''report%202026.pdf",
        );
        res.setHeader('x-export-truncated', 'true');
        res.end(Buffer.from('%PDF-1.4'));
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ attempt }));
    });
    closers.push(srv.close);

    const client = new StatuserClient(
      buildConfig({ apiKey: 'sk_test', baseUrl: srv.baseUrl }),
    );

    const retried = await client.call<{ attempt: number }>({
      method: 'GET',
      path: '/v1/retry',
    });
    expect(retried.attempt).toBe(2);

    const bin = await client.callBinary({ method: 'GET', path: '/v1/pdf' });
    expect(bin.contentType).toBe('application/pdf');
    expect(bin.filename).toBe('report 2026.pdf');
    expect(bin.bytes.toString('utf8')).toBe('%PDF-1.4');
    expect(bin.headers['x-export-truncated']).toBe('true');
  });

  it('calls onUnauthorized on 401 and throws StatuserApiError with parsed fields', async () => {
    const onUnauthorized = vi.fn();
    const srv = await startTestServer((_req, _body, res) => {
      res.statusCode = 401;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          error_code: 'invalid_api_key',
          message: 'Bad key',
          meta: { hint: 'check header' },
        }),
      );
    });
    closers.push(srv.close);

    const client = new StatuserClient(
      buildConfig({
        apiKey: 'sk_bad',
        baseUrl: srv.baseUrl,
        onUnauthorized,
      }),
    );

    await expect(
      client.call({ method: 'GET', path: '/v1/account' }),
    ).rejects.toMatchObject({
      name: 'StatuserApiError',
      status: 401,
      errorCode: 'invalid_api_key',
      message: 'Bad key',
      meta: { hint: 'check header' },
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});

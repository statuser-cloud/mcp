import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StatuserClient } from '../src/client.js';
import { buildConfig } from '../src/config.js';
import type { ToolOutcome } from '../src/tool.js';
import { registerMonitorTools } from '../src/tools/monitors.js';

interface RecordedRequest {
  method: string;
  url: string;
  contentType: string | undefined;
  rawBody: string;
  body: unknown;
}

async function startFakeApi(
  handler: (req: IncomingMessage, body: unknown, res: ServerResponse) => void,
) {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const contentType = req.headers['content-type'];
      const isJson = contentType?.includes('application/json') ?? false;
      const parsed: unknown =
        rawBody && isJson ? JSON.parse(rawBody) : undefined;
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        contentType,
        rawBody,
        body: parsed,
      });
      handler(req, parsed, res);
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

type ToolHandler = (
  rawArgs: Record<string, unknown>,
  extra?: { signal?: AbortSignal },
) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}>;

function setupMonitorTools(baseUrl: string, outcomes: ToolOutcome[] = []) {
  const tools = new Map<
    string,
    {
      config: { inputSchema: z.ZodRawShape };
      handler: ToolHandler;
    }
  >();
  const server = {
    registerTool: (
      name: string,
      config: { inputSchema: z.ZodRawShape },
      handler: ToolHandler,
    ) => {
      tools.set(name, { config, handler });
    },
  } as unknown as McpServer;

  const config = buildConfig({
    apiKey: 'sk_test_key',
    baseUrl,
    allowWrite: true,
    onToolCall: (_tool, outcome) => outcomes.push(outcome),
  });
  registerMonitorTools(server, {
    client: new StatuserClient(config),
    config,
    transport: 'stdio',
  });
  return tools;
}

describe('monitor_heartbeat_ping error details', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length) {
      await closers.pop()!();
    }
  });

  it('sends normalized JSON error body when fail is true and masks heartbeat token', async () => {
    const api = await startFakeApi((req, _body, res) => {
      if (req.method === 'GET' && req.url === '/v1/servers/7') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 7,
            protocol: 'heartbeat',
            heartbeat_token: 'secret-hb-token',
            status: 'online',
          }),
        );
        return;
      }
      res.writeHead(204);
      res.end();
    });
    closers.push(api.close);

    const tool = setupMonitorTools(api.baseUrl).get('monitor_heartbeat_ping')!;
    const result = await tool.handler({
      id: 7,
      fail: true,
      error:
        '  pg_dump\n\ttimeout  for https://api.statuser.cloud/v1/heartbeat/secret-hb-token/fail  ',
    });
    expect(result.isError).toBeUndefined();
    expect(api.requests[1]?.method).toBe('POST');
    expect(api.requests[1]?.url).toBe('/v1/heartbeat/secret-hb-token/fail');
    expect(api.requests[1]?.contentType).toContain('application/json');
    expect(api.requests[1]?.body).toEqual({
      error:
        'pg_dump timeout for https://api.statuser.cloud/v1/heartbeat/***/fail',
    });
    const parsed = JSON.parse(result.content[0]!.text) as Record<
      string,
      unknown
    >;
    expect(parsed).toEqual({
      id: 7,
      signal: 'fail',
      error:
        'pg_dump timeout for https://api.statuser.cloud/v1/heartbeat/***/fail',
      is_paused: false,
    });
    expect(result.content[0]!.text).not.toContain('secret-hb-token');
  });

  it('sends empty body when fail is true without error', async () => {
    const api = await startFakeApi((req, _body, res) => {
      if (req.method === 'GET' && req.url === '/v1/servers/7') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 7,
            protocol: 'heartbeat',
            heartbeat_token: 'secret-hb-token',
            status: 'paused',
          }),
        );
        return;
      }
      res.writeHead(204);
      res.end();
    });
    closers.push(api.close);

    const tool = setupMonitorTools(api.baseUrl).get('monitor_heartbeat_ping')!;
    const result = await tool.handler({ id: 7, fail: true });
    expect(result.isError).toBeUndefined();
    expect(api.requests[1]?.url).toBe('/v1/heartbeat/secret-hb-token/fail');
    expect(api.requests[1]?.rawBody).toBe('');
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      id: 7,
      signal: 'fail',
      is_paused: true,
    });
  });

  it('rejects error without fail: true or with only control chars as invalid_args', async () => {
    const api = await startFakeApi((_req, _body, res) => {
      res.writeHead(204);
      res.end();
    });
    closers.push(api.close);

    const outcomes: ToolOutcome[] = [];
    const tool = setupMonitorTools(api.baseUrl, outcomes).get(
      'monitor_heartbeat_ping',
    )!;

    const withoutFail = await tool.handler({ id: 7, error: 'timeout' });
    expect(withoutFail.isError).toBe(true);
    expect(withoutFail.content[0]!.text).toContain('fail');

    const controlOnly = await tool.handler({
      id: 7,
      fail: true,
      error: '\u0000\n\t\u001f',
    });
    expect(controlOnly.isError).toBe(true);
    expect(controlOnly.content[0]!.text).toContain('empty');

    expect(outcomes).toEqual(['invalid_args', 'invalid_args']);
    expect(api.requests).toHaveLength(0);
  });

  it('rejects error longer than 500 characters in input schema', () => {
    const tool = setupMonitorTools('http://127.0.0.1:1').get(
      'monitor_heartbeat_ping',
    )!;
    const schema = z.object(tool.config.inputSchema);
    expect(
      schema.safeParse({ id: 7, fail: true, error: 'x'.repeat(501) }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ id: 7, fail: true, error: 'x'.repeat(500) }).success,
    ).toBe(true);
  });
});

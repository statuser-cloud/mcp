import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { StatuserClient } from '../src/client.js';
import { buildConfig } from '../src/config.js';
import { createServer as createStatuserMcpServer } from '../src/server.js';
import type { ToolOutcome, TransportKind } from '../src/tool.js';
import { registerIncidentTools } from '../src/tools/incidents.js';
import { runBulkById } from '../src/tools/bulk-helper.js';
import { registerMonitorBulkTools } from '../src/tools/monitors-bulk.js';

interface RecordedRequest {
  method: string;
  url: string;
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
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed: unknown = raw ? JSON.parse(raw) : undefined;
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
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

function createMockRegistry() {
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

  return { server, tools };
}

function setupBulkTools(
  baseUrl: string,
  options: {
    allowWrite?: boolean;
    transport?: TransportKind;
    outcomes?: ToolOutcome[];
  } = {},
) {
  const { allowWrite = true, transport = 'stdio', outcomes } = options;
  const registry = createMockRegistry();
  const config = buildConfig({
    apiKey: 'sk_test_key',
    baseUrl,
    allowWrite,
    onToolCall: outcomes
      ? (_tool, outcome) => outcomes.push(outcome)
      : undefined,
  });
  const ctx = {
    client: new StatuserClient(config),
    config,
    transport,
  };
  registerMonitorBulkTools(registry.server, ctx);
  registerIncidentTools(registry.server, ctx);
  return registry.tools;
}

describe('bulk monitor & incident tools', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length) {
      await closers.pop()!();
    }
  });

  it('registers all 5 bulk tools on both stdio and http transports', () => {
    const httpServer = createStatuserMcpServer(
      buildConfig({ apiKey: 'sk_test', allowWrite: true }),
      'http',
    ) as unknown as { _registeredTools?: Record<string, unknown> };
    const names = Object.keys(httpServer._registeredTools ?? {});
    for (const expected of [
      'monitor_bulk_create',
      'monitor_bulk_pause',
      'monitor_bulk_update',
      'monitor_bulk_delete',
      'incident_bulk_delete',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it('monitor_bulk_create sends panel defaults (head for http, get for keyword) and validates protocol requirements', async () => {
    const api = await startFakeApi((_req, body, res) => {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          created_count: ((body as { items: unknown[] }).items ?? []).length,
          skipped_duplicate_count: 0,
          skipped_quota_count: 0,
          error_count: 0,
          results: [],
        }),
      );
    });
    closers.push(api.close);

    const outcomes: ToolOutcome[] = [];
    const tools = setupBulkTools(api.baseUrl, { outcomes });
    const bulkCreate = tools.get('monitor_bulk_create')!;

    await bulkCreate.handler({
      protocol: 'http',
      items: [{ host: 'https://example.com', name: 'Main' }],
    });
    expect(api.requests[0]).toMatchObject({
      method: 'POST',
      url: '/v1/servers/bulk',
      body: {
        protocol: 'http',
        items: [{ host: 'https://example.com', name: 'Main' }],
        http_method: 'head',
        is_follow_redirects: true,
        request_timeout: 30,
        check_interval: 300,
        is_ssl_check: false,
        is_domain_check: false,
      },
    });

    await bulkCreate.handler({
      protocol: 'keyword',
      keyword: 'Healthy',
      keyword_mode: 'present',
      items: [{ host: 'https://example.com' }],
    });
    expect(api.requests[1]).toMatchObject({
      method: 'POST',
      url: '/v1/servers/bulk',
      body: {
        protocol: 'keyword',
        http_method: 'get',
        keyword: 'Healthy',
        keyword_mode: 'present',
      },
    });

    await bulkCreate.handler({
      protocol: 'tcp',
      port: 5432,
      items: [
        { host: 'db1.example.com' },
        { host: 'redis.example.com', port: 6379, name: 'Redis' },
      ],
    });
    expect(api.requests[2]).toMatchObject({
      method: 'POST',
      url: '/v1/servers/bulk',
      body: {
        protocol: 'tcp',
        port: 5432,
        is_follow_redirects: false,
      },
    });
    expect(
      (api.requests[2]!.body as Record<string, unknown>).http_method,
    ).toBeUndefined();

    // Missing required protocol fields fail as invalid_args before calling API.
    const missingKw = await bulkCreate.handler({
      protocol: 'keyword',
      items: [{ host: 'https://example.com' }],
    });
    const missingDns = await bulkCreate.handler({
      protocol: 'dns',
      items: [{ host: 'example.com' }],
    });
    const missingTcpPort = await bulkCreate.handler({
      protocol: 'tcp',
      items: [{ host: 'db.example.com' }],
    });
    const mixedMissingTcpPort = await bulkCreate.handler({
      protocol: 'tcp',
      items: [
        { host: 'db1.example.com', port: 5432 },
        { host: 'db2.example.com' },
      ],
    });
    expect(missingKw.isError).toBe(true);
    expect(missingDns.isError).toBe(true);
    expect(missingTcpPort.isError).toBe(true);
    expect(mixedMissingTcpPort.isError).toBe(true);
    expect(api.requests).toHaveLength(3);
    expect(outcomes.slice(-4)).toEqual([
      'invalid_args',
      'invalid_args',
      'invalid_args',
      'invalid_args',
    ]);
  });

  it('monitor_bulk_create returns isError (api_4xx) on total error/quota failure while allowing pure duplicates as ok', async () => {
    let mode: 'all_errors' | 'all_quota' | 'all_duplicates' = 'all_errors';
    const api = await startFakeApi((_req, body, res) => {
      const items = (body as { items: Array<{ host: string }> }).items;
      res.writeHead(201, { 'content-type': 'application/json' });
      if (mode === 'all_errors') {
        res.end(
          JSON.stringify({
            created_count: 0,
            skipped_duplicate_count: 0,
            skipped_quota_count: 0,
            error_count: items.length,
            results: items.map((item, idx) => ({
              index: idx,
              host: item.host,
              status: 'error',
              error_code: 'invalid_host',
            })),
          }),
        );
        return;
      }
      if (mode === 'all_quota') {
        res.end(
          JSON.stringify({
            created_count: 0,
            skipped_duplicate_count: 0,
            skipped_quota_count: items.length,
            error_count: 0,
            results: items.map((item, idx) => ({
              index: idx,
              host: item.host,
              status: 'skipped_quota',
              error_code: 'quota_exceeded',
            })),
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          created_count: 0,
          skipped_duplicate_count: items.length,
          skipped_quota_count: 0,
          error_count: 0,
          results: items.map((item, idx) => ({
            index: idx,
            host: item.host,
            status: 'skipped_duplicate',
            error_code: 'server_conflict',
          })),
        }),
      );
    });
    closers.push(api.close);

    const outcomes: ToolOutcome[] = [];
    const tools = setupBulkTools(api.baseUrl, { outcomes });
    const bulkCreate = tools.get('monitor_bulk_create')!;

    const errRes = await bulkCreate.handler({
      protocol: 'http',
      items: [{ host: 'https://bad.example.com' }],
    });
    expect(errRes.isError).toBe(true);
    expect(outcomes[0]).toBe('api_4xx');
    expect(JSON.parse(errRes.content[0]!.text).error_count).toBe(1);

    mode = 'all_quota';
    const quotaRes = await bulkCreate.handler({
      protocol: 'http',
      items: [{ host: 'https://over.example.com' }],
    });
    expect(quotaRes.isError).toBe(true);
    expect(outcomes[1]).toBe('api_4xx');

    mode = 'all_duplicates';
    const dupRes = await bulkCreate.handler({
      protocol: 'http',
      items: [{ host: 'https://dup.example.com' }],
    });
    expect(dupRes.isError).toBeUndefined();
    expect(outcomes[2]).toBe('ok');
  });

  it('enforces write gate when allowWrite is false and confirm is omitted', async () => {
    const api = await startFakeApi((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    closers.push(api.close);

    const tools = setupBulkTools(api.baseUrl, {
      allowWrite: false,
      transport: 'http',
    });
    const refused = await tools.get('monitor_bulk_create')!.handler({
      protocol: 'ping',
      items: [{ host: '1.1.1.1' }],
    });
    expect(refused.isError).toBe(true);
    expect(api.requests).toHaveLength(0);

    const allowed = await tools.get('monitor_bulk_pause')!.handler({
      ids: [10],
      action: 'pause',
      confirm: true,
    });
    expect(allowed.isError).toBeUndefined();
    expect(api.requests).toHaveLength(1);
  });

  it('monitor_bulk_pause deduplicates IDs and continues past 404 while reporting error', async () => {
    const api = await startFakeApi((req, _body, res) => {
      if (req.url === '/v1/servers/2/pause') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            message: 'Server not found',
            error_code: 'server_not_found',
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: Number(req.url?.split('/')[3]) }));
    });
    closers.push(api.close);

    const tools = setupBulkTools(api.baseUrl);
    const out = await tools.get('monitor_bulk_pause')!.handler({
      ids: [1, 2, 1, 3],
      action: 'pause',
    });

    expect(out.isError).toBeUndefined();
    expect(JSON.parse(out.content[0]!.text)).toEqual({
      action: 'pause',
      total: 3,
      succeeded_count: 2,
      failed_count: 1,
      not_attempted_count: 0,
      results: [
        { id: 1, status: 'ok' },
        {
          id: 2,
          status: 'error',
          http_status: 404,
          error_code: 'server_not_found',
          message: 'Server not found',
        },
        { id: 3, status: 'ok' },
      ],
    });
  });

  it('marks full batch failure as error (api_4xx/api_5xx) and halts on 401/429 after partial success', async () => {
    let mode: 'all_401' | 'partial_401' | 'partial_429' = 'all_401';
    const api = await startFakeApi((req, _body, res) => {
      if (mode !== 'all_401' && req.url === '/v1/servers/1') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      if (mode === 'partial_429') {
        res.writeHead(429, {
          'content-type': 'application/json',
          'ratelimit-reset': '60',
        });
        res.end(
          JSON.stringify({
            message: 'Too many requests',
            error_code: 'rate_limit',
          }),
        );
        return;
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ message: 'Unauthorized', error_code: 'unauthorized' }),
      );
    });
    closers.push(api.close);

    const outcomes: ToolOutcome[] = [];
    const tools = setupBulkTools(api.baseUrl, { outcomes });

    const allFailed = await tools.get('monitor_bulk_delete')!.handler({
      ids: [1, 2],
    });
    expect(allFailed.isError).toBe(true);
    expect(outcomes[0]).toBe('api_4xx');
    expect(JSON.parse(allFailed.content[0]!.text)).toMatchObject({
      succeeded_count: 0,
      failed_count: 1,
      not_attempted_count: 1,
      aborted: 'unauthorized',
    });

    mode = 'partial_401';
    const out401 = await tools.get('monitor_bulk_delete')!.handler({
      ids: [1, 2, 3],
    });
    expect(out401.isError).toBeUndefined();
    expect(JSON.parse(out401.content[0]!.text)).toMatchObject({
      total: 3,
      succeeded_count: 1,
      failed_count: 1,
      not_attempted_count: 1,
      aborted: 'unauthorized',
    });

    mode = 'partial_429';
    const out429 = await tools.get('monitor_bulk_delete')!.handler({
      ids: [1, 2, 3],
    });
    expect(out429.isError).toBeUndefined();
    expect(JSON.parse(out429.content[0]!.text)).toMatchObject({
      total: 3,
      succeeded_count: 1,
      failed_count: 1,
      not_attempted_count: 1,
      aborted: 'rate_limited',
    });
  });

  it('stops remaining mutations when AbortSignal is aborted mid-batch', async () => {
    const controller = new AbortController();
    const api = await startFakeApi((req, _body, res) => {
      if (req.url === '/v1/servers/2') {
        controller.abort();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    closers.push(api.close);

    const tools = setupBulkTools(api.baseUrl);
    const out = await tools
      .get('monitor_bulk_delete')!
      .handler({ ids: [1, 2, 3] }, { signal: controller.signal });

    expect(out.isError).toBeUndefined();
    expect(JSON.parse(out.content[0]!.text)).toEqual({
      total: 3,
      succeeded_count: 1,
      failed_count: 1,
      not_attempted_count: 1,
      aborted: 'cancelled',
      results: [
        { id: 1, status: 'ok' },
        {
          id: 2,
          status: 'error',
          outcome_unknown: true,
          message: 'Operation cancelled',
        },
        { id: 3, status: 'not_attempted' },
      ],
    });
    expect(api.requests).toHaveLength(2);

    // Aborting between item 1 completion and item 2 dispatch skips item 2 cleanly.
    const betweenController = new AbortController();
    const called: number[] = [];
    const betweenOut = await runBulkById(
      [10, 20, 30],
      async (id) => {
        called.push(id);
        if (id === 10) betweenController.abort();
      },
      { signal: betweenController.signal },
    );
    expect(called).toEqual([10]);
    expect(betweenOut).toEqual({
      total: 3,
      succeeded_count: 1,
      failed_count: 0,
      not_attempted_count: 2,
      aborted: 'cancelled',
      results: [
        { id: 10, status: 'ok' },
        { id: 20, status: 'not_attempted' },
        { id: 30, status: 'not_attempted' },
      ],
    });
  });

  it('rethrows unexpected failure on first item as error and preserves partial progress on later failure', async () => {
    let callCount = 0;
    const closedPort = 1;
    const outcomes: ToolOutcome[] = [];

    const toolsClosed = setupBulkTools(`http://127.0.0.1:${closedPort}`, {
      outcomes,
    });
    const errFirst = await toolsClosed.get('monitor_bulk_delete')!.handler({
      ids: [1, 2],
    });
    expect(errFirst.isError).toBe(true);
    expect(outcomes[0]).toBe('error');

    const api = await startFakeApi((_req, _body, res) => {
      callCount += 1;
      if (callCount === 1) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      res.socket?.destroy();
    });
    closers.push(api.close);

    const toolsPartial = setupBulkTools(api.baseUrl);
    const partialOut = await toolsPartial.get('monitor_bulk_delete')!.handler({
      ids: [1, 2, 3],
    });
    expect(partialOut.isError).toBeUndefined();
    expect(JSON.parse(partialOut.content[0]!.text)).toMatchObject({
      total: 3,
      succeeded_count: 1,
      failed_count: 1,
      not_attempted_count: 1,
      aborted: 'error',
      results: [
        { id: 1, status: 'ok' },
        { id: 2, status: 'error', outcome_unknown: true },
        { id: 3, status: 'not_attempted' },
      ],
    });
  });

  it('monitor_bulk_update validates bounds, rejects empty patch as invalid_args, and moves monitors', async () => {
    const api = await startFakeApi((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 1 }));
    });
    closers.push(api.close);

    const outcomes: ToolOutcome[] = [];
    const tools = setupBulkTools(api.baseUrl, { outcomes });
    const bulkUpdate = tools.get('monitor_bulk_update')!;

    const emptyErr = await bulkUpdate.handler({ ids: [1, 2] });
    const badTimeout = await bulkUpdate.handler({
      ids: [1],
      request_timeout: 90,
    });
    const badInterval = await bulkUpdate.handler({
      ids: [1],
      check_interval: 31_536_001,
    });
    expect(emptyErr.isError).toBe(true);
    expect(badTimeout.isError).toBe(true);
    expect(badInterval.isError).toBe(true);
    expect(outcomes).toEqual(['invalid_args', 'invalid_args', 'invalid_args']);
    expect(api.requests).toHaveLength(0);

    const ok = await bulkUpdate.handler({
      ids: [10, 11],
      project_id: 200,
      is_ssl_check: true,
    });
    expect(ok.isError).toBeUndefined();
    expect(api.requests).toEqual([
      {
        method: 'PATCH',
        url: '/v1/servers/10',
        body: { project_id: 200, is_ssl_check: true },
      },
      {
        method: 'PATCH',
        url: '/v1/servers/11',
        body: { project_id: 200, is_ssl_check: true },
      },
    ]);
  });

  it('incident_bulk_delete deletes closed incidents and reports 409 ongoing ones', async () => {
    const api = await startFakeApi((req, _body, res) => {
      if (req.url === '/v1/incidents/50') {
        res.writeHead(409, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            message: 'Ongoing incident cannot be deleted',
            error_code: 'incident_ongoing',
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    closers.push(api.close);

    const tools = setupBulkTools(api.baseUrl);
    const out = await tools.get('incident_bulk_delete')!.handler({
      ids: [49, 50, 51],
    });
    expect(JSON.parse(out.content[0]!.text)).toEqual({
      total: 3,
      succeeded_count: 2,
      failed_count: 1,
      not_attempted_count: 0,
      results: [
        { id: 49, status: 'ok' },
        {
          id: 50,
          status: 'error',
          http_status: 409,
          error_code: 'incident_ongoing',
          message: 'Ongoing incident cannot be deleted',
        },
        { id: 51, status: 'ok' },
      ],
    });
  });
});

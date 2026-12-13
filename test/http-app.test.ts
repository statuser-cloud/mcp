import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHttpServer } from '../src/http/app.js';
import { AuthFailureLimiter } from '../src/http/auth-failure-limiter.js';
import { HttpMetrics } from '../src/http/metrics.js';

interface RunningServer {
  baseUrl: string;
  port: number;
  close: () => Promise<void>;
}

async function listen(server: http.Server): Promise<RunningServer> {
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
    port: addr.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function initializePayload(clientName = 'TestClient'): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: clientName, version: '1.0.0' },
    },
  });
}

async function sendChunkedWithoutContentLength(
  port: number,
  headers: Record<string, string>,
  chunks: string[],
): Promise<{ status: number; body: unknown }> {
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/',
        headers,
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on('data', (chunk: Buffer) => parts.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            body: text ? JSON.parse(text) : null,
          });
        });
      },
    );
    req.on('error', reject);
    for (const chunk of chunks) {
      req.write(chunk);
    }
    req.end();
  });
}

describe('HTTP transport server', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.useRealTimers();
    while (closers.length > 0) {
      const close = closers.pop()!;
      await close();
    }
  });

  it('serves /healthz, 404 on unknown paths, and 405 with Allow: POST on non-POST root requests', async () => {
    const metrics = new HttpMetrics('0.0.1');
    const srv = await listen(createHttpServer({ metrics }));
    closers.push(srv.close);

    const health = await fetch(`${srv.baseUrl}/healthz`);
    expect(health.status).toBe(200);
    expect(health.headers.get('content-type')).toBe('text/plain');
    expect(await health.text()).toBe('ok');

    const notFound = await fetch(`${srv.baseUrl}/unknown`, { method: 'POST' });
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toMatchObject({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Not found' },
    });

    const getRoot = await fetch(`${srv.baseUrl}/`);
    expect(getRoot.status).toBe(405);
    expect(getRoot.headers.get('allow')).toBe('POST');

    const deleteRoot = await fetch(`${srv.baseUrl}/`, { method: 'DELETE' });
    expect(deleteRoot.status).toBe(405);

    const prom = metrics.render();
    expect(prom).toContain('statuser_mcp_http_requests_total{status="200"} 1');
    expect(prom).toContain('statuser_mcp_http_requests_total{status="404"} 1');
    expect(prom).toContain('statuser_mcp_http_requests_total{status="405"} 2');
  });

  it('rejects missing or malformed bearer tokens and rate-limits repeated failures per client address', async () => {
    const metrics = new HttpMetrics('0.0.1');
    const authFailures = new AuthFailureLimiter(2, 60_000);
    const srv = await listen(
      createHttpServer({
        metrics,
        authFailures,
        trustForwardedFor: true,
      }),
    );
    closers.push(srv.close);

    // 1st failure from 203.0.113.10 -> 401
    const r1 = await fetch(`${srv.baseUrl}/`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
    });
    expect(r1.status).toBe(401);
    expect(r1.headers.get('www-authenticate')).toBe('Bearer realm="statuser"');

    // 2nd failure with non-sk_ prefix -> 401, reaches maxFailures=2
    const r2 = await fetch(`${srv.baseUrl}/`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer wrong_prefix',
        'x-forwarded-for': '203.0.113.10',
      },
    });
    expect(r2.status).toBe(401);

    // 3rd attempt from same forwarded IP -> 429 with Retry-After
    const r3 = await fetch(`${srv.baseUrl}/`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer sk_valid_looking',
        'x-forwarded-for': '203.0.113.10',
      },
    });
    expect(r3.status).toBe(429);
    expect(Number(r3.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // Another forwarded IP stays unblocked when trustForwardedFor is true
    const rOtherIp = await fetch(`${srv.baseUrl}/`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.7' },
    });
    expect(rOtherIp.status).toBe(401);

    const prom = metrics.render();
    expect(prom).toContain(
      'statuser_mcp_auth_rejections_total{reason="missing_key"} 3',
    );
    expect(prom).toContain(
      'statuser_mcp_auth_rejections_total{reason="blocked"} 1',
    );
  });

  it('ignores spoofed X-Forwarded-For for rate limiting when trustForwardedFor is false', async () => {
    const authFailures = new AuthFailureLimiter(1, 60_000);
    const srv = await listen(
      createHttpServer({
        authFailures,
        trustForwardedFor: false,
      }),
    );
    closers.push(srv.close);

    const first = await fetch(`${srv.baseUrl}/`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.1' },
    });
    expect(first.status).toBe(401);

    const spoofed = await fetch(`${srv.baseUrl}/`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.2' },
    });
    expect(spoofed.status).toBe(429);
  });

  it('validates toolsets query parameter, JSON body syntax, and both Content-Length and chunked 1 MB body caps', async () => {
    const srv = await listen(createHttpServer());
    closers.push(srv.close);

    const badToolsets = await fetch(`${srv.baseUrl}/?toolsets=unknown`, {
      method: 'POST',
      headers: { authorization: 'Bearer sk_test' },
      body: initializePayload(),
    });
    expect(badToolsets.status).toBe(400);
    expect(await badToolsets.json()).toMatchObject({
      error: { code: -32602 },
    });

    const badJson = await fetch(`${srv.baseUrl}/`, {
      method: 'POST',
      headers: { authorization: 'Bearer sk_test' },
      body: '{invalid-json',
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({
      error: { code: -32700 },
    });

    // Known Content-Length > 1 MB -> 413
    const huge = await fetch(`${srv.baseUrl}/`, {
      method: 'POST',
      headers: { authorization: 'Bearer sk_test' },
      body: 'a'.repeat(1024 * 1024 + 64),
    });
    expect(huge.status).toBe(413);
    expect(await huge.json()).toMatchObject({
      error: { code: -32600 },
    });

    // Streaming chunked body without Content-Length > 1 MB -> 413 via byte counter
    const halfMb = 'b'.repeat(512 * 1024 + 64);
    const chunkedHuge = await sendChunkedWithoutContentLength(
      srv.port,
      { authorization: 'Bearer sk_test' },
      [halfMb, halfMb],
    );
    expect(chunkedHuge.status).toBe(413);
    expect(chunkedHuge.body).toMatchObject({
      error: { code: -32600 },
    });
  });

  it('checks key via GET /v1/account on initialize, forwards headers, rate-limits upstream 401s, and fails open on 503', async () => {
    let upstreamStatus = 401;
    const seenRequests: Array<{
      method: string | undefined;
      url: string | undefined;
      authorization: string | undefined;
      internalKey: string | string[] | undefined;
      forwardedFor: string | string[] | undefined;
    }> = [];

    const upstream = await listen(
      http.createServer((req, res) => {
        seenRequests.push({
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization,
          internalKey: req.headers['x-mcp-internal-key'],
          forwardedFor: req.headers['x-forwarded-for'],
        });
        res.writeHead(upstreamStatus, { 'content-type': 'application/json' });
        if (upstreamStatus === 401) {
          res.end(
            JSON.stringify({ error_code: 'unauthorized', status_code: 401 }),
          );
          return;
        }
        if (upstreamStatus === 503) {
          res.end(JSON.stringify({ message: 'unavailable' }));
          return;
        }
        res.end(JSON.stringify({ id: 1, email: 'user@example.com' }));
      }),
    );
    closers.push(upstream.close);

    const metrics = new HttpMetrics('1.0.0');
    const authFailures = new AuthFailureLimiter(2, 60_000);
    const mcp = await listen(
      createHttpServer({
        apiBaseUrl: upstream.baseUrl,
        internalKey: 'internal-secret',
        trustForwardedFor: true,
        authFailures,
        metrics,
      }),
    );
    closers.push(mcp.close);

    const baseHeaders = {
      authorization: 'Bearer sk_bad_key',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'x-forwarded-for': '203.0.113.77',
    };

    // Two upstream-rejected 401s from 203.0.113.77 exhaust maxFailures=2
    const rejected1 = await fetch(`${mcp.baseUrl}/`, {
      method: 'POST',
      headers: baseHeaders,
      body: initializePayload('Claude Desktop'),
    });
    expect(rejected1.status).toBe(401);

    const rejected2 = await fetch(`${mcp.baseUrl}/`, {
      method: 'POST',
      headers: { ...baseHeaders, authorization: 'Bearer sk_bad_key_2' },
      body: initializePayload('Claude Desktop'),
    });
    expect(rejected2.status).toBe(401);

    // 3rd request from same address is blocked with 429 before touching upstream
    const blocked = await fetch(`${mcp.baseUrl}/`, {
      method: 'POST',
      headers: { ...baseHeaders, authorization: 'Bearer sk_good_key' },
      body: initializePayload('Claude Desktop'),
    });
    expect(blocked.status).toBe(429);
    expect(seenRequests).toHaveLength(2);

    // Upstream returns 200 for another IP -> initialize succeeds
    upstreamStatus = 200;
    const okRes = await fetch(`${mcp.baseUrl}/`, {
      method: 'POST',
      headers: {
        ...baseHeaders,
        authorization: 'Bearer sk_good_key',
        'x-forwarded-for': '198.51.100.88',
      },
      body: initializePayload('Claude Desktop'),
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      result?: { serverInfo?: { name?: string } };
    };
    expect(okJson.result?.serverInfo?.name).toBeTruthy();

    // Upstream returns 503 -> fail-open still returns valid MCP initialize result
    upstreamStatus = 503;
    const failOpenRes = await fetch(`${mcp.baseUrl}/`, {
      method: 'POST',
      headers: {
        ...baseHeaders,
        authorization: 'Bearer sk_fail_open_key',
        'x-forwarded-for': '198.51.100.88',
      },
      body: initializePayload('Cursor'),
    });
    expect(failOpenRes.status).toBe(200);
    const failOpenJson = (await failOpenRes.json()) as {
      result?: { serverInfo?: { name?: string } };
    };
    expect(failOpenJson.result?.serverInfo?.name).toBeTruthy();

    expect(
      seenRequests.map((r) => ({
        method: r.method,
        url: r.url,
        auth: r.authorization,
      })),
    ).toEqual([
      { method: 'GET', url: '/v1/account', auth: 'Bearer sk_bad_key' },
      { method: 'GET', url: '/v1/account', auth: 'Bearer sk_bad_key_2' },
      { method: 'GET', url: '/v1/account', auth: 'Bearer sk_good_key' },
      { method: 'GET', url: '/v1/account', auth: 'Bearer sk_fail_open_key' },
    ]);
    for (const req of seenRequests) {
      expect(req.internalKey).toBe('internal-secret');
      expect(req.forwardedFor).toBeTruthy();
    }

    const prom = metrics.render();
    expect(prom).toContain(
      'statuser_mcp_auth_rejections_total{reason="invalid_key"} 2',
    );
    expect(prom).toContain(
      'statuser_mcp_auth_rejections_total{reason="blocked"} 1',
    );
    expect(prom).toContain(
      'statuser_mcp_client_sessions_total{client="claude-desktop"} 3',
    );
    expect(prom).toContain(
      'statuser_mcp_client_sessions_total{client="cursor"} 1',
    );
  });

  it('fails open without blocking initialize when upstream key check stalls past 5s deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    let releaseUpstream: (() => void) | null = null;
    let notifyUpstreamHit: (() => void) | null = null;
    const upstreamHit = new Promise<void>((resolve) => {
      notifyUpstreamHit = resolve;
    });

    const upstream = await listen(
      http.createServer((_req, res) => {
        notifyUpstreamHit?.();
        releaseUpstream = () => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ id: 1 }));
          }
        };
      }),
    );
    closers.push(() => {
      releaseUpstream?.();
      return upstream.close();
    });

    const mcp = await listen(
      createHttpServer({ apiBaseUrl: upstream.baseUrl }),
    );
    closers.push(mcp.close);

    const responsePromise = sendChunkedWithoutContentLength(
      mcp.port,
      {
        authorization: 'Bearer sk_stalled',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      [initializePayload('StallClient')],
    );

    await upstreamHit;
    await vi.advanceTimersByTimeAsync(5_001);

    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      result: { serverInfo: { name: expect.any(String) } },
    });
  });

  it('aborts an active bulk tool HTTP request only when notifications/cancelled matches the caller key and requestId', async () => {
    const upstreamUrls: string[] = [];
    let notifySecondStarted: (() => void) | null = null;
    const secondStarted = new Promise<void>((resolve) => {
      notifySecondStarted = resolve;
    });
    let releaseSecond = () => {};

    const upstream = await listen(
      http.createServer((req, res) => {
        upstreamUrls.push(req.url ?? '/');
        if (req.url === '/v1/servers/2') {
          notifySecondStarted?.();
          releaseSecond = () => {
            if (!res.writableEnded && !res.destroyed) {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end('{}');
            }
          };
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      }),
    );
    closers.push(() => {
      releaseSecond();
      return upstream.close();
    });

    const mcp = await listen(
      createHttpServer({ apiBaseUrl: upstream.baseUrl }),
    );
    closers.push(mcp.close);

    const callPromise = fetch(`${mcp.baseUrl}/`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer sk_caller_one',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 42,
        method: 'tools/call',
        params: {
          name: 'monitor_bulk_delete',
          arguments: { ids: [1, 2, 3], confirm: true },
        },
      }),
    });

    await secondStarted;

    // Cancellation from another caller key must be ignored.
    const otherCancel = await fetch(`${mcp.baseUrl}/`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer sk_other_caller',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 42 },
      }),
    });
    expect(otherCancel.status).toBe(202);

    // Matching caller key cancels the active request and aborts in-flight item 2.
    const ownCancel = await fetch(`${mcp.baseUrl}/`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer sk_caller_one',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 42 },
      }),
    });
    expect(ownCancel.status).toBe(202);

    const res = await callPromise;
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      result?: { content: Array<{ text: string }> };
    };
    const body = JSON.parse(payload.result!.content[0]!.text);
    expect(body).toEqual({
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
    expect(upstreamUrls).toEqual(['/v1/servers/1', '/v1/servers/2']);
  });
});

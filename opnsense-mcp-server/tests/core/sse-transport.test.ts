import { describe, it, expect, afterEach } from 'vitest';
import http from 'http';
import { SSETransportServer } from '../../src/transports/SSETransportServer.js';

describe('SSETransportServer Multi-Session Isolation', () => {
  let sseServer: SSETransportServer | null = null;
  const testPort = 39871;

  afterEach(async () => {
    if (sseServer) {
      await sseServer.stop();
      sseServer = null;
    }
  });

  it('starts and responds to GET /health', async () => {
    sseServer = new SSETransportServer({ port: testPort, host: '127.0.0.1' });
    await sseServer.start();

    const res = await fetch(`http://127.0.0.1:${testPort}/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('healthy');
    expect(body.transport).toBe('sse');
    expect(body.port).toBe(testPort);
    expect(body.connections).toBe(0);
  });

  it('responds with CORS headers on OPTIONS preflight', async () => {
    sseServer = new SSETransportServer({
      port: testPort,
      host: '127.0.0.1',
      corsOrigin: 'https://client.local',
    });
    await sseServer.start();

    const res = await fetch(`http://127.0.0.1:${testPort}/sse`, {
      method: 'OPTIONS',
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://client.local');
    expect(res.headers.get('access-control-allow-methods')).toContain('GET');
  });

  it('rejects POST /messages with missing sessionId (400)', async () => {
    sseServer = new SSETransportServer({ port: testPort, host: '127.0.0.1' });
    await sseServer.start();

    const res = await fetch(`http://127.0.0.1:${testPort}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1 }),
    });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Missing sessionId parameter');
  });

  it('rejects POST /messages with unknown sessionId (400)', async () => {
    sseServer = new SSETransportServer({ port: testPort, host: '127.0.0.1' });
    await sseServer.start();

    const res = await fetch(
      `http://127.0.0.1:${testPort}/messages?sessionId=non-existent-uuid`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1 }),
      }
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Invalid sessionId');
  });

  it('establishes multiple concurrent SSE connections with distinct session IDs', async () => {
    sseServer = new SSETransportServer({ port: testPort, host: '127.0.0.1' });
    const connectionIds: string[] = [];

    sseServer.onConnection(async (transport) => {
      const sessionId = (transport as any).sessionId;
      if (sessionId) {
        connectionIds.push(sessionId);
      }
    });

    await sseServer.start();

    // Connect client 1 via Node http.request to keep stream open
    const req1 = http.request({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/sse',
      method: 'GET',
    });
    req1.on('error', () => {});
    req1.end();

    // Connect client 2
    const req2 = http.request({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/sse',
      method: 'GET',
    });
    req2.on('error', () => {});
    req2.end();

    // Wait briefly for handshake
    await new Promise((r) => setTimeout(r, 200));

    expect(sseServer.getConnectionCount()).toBe(2);
    expect(connectionIds.length).toBe(2);
    expect(connectionIds[0]).not.toBe(connectionIds[1]);

    // Check connections in pool
    const conn1 = sseServer.getConnection(connectionIds[0]);
    const conn2 = sseServer.getConnection(connectionIds[1]);
    expect(conn1).toBeDefined();
    expect(conn2).toBeDefined();
    expect(conn1?.sessionId).not.toBe(conn2?.sessionId);

    // Close client 1 and verify pool decreases
    req1.destroy();
    await new Promise((r) => setTimeout(r, 100));

    expect(sseServer.getConnectionCount()).toBe(1);
    expect(sseServer.getConnection(connectionIds[0])).toBeUndefined();
    expect(sseServer.getConnection(connectionIds[1])).toBeDefined();

    // Clean up client 2
    req2.destroy();
  });
});

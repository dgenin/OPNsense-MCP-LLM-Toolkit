import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express, { Response } from 'express';
import { EventEmitter } from 'events';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { EventStreamManager } from '../../src/core/sse/event-stream.js';
import { SSEServer } from '../../src/core/sse/server.js';
import { PluginRegistry } from '../../src/core/plugin-system/registry.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import { EventSeverity, EventType } from '../../src/core/types/events.js';

/**
 * In-memory Mock Response for SSE unit testing
 */
class MockResponse extends EventEmitter {
  public headers: Record<string, string> = {};
  public chunks: string[] = [];
  public finished = false;

  setHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value;
  }

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }

  end(): void {
    this.finished = true;
    this.emit('finish');
  }

  close(): void {
    this.emit('close');
  }
}

describe('EventStreamManager', () => {
  let eventBus: EventBus;
  let logger: Logger;
  let manager: EventStreamManager;

  beforeEach(() => {
    eventBus = new EventBus();
    logger = new Logger({ level: LogLevel.ERROR, output: 'stderr' });
    manager = new EventStreamManager(eventBus, logger);
    manager.start();
  });

  afterEach(() => {
    manager.stop();
  });

  it('sets appropriate SSE response headers and sends initial connected event', () => {
    const mockRes = new MockResponse() as unknown as Response;
    manager.addClient('client-1', mockRes);

    const res = mockRes as unknown as MockResponse;
    expect(res.headers['content-type']).toBe('text/event-stream');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.headers['connection']).toBe('keep-alive');
    expect(res.headers['x-accel-buffering']).toBe('no');

    expect(res.chunks).toHaveLength(1);
    expect(res.chunks[0]).toContain('event: connected');
    expect(res.chunks[0]).toContain('Connected to OPNsense MCP event stream');
    expect(manager.getClientCount()).toBe(1);
  });

  it('forwards bus events to connected clients with SSE formatting', () => {
    const mockRes = new MockResponse() as unknown as Response;
    manager.addClient('client-1', mockRes);

    eventBus.createEvent(
      EventType.FIREWALL_RULE_CREATED,
      'core-firewall',
      { ruleId: 'rule-123', action: 'pass' },
      EventSeverity.INFO,
      'firewall'
    );

    const res = mockRes as unknown as MockResponse;
    expect(res.chunks).toHaveLength(2); // initial connected + event
    const eventChunk = res.chunks[1];
    expect(eventChunk).toContain(`event: ${EventType.FIREWALL_RULE_CREATED}`);
    expect(eventChunk).toContain('rule-123');
  });

  it('filters events by category / source', () => {
    const firewallRes = new MockResponse() as unknown as Response;
    const vpnRes = new MockResponse() as unknown as Response;

    manager.addClient('fw-client', firewallRes, { sources: ['firewall'] });
    manager.addClient('vpn-client', vpnRes, { sources: ['vpn'] });

    eventBus.createEvent(
      EventType.FIREWALL_RULE_CREATED,
      'core-firewall',
      { ruleId: 'r1' },
      EventSeverity.INFO,
      'firewall'
    );

    eventBus.createEvent(
      EventType.VPN_TUNNEL_CONNECTED,
      'vpn-openvpn',
      { client: 'user1' },
      EventSeverity.INFO,
      'vpn'
    );

    const fw = firewallRes as unknown as MockResponse;
    const vpn = vpnRes as unknown as MockResponse;

    // Both had initial connected event
    expect(fw.chunks).toHaveLength(2); // connected + firewall event
    expect(fw.chunks[1]).toContain(EventType.FIREWALL_RULE_CREATED);
    expect(fw.chunks[1]).not.toContain(EventType.VPN_TUNNEL_CONNECTED);

    expect(vpn.chunks).toHaveLength(2); // connected + vpn event
    expect(vpn.chunks[1]).toContain(EventType.VPN_TUNNEL_CONNECTED);
    expect(vpn.chunks[1]).not.toContain(EventType.FIREWALL_RULE_CREATED);
  });

  it('sends heartbeat comment ping to all active clients', () => {
    const mockRes = new MockResponse() as unknown as Response;
    manager.addClient('client-1', mockRes);

    manager.sendHeartbeat();

    const res = mockRes as unknown as MockResponse;
    expect(res.chunks).toHaveLength(2);
    expect(res.chunks[1]).toBe(': heartbeat\n\n');
  });

  it('removes client on socket close without leaking', () => {
    const mockRes = new MockResponse() as unknown as Response;
    manager.addClient('client-1', mockRes);
    expect(manager.getClientCount()).toBe(1);

    (mockRes as unknown as MockResponse).close();
    expect(manager.getClientCount()).toBe(0);
  });

  it('removes client on socket write error', () => {
    const mockRes = new MockResponse() as unknown as Response;
    manager.addClient('client-1', mockRes);
    expect(manager.getClientCount()).toBe(1);

    (mockRes as unknown as MockResponse).write = () => {
      throw new Error('EPIPE: broken pipe');
    };

    manager.sendHeartbeat();
    expect(manager.getClientCount()).toBe(0);
  });
});

describe('SSEServer HTTP Integration', () => {
  let eventBus: EventBus;
  let registry: PluginRegistry;
  let logger: Logger;
  let sseServer: SSEServer | null = null;
  const testPort = 39885;

  beforeEach(() => {
    eventBus = new EventBus();
    registry = new PluginRegistry();
    logger = new Logger({ level: LogLevel.ERROR, output: 'stderr' });
  });

  afterEach(async () => {
    if (sseServer) {
      await sseServer.stop();
      sseServer = null;
    }
  });

  it('serves health check endpoint', async () => {
    sseServer = new SSEServer(
      { host: '127.0.0.1', port: testPort },
      eventBus,
      registry,
      logger
    );
    await sseServer.start();

    const res = await fetch(`http://127.0.0.1:${testPort}/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('healthy');
  });

  it('streams events to connected client via GET /sse/events', async () => {
    sseServer = new SSEServer(
      { host: '127.0.0.1', port: testPort },
      eventBus,
      registry,
      logger
    );
    await sseServer.start();

    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${testPort}/sse/events`, {
      signal: controller.signal,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    // Read initial connection event
    const { value: chunk1 } = await reader.read();
    const text1 = decoder.decode(chunk1);
    expect(text1).toContain('event: connected');

    // Trigger an event on the eventBus
    eventBus.createEvent(
      'routing.bgp.peer.up',
      'routing-frr',
      { peer: '10.0.0.2' },
      EventSeverity.INFO,
      'routing'
    );

    const { value: chunk2 } = await reader.read();
    const text2 = decoder.decode(chunk2);
    expect(text2).toContain('event: routing.bgp.peer.up');
    expect(text2).toContain('10.0.0.2');

    controller.abort();
  });

  it('filters events by category on GET /sse/events/:category', async () => {
    sseServer = new SSEServer(
      { host: '127.0.0.1', port: testPort },
      eventBus,
      registry,
      logger
    );
    await sseServer.start();

    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${testPort}/sse/events/routing`, {
      signal: controller.signal,
    });

    expect(res.status).toBe(200);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    // Initial connected event
    await reader.read();

    // Publish non-matching event (vpn)
    eventBus.createEvent(
      EventType.VPN_TUNNEL_CONNECTED,
      'vpn-openvpn',
      { client: 'test' },
      EventSeverity.INFO,
      'vpn'
    );

    // Publish matching event (routing)
    eventBus.createEvent(
      'routing.ospf.neighbor.up',
      'routing-frr',
      { neighbor: '10.0.0.5' },
      EventSeverity.INFO,
      'routing'
    );

    const { value: chunk } = await reader.read();
    const text = decoder.decode(chunk);
    expect(text).toContain('event: routing.ospf.neighbor.up');
    expect(text).not.toContain(EventType.VPN_TUNNEL_CONNECTED);

    controller.abort();
  });
});

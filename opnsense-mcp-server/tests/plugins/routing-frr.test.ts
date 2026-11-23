import { describe, it, expect, beforeEach } from 'vitest';
import FRRPlugin from '../../src/plugins/routing/routing-frr/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Routing FRR Plugin', () => {
  let plugin: FRRPlugin;
  let mockApi: MockAPIClient;
  let eventBus: EventBus;
  let context: PluginContext;

  beforeEach(async () => {
    mockApi = new MockAPIClient();
    eventBus = new EventBus();
    const logger = new Logger({ level: LogLevel.ERROR, output: 'stderr' });

    context = {
      apiClient: mockApi,
      sshExecutor: {} as any,
      eventBus,
      cache: new MCPCacheManager(mockApi),
      state: new ResourceStateStore(),
      logger,
      config: {},
      getPlugin: () => undefined,
    };

    plugin = new FRRPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('BGP tools', () => {
    it('retrieves BGP status', async () => {
      mockApi.mockGet('/api/quagga/bgp/status', {
        status: 'running',
        routerId: '192.0.2.1',
        as: 65001,
      });

      const tool = plugin.getTools().find(t => t.name === 'routing_get_bgp_status');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res).toBeDefined();
      expect(res.status).toBe('running');
      expect(res.data.as).toBe(65001);
    });

    it('retrieves BGP neighbors', async () => {
      mockApi.mockGet('/api/quagga/bgp/neighbors', {
        neighbors: [
          { peer: '192.0.2.2', remoteAs: 65002, state: 'Established', uptime: '1d2h' },
        ],
      });

      const tool = plugin.getTools().find(t => t.name === 'routing_list_bgp_neighbors');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res).toBeDefined();
      expect(res.neighbors).toHaveLength(1);
      expect(res.neighbors[0].peer).toBe('192.0.2.2');
    });
  });

  describe('OSPF tools', () => {
    it('retrieves OSPF status', async () => {
      mockApi.mockGet('/api/quagga/ospf/status', {
        status: 'running',
        routerId: '10.0.0.1',
        areas: ['0.0.0.0'],
      });

      const tool = plugin.getTools().find(t => t.name === 'routing_get_ospf_status');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res).toBeDefined();
      expect(res.status).toBe('running');
      expect(res.data.routerId).toBe('10.0.0.1');
    });

    it('retrieves OSPF neighbors', async () => {
      mockApi.mockGet('/api/quagga/ospf/neighbors', {
        neighbors: [
          { neighborId: '10.0.0.2', state: 'Full/DR', address: '10.0.0.2', interface: 'vtnet0' },
        ],
      });

      const tool = plugin.getTools().find(t => t.name === 'routing_list_ospf_neighbors');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res).toBeDefined();
      expect(res.neighbors).toHaveLength(1);
      expect(res.neighbors[0].neighborId).toBe('10.0.0.2');
    });
  });

  describe('Routing table diagnostics', () => {
    it('retrieves system routing table', async () => {
      mockApi.mockGet('/api/diagnostics/interface/getRoutes', [
        { proto: 'ipv4', destination: 'default', gateway: '192.168.1.1', interface: 'wan' },
        { proto: 'ipv4', destination: '10.0.0.0/24', gateway: 'link#1', interface: 'lan' },
      ]);

      const tool = plugin.getTools().find(t => t.name === 'routing_get_routing_table');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res).toBeDefined();
      expect(res.routes).toHaveLength(2);
      expect(res.count).toBe(2);
      expect(res.routes[0].destination).toBe('default');
    });
  });

  describe('Resources', () => {
    it('reads routing://bgp resource', async () => {
      mockApi.mockGet('/api/quagga/bgp/status', { status: 'running' });
      mockApi.mockGet('/api/quagga/bgp/neighbors', { neighbors: [] });

      const resource = plugin.getResources().find(r => r.uri === 'routing://bgp');
      expect(resource).toBeDefined();

      const data = await resource!.handler();
      const parsed = JSON.parse(data.content);
      expect(parsed.status.status).toBe('running');
      expect(parsed.neighbors.neighbors).toHaveLength(0);
    });

    it('reads routing://ospf resource', async () => {
      mockApi.mockGet('/api/quagga/ospf/status', { status: 'running' });
      mockApi.mockGet('/api/quagga/ospf/neighbors', { neighbors: [] });

      const resource = plugin.getResources().find(r => r.uri === 'routing://ospf');
      expect(resource).toBeDefined();

      const data = await resource!.handler();
      const parsed = JSON.parse(data.content);
      expect(parsed.status.status).toBe('running');
      expect(parsed.neighbors.neighbors).toHaveLength(0);
    });

    it('reads routing://table resource', async () => {
      mockApi.mockGet('/api/diagnostics/interface/getRoutes', [
        { destination: 'default', gateway: '192.168.1.1' },
      ]);

      const resource = plugin.getResources().find(r => r.uri === 'routing://table');
      expect(resource).toBeDefined();

      const data = await resource!.handler();
      const parsed = JSON.parse(data.content);
      expect(parsed.routes).toHaveLength(1);
    });
  });

  describe('Health Check', () => {
    it('reports healthy when routing table is accessible', async () => {
      mockApi.mockGet('/api/diagnostics/interface/getRoutes', []);

      const health = await plugin.healthCheck();
      expect(health.healthy).toBe(true);
      expect(health.status).toBe('healthy');
    });

    it('reports degraded when routing table query fails', async () => {
      mockApi.mockGet('/api/diagnostics/interface/getRoutes', () => {
        throw new Error('Connection refused');
      });

      const health = await plugin.healthCheck();
      expect(health.healthy).toBe(false);
      expect(health.status).toBe('degraded');
    });
  });
});

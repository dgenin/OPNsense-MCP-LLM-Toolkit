import { describe, it, expect, beforeEach } from 'vitest';
import TrafficShaperPlugin from '../../src/plugins/traffic/traffic-shaper/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Traffic Shaper Plugin', () => {
  let plugin: TrafficShaperPlugin;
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

    plugin = new TrafficShaperPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Pipes CRUD', () => {
    it('lists pipes', async () => {
      mockApi.mockGet('/api/trafficshaper/settings/searchPipes', {
        rows: [
          { uuid: 'pipe-1', bandwidth: '100', bandwidthMetric: 'Mbit', description: 'WAN Download' },
        ],
        rowCount: 1,
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_list_pipes');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res.pipes).toHaveLength(1);
      expect(res.pipes[0].uuid).toBe('pipe-1');
      expect(res.count).toBe(1);
    });

    it('creates a pipe', async () => {
      mockApi.mockPost('/api/trafficshaper/settings/addPipe', {
        result: 'saved',
        uuid: 'pipe-new-uuid',
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_create_pipe');
      expect(tool).toBeDefined();

      const res = await tool!.handler({
        bandwidth: 50,
        bandwidthMetric: 'Mbit',
        description: 'WAN Upload',
      });
      expect(res.success).toBe(true);
      expect(res.uuid).toBe('pipe-new-uuid');
    });

    it('updates a pipe', async () => {
      mockApi.mockPost('/api/trafficshaper/settings/setPipe/pipe-1', {
        result: 'saved',
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_update_pipe');
      expect(tool).toBeDefined();

      const res = await tool!.handler({
        uuid: 'pipe-1',
        bandwidth: 80,
      });
      expect(res.success).toBe(true);
    });

    it('deletes a pipe', async () => {
      mockApi.mockPost('/api/trafficshaper/settings/delPipe/pipe-1', {
        result: 'deleted',
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_delete_pipe');
      expect(tool).toBeDefined();

      const res = await tool!.handler({ uuid: 'pipe-1' });
      expect(res.success).toBe(true);
    });
  });

  describe('Queues CRUD', () => {
    it('lists queues', async () => {
      mockApi.mockGet('/api/trafficshaper/settings/searchQueues', {
        rows: [
          { uuid: 'q-1', pipe: 'pipe-1', weight: 50, description: 'Normal Priority' },
        ],
        rowCount: 1,
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_list_queues');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res.queues).toHaveLength(1);
      expect(res.queues[0].uuid).toBe('q-1');
      expect(res.count).toBe(1);
    });

    it('creates a queue', async () => {
      mockApi.mockPost('/api/trafficshaper/settings/addQueue', {
        result: 'saved',
        uuid: 'q-new-uuid',
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_create_queue');
      expect(tool).toBeDefined();

      const res = await tool!.handler({
        pipe: 'pipe-1',
        weight: 100,
        description: 'High Priority',
      });
      expect(res.success).toBe(true);
      expect(res.uuid).toBe('q-new-uuid');
    });

    it('deletes a queue', async () => {
      mockApi.mockPost('/api/trafficshaper/settings/delQueue/q-1', {
        result: 'deleted',
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_delete_queue');
      expect(tool).toBeDefined();

      const res = await tool!.handler({ uuid: 'q-1' });
      expect(res.success).toBe(true);
    });
  });

  describe('Rules CRUD', () => {
    it('lists rules', async () => {
      mockApi.mockGet('/api/trafficshaper/settings/searchRules', {
        rows: [
          { uuid: 'rule-1', target: 'pipe-1', proto: 'ip', description: 'Shape all IP' },
        ],
        rowCount: 1,
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_list_rules');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res.rules).toHaveLength(1);
      expect(res.rules[0].uuid).toBe('rule-1');
      expect(res.count).toBe(1);
    });

    it('creates a rule', async () => {
      mockApi.mockPost('/api/trafficshaper/settings/addRule', {
        result: 'saved',
        uuid: 'rule-new-uuid',
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_create_rule');
      expect(tool).toBeDefined();

      const res = await tool!.handler({
        interface: 'wan',
        direction: 'out',
        target: 'pipe-1',
        proto: 'tcp',
        dst_port: '443',
        description: 'Shape HTTPS',
      });
      expect(res.success).toBe(true);
      expect(res.uuid).toBe('rule-new-uuid');
    });

    it('deletes a rule', async () => {
      mockApi.mockPost('/api/trafficshaper/settings/delRule/rule-1', {
        result: 'deleted',
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_delete_rule');
      expect(tool).toBeDefined();

      const res = await tool!.handler({ uuid: 'rule-1' });
      expect(res.success).toBe(true);
    });
  });

  describe('Apply changes', () => {
    it('calls trafficshaper service reconfigure', async () => {
      mockApi.mockPost('/api/trafficshaper/service/reconfigure', {
        status: 'ok',
      });

      const tool = plugin.getTools().find(t => t.name === 'traffic_apply');
      expect(tool).toBeDefined();

      const res = await tool!.handler({});
      expect(res.success).toBe(true);
      expect(res.status).toBe('ok');
    });
  });

  describe('Resources', () => {
    it('reads traffic://pipes, traffic://queues, traffic://rules', async () => {
      mockApi.mockGet('/api/trafficshaper/settings/searchPipes', { rows: [{ uuid: 'p1' }] });
      mockApi.mockGet('/api/trafficshaper/settings/searchQueues', { rows: [{ uuid: 'q1' }] });
      mockApi.mockGet('/api/trafficshaper/settings/searchRules', { rows: [{ uuid: 'r1' }] });

      const pipesRes = plugin.getResources().find(r => r.uri === 'traffic://pipes');
      const queuesRes = plugin.getResources().find(r => r.uri === 'traffic://queues');
      const rulesRes = plugin.getResources().find(r => r.uri === 'traffic://rules');

      expect(pipesRes).toBeDefined();
      expect(queuesRes).toBeDefined();
      expect(rulesRes).toBeDefined();

      const pipesData = JSON.parse((await pipesRes!.handler()).content);
      const queuesData = JSON.parse((await queuesRes!.handler()).content);
      const rulesData = JSON.parse((await rulesRes!.handler()).content);

      expect(pipesData.pipes).toHaveLength(1);
      expect(queuesData.queues).toHaveLength(1);
      expect(rulesData.rules).toHaveLength(1);
    });
  });

  describe('Health Check', () => {
    it('reports healthy when pipes search succeeds', async () => {
      mockApi.mockGet('/api/trafficshaper/settings/searchPipes', { rows: [] });

      const health = await plugin.healthCheck();
      expect(health.healthy).toBe(true);
      expect(health.status).toBe('healthy');
    });

    it('reports unhealthy when API call fails', async () => {
      mockApi.mockGet('/api/trafficshaper/settings/searchPipes', () => {
        throw new Error('API connection timeout');
      });

      const health = await plugin.healthCheck();
      expect(health.healthy).toBe(false);
      expect(health.status).toBe('unhealthy');
    });
  });
});

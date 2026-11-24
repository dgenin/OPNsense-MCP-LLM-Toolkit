import { describe, it, expect, beforeEach } from 'vitest';
import FirewallPlugin from '../../src/plugins/core/core-firewall/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Core Firewall Plugin', () => {
  let plugin: FirewallPlugin;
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
      config: {
        cacheRules: false,
        enableRuleMonitoring: false,
      },
      getPlugin: () => undefined,
    };

    plugin = new FirewallPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Rule Operations', () => {
    it('lists rules with filtering', async () => {
      mockApi.mockGet('/api/firewall/filter/searchRule', {
        rows: [
          { uuid: 'r1', interface: 'lan', enabled: '1', action: 'pass' },
          { uuid: 'r2', interface: 'wan', enabled: '0', action: 'block' },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'firewall_list_rules');
      expect(listTool).toBeDefined();

      const all = await listTool!.handler({});
      expect(all.count).toBe(2);

      const lanOnly = await listTool!.handler({ interface: 'lan' });
      expect(lanOnly.count).toBe(1);
      expect(lanOnly.rules[0].uuid).toBe('r1');
    });

    it('falls back to /api/firewall/filter/get when searchRule returns 404', async () => {
      mockApi.mockGet('/api/firewall/filter/searchRule', () => {
        const err: any = new Error('Endpoint not found');
        err.statusCode = 404;
        throw err;
      });
      mockApi.mockGet('/api/firewall/filter/get', {
        filter: {
          rules: {
            rule: {
              'uuid-fallback-1': {
                enabled: '1',
                sequence: '1',
                interface: 'lan',
                action: 'pass',
                description: 'Fallback rule 1',
              },
            },
          },
        },
      });

      const listTool = plugin.getTools().find((t) => t.name === 'firewall_list_rules');
      const res = await listTool!.handler({});
      expect(res.count).toBe(1);
      expect(res.rules[0].uuid).toBe('uuid-fallback-1');
      expect(res.rules[0].description).toBe('Fallback rule 1');
    });

    it('creates rule and honors deferred apply flag', async () => {
      mockApi.mockPost('/api/firewall/filter/addRule', { result: 'saved', uuid: 'new-uuid' });
      let applyCalled = false;
      mockApi.mockPost('/api/firewall/filter/apply', () => {
        applyCalled = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'firewall_create_rule');

      // 1. With apply: false
      const deferredResult = await createTool!.handler({
        interface: 'lan',
        direction: 'in',
        action: 'pass',
        apply: false,
      });

      expect(deferredResult.success).toBe(true);
      expect(deferredResult.applied).toBe(false);
      expect(deferredResult.uuid).toBe('new-uuid');
      expect(applyCalled).toBe(false);

      // 2. With default apply (true)
      const appliedResult = await createTool!.handler({
        interface: 'lan',
        direction: 'in',
        action: 'pass',
      });
      expect(appliedResult.success).toBe(true);
      expect(appliedResult.applied).toBe(true);
      expect(applyCalled).toBe(true);
    });

    it('updates, toggles, and deletes rules', async () => {
      mockApi.mockPost('/api/firewall/filter/setRule/r1', { result: 'saved' });
      mockApi.mockPost('/api/firewall/filter/toggleRule/r1', { result: 'saved', enabled: '0' });
      mockApi.mockPost('/api/firewall/filter/delRule/r1', { result: 'deleted' });
      mockApi.mockPost('/api/firewall/filter/apply', { status: 'ok' });

      const updateTool = plugin.getTools().find((t) => t.name === 'firewall_update_rule');
      const toggleTool = plugin.getTools().find((t) => t.name === 'firewall_toggle_rule');
      const delTool = plugin.getTools().find((t) => t.name === 'firewall_delete_rule');

      const updateRes = await updateTool!.handler({ uuid: 'r1', rule: { descr: 'test' }, apply: false });
      expect(updateRes.success).toBe(true);
      expect(updateRes.applied).toBe(false);

      const toggleRes = await toggleTool!.handler({ uuid: 'r1', apply: false });
      expect(toggleRes.success).toBe(true);
      expect(toggleRes.enabled).toBe(false);

      const delRes = await delTool!.handler({ uuid: 'r1', apply: false });
      expect(delRes.success).toBe(true);
    });
  });

  describe('Alias Operations', () => {
    it('lists aliases using POST searchItem with rowCount -1', async () => {
      mockApi.mockPost('/api/firewall/alias/searchItem', {
        rows: [
          { uuid: 'a1', name: 'WebServers', type: 'host', content: '192.168.1.10' },
          { uuid: 'a2', name: 'HTTP_Ports', type: 'port', content: '80 443' },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'firewall_list_aliases');
      expect(listTool).toBeDefined();

      const res = await listTool!.handler({});
      expect(res.count).toBe(2);

      // Verify POST call was recorded with rowCount -1
      const lastCall = mockApi.recordedCalls.find((c) => c.path === '/api/firewall/alias/searchItem');
      expect(lastCall).toBeDefined();
      expect(lastCall?.data).toEqual({ current: 1, rowCount: -1 });

      // Filter by type
      const filtered = await listTool!.handler({ type: 'host' });
      expect(filtered.count).toBe(1);
      expect(filtered.aliases[0].name).toBe('WebServers');
    });

    it('gets alias by UUID', async () => {
      mockApi.mockGet('/api/firewall/alias/getItem/a1', {
        alias: { name: 'WebServers', type: 'host', content: '192.168.1.10' },
      });

      const getTool = plugin.getTools().find((t) => t.name === 'firewall_get_alias');
      const res = await getTool!.handler({ uuid: 'a1' });
      expect(res.name).toBe('WebServers');
    });

    it('creates, updates, and deletes aliases with deferred apply support', async () => {
      mockApi.mockPost('/api/firewall/alias/addItem', { result: 'saved', uuid: 'new-alias' });
      mockApi.mockPost('/api/firewall/alias/setItem/a1', { result: 'saved' });
      mockApi.mockPost('/api/firewall/alias/delItem/a1', { result: 'deleted' });
      let reconfigureCalled = false;
      mockApi.mockPost('/api/firewall/alias/reconfigure', () => {
        reconfigureCalled = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'firewall_create_alias');
      const updateTool = plugin.getTools().find((t) => t.name === 'firewall_update_alias');
      const delTool = plugin.getTools().find((t) => t.name === 'firewall_delete_alias');

      // Create with deferred apply
      const createRes = await createTool!.handler({
        name: 'Blocklist',
        type: 'network',
        content: '198.51.100.0/24',
        apply: false,
      });
      expect(createRes.success).toBe(true);
      expect(createRes.applied).toBe(false);
      expect(reconfigureCalled).toBe(false);

      // Update with apply: true
      const updateRes = await updateTool!.handler({
        uuid: 'a1',
        alias: { content: '198.51.100.0/24 203.0.113.0/24' },
        apply: true,
      });
      expect(updateRes.success).toBe(true);
      expect(updateRes.applied).toBe(true);
      expect(reconfigureCalled).toBe(true);

      // Delete with deferred apply
      const delRes = await delTool!.handler({ uuid: 'a1', apply: false });
      expect(delRes.success).toBe(true);
    });

    it('triggers alias reconfigure directly', async () => {
      mockApi.mockPost('/api/firewall/alias/reconfigure', { status: 'ok' });
      const reconfigTool = plugin.getTools().find((t) => t.name === 'firewall_apply_alias_changes');
      const res = await reconfigTool!.handler({});
      expect(res.success).toBe(true);
    });
  });
});

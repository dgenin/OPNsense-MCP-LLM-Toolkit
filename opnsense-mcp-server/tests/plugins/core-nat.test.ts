import { describe, it, expect, beforeEach } from 'vitest';
import NatPlugin from '../../src/plugins/core/core-nat/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Core NAT Plugin', () => {
  let plugin: NatPlugin;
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

    plugin = new NatPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Outbound NAT Operations', () => {
    it('lists outbound rules and gets mode', async () => {
      mockApi.mockPost('/api/firewall/source_nat/searchRule', {
        rows: [
          { uuid: 'nat-out-1', interface: 'wan', source_net: '192.168.10.0/24' },
        ],
      });
      mockApi.mockGet('/api/firewall/source_nat/getMode', { mode: 'hybrid' });

      const listTool = plugin.getTools().find((t) => t.name === 'nat_list_outbound');
      const getModeTool = plugin.getTools().find((t) => t.name === 'nat_get_mode');

      const listRes = await listTool!.handler({});
      expect(listRes.count).toBe(1);
      expect(listRes.mode).toBe('hybrid');

      const modeRes = await getModeTool!.handler({});
      expect(modeRes.mode).toBe('hybrid');
    });

    it('sets outbound NAT mode with deferred and immediate apply', async () => {
      mockApi.mockPost('/api/firewall/source_nat/setMode', { result: 'saved' });
      let applyCalled = false;
      mockApi.mockPost('/api/firewall/dnat/apply', () => {
        applyCalled = true;
        return { status: 'ok' };
      });

      const setModeTool = plugin.getTools().find((t) => t.name === 'nat_set_mode');

      // Deferred apply
      const deferredRes = await setModeTool!.handler({ mode: 'manual', apply: false });
      expect(deferredRes.success).toBe(true);
      expect(deferredRes.applied).toBe(false);
      expect(applyCalled).toBe(false);

      // Immediate apply
      const appliedRes = await setModeTool!.handler({ mode: 'hybrid', apply: true });
      expect(appliedRes.success).toBe(true);
      expect(appliedRes.applied).toBe(true);
      expect(applyCalled).toBe(true);
    });
  });

  describe('Port Forwarding Operations', () => {
    it('lists port forward rules with optional interface filter', async () => {
      mockApi.mockPost('/api/firewall/dnat/searchRule', {
        rows: [
          { uuid: 'pf-1', interface: 'wan', destination_port: '8080', target: '192.168.1.100', local_port: '80' },
          { uuid: 'pf-2', interface: 'opt1', destination_port: '2222', target: '192.168.2.50', local_port: '22' },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'nat_list_port_forwards');
      const all = await listTool!.handler({});
      expect(all.count).toBe(2);

      const filtered = await listTool!.handler({ interface: 'wan' });
      expect(filtered.count).toBe(1);
      expect(filtered.rules[0].destination_port).toBe('8080');
    });

    it('creates port forward rule with explicit parameters (no hardcoded personal subnets)', async () => {
      mockApi.mockPost('/api/firewall/dnat/addRule', { result: 'saved', uuid: 'new-pf-uuid' });
      let applyCalled = false;
      mockApi.mockPost('/api/firewall/dnat/apply', () => {
        applyCalled = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'nat_create_port_forward');

      // Must fail if target_ip is missing
      await expect(
        createTool!.handler({
          interface: 'wan',
          protocol: 'tcp',
          destination_port: '443',
          target_ip: '',
          local_port: '8443',
        })
      ).rejects.toThrow('Target IP address is required');

      // Successful creation with deferred apply
      const res = await createTool!.handler({
        interface: 'wan',
        protocol: 'tcp',
        destination_port: '8443',
        target_ip: '172.16.5.20',
        local_port: '443',
        description: 'Web UI',
        apply: false,
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('new-pf-uuid');
      expect(res.applied).toBe(false);
      expect(applyCalled).toBe(false);

      const call = mockApi.recordedCalls.find((c) => c.path === '/api/firewall/dnat/addRule');
      expect(call?.data.rule.target).toBe('172.16.5.20');
      expect(call?.data.rule.local_port).toBe('443');
    });

    it('deletes port forward rule by UUID', async () => {
      mockApi.mockPost('/api/firewall/dnat/delRule/pf-123', { result: 'deleted' });
      mockApi.mockPost('/api/firewall/dnat/apply', { status: 'ok' });

      const delTool = plugin.getTools().find((t) => t.name === 'nat_delete_port_forward');
      const res = await delTool!.handler({ uuid: 'pf-123', apply: true });

      expect(res.success).toBe(true);
      expect(res.applied).toBe(true);

      const call = mockApi.recordedCalls.find((c) => c.path === '/api/firewall/dnat/delRule/pf-123');
      expect(call).toBeDefined();
    });
  });
});

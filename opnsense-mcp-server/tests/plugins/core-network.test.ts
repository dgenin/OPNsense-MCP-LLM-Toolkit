import { describe, it, expect, beforeEach } from 'vitest';
import NetworkPlugin from '../../src/plugins/core/core-network/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Core Network Plugin', () => {
  let plugin: NetworkPlugin;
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

    plugin = new NetworkPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('VLAN Management', () => {
    it('lists and gets VLANs by UUID or tag', async () => {
      mockApi.mockPost('/api/interfaces/vlan_settings/searchItem', {
        rows: [
          { uuid: 'vlan-1', if: 'igc0', tag: '10', descr: 'Management', vlanif: 'vlan0.10' },
          { uuid: 'vlan-2', if: 'igc0', tag: '20', descr: 'IoT', vlanif: 'vlan0.20' },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'network_list_vlans');
      const getTool = plugin.getTools().find((t) => t.name === 'network_get_vlan');

      const listRes = await listTool!.handler({});
      expect(listRes.count).toBe(2);

      const byUuid = await getTool!.handler({ identifier: 'vlan-1' });
      expect(byUuid?.descr).toBe('Management');

      const byTag = await getTool!.handler({ identifier: '20' });
      expect(byTag?.descr).toBe('IoT');

      const notFound = await getTool!.handler({ identifier: '99' });
      expect(notFound).toBeNull();
    });

    it('creates a VLAN and validates tag range and duplicates', async () => {
      mockApi.mockPost('/api/interfaces/vlan_settings/searchItem', {
        rows: [{ uuid: 'vlan-1', if: 'igc0', tag: '10' }],
      });
      mockApi.mockPost('/api/interfaces/vlan_settings/addItem', { uuid: 'new-vlan-uuid' });
      let reconfigureCalled = false;
      mockApi.mockPost('/api/interfaces/vlan_settings/reconfigure', () => {
        reconfigureCalled = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'network_create_vlan');

      // Duplicate tag validation
      await expect(
        createTool!.handler({ if: 'igc0', tag: '10' })
      ).rejects.toThrow('already exists');

      // Invalid tag validation
      await expect(
        createTool!.handler({ if: 'igc0', tag: '5000' })
      ).rejects.toThrow('between 1 and 4094');

      // Non-integer tag validation (F-02)
      await expect(
        createTool!.handler({ if: 'igc0', tag: '10abc' })
      ).rejects.toThrow('Must be an integer between 1 and 4094');

      // Successful creation with deferred apply
      const resDeferred = await createTool!.handler({
        if: 'igc0',
        tag: '30',
        descr: 'Guest',
        apply: false,
      });
      expect(resDeferred.success).toBe(true);
      expect(resDeferred.applied).toBe(false);
      expect(reconfigureCalled).toBe(false);

      // Successful creation with immediate apply
      const resApplied = await createTool!.handler({
        if: 'igc0',
        tag: '40',
        descr: 'DMZ',
        apply: true,
      });
      expect(resApplied.success).toBe(true);
      expect(resApplied.applied).toBe(true);
      expect(reconfigureCalled).toBe(true);
    });

    it('deletes VLAN by UUID or tag', async () => {
      mockApi.mockPost('/api/interfaces/vlan_settings/searchItem', {
        rows: [{ uuid: 'vlan-del-1', if: 'igc0', tag: '50' }],
      });
      mockApi.mockPost('/api/interfaces/vlan_settings/delItem/vlan-del-1', { result: 'deleted' });
      mockApi.mockPost('/api/interfaces/vlan_settings/reconfigure', { status: 'ok' });

      const delTool = plugin.getTools().find((t) => t.name === 'network_delete_vlan');

      // Delete by tag
      const res = await delTool!.handler({ identifier: '50', apply: false });
      expect(res.success).toBe(true);
      expect(res.applied).toBe(false);
    });
  });

  describe('Interface Operations', () => {
    it('lists interfaces and resolves dynamically without hardcoded fallbacks', async () => {
      mockApi.mockGet('/api/interfaces/overview/list', [
        { name: 'WAN', device: 'igc0', status: 'up', ipaddr: '203.0.113.5' },
        { name: 'LAN', device: 'igc1', status: 'up', ipaddr: '192.168.1.1' },
        { name: 'DMZ_VLAN', device: 'vlan0.6', descr: 'Demilitarized Zone', status: 'up', ipaddr: '10.50.0.1' },
      ]);

      const listTool = plugin.getTools().find((t) => t.name === 'network_list_interfaces');
      const getTool = plugin.getTools().find((t) => t.name === 'network_get_interface_config');

      const listRes = await listTool!.handler({});
      expect(listRes.count).toBe(3);

      // Resolve by exact device
      const lan = await getTool!.handler({ interface: 'igc1' });
      expect(lan.name).toBe('LAN');

      // Resolve by name
      const wan = await getTool!.handler({ interface: 'wan' });
      expect(wan.device).toBe('igc0');

      // Resolve by description
      const dmz = await getTool!.handler({ interface: 'Demilitarized Zone' });
      expect(dmz.device).toBe('vlan0.6');

      // Non-existent interface must throw error and NOT fall back to opt1
      await expect(
        getTool!.handler({ interface: 'non_existent_if' })
      ).rejects.toThrow('not found');
    });
  });

  describe('ARP Operations', () => {
    it('lists and finds ARP entries by IP and MAC', async () => {
      mockApi.mockGet('/api/diagnostics/interface/getArp', {
        rows: [
          { ip: '192.168.1.50', mac: '00:11:22:33:44:55', intf: 'lan', hostname: 'printer' },
          { ip: '192.168.1.60', mac: 'AA:BB:CC:DD:EE:FF', intf: 'lan', hostname: 'desktop' },
          { ip: '203.0.113.1', mac: 'DE:AD:BE:EF:00:01', intf: 'wan', hostname: 'gateway' },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'network_list_arp');
      const byIpTool = plugin.getTools().find((t) => t.name === 'network_find_arp_by_ip');
      const byMacTool = plugin.getTools().find((t) => t.name === 'network_find_arp_by_mac');

      const all = await listTool!.handler({});
      expect(all.count).toBe(3);

      const filtered = await listTool!.handler({ interface: 'wan' });
      expect(filtered.count).toBe(1);
      expect(filtered.entries[0].ip).toBe('203.0.113.1');

      const foundIp = await byIpTool!.handler({ ip: '192.168.1.50' });
      expect(foundIp?.hostname).toBe('printer');

      // Look up MAC without colons
      const foundMacNoColons = await byMacTool!.handler({ mac: 'aabbccddeeff' });
      expect(foundMacNoColons?.ip).toBe('192.168.1.60');

      // Look up MAC with colons
      const foundMacColons = await byMacTool!.handler({ mac: 'AA:BB:CC:DD:EE:FF' });
      expect(foundMacColons?.ip).toBe('192.168.1.60');
    });

    it('flushes ARP table or specific entry', async () => {
      mockApi.mockPost('/api/diagnostics/interface/flushArp', { status: 'ok' });
      const flushTool = plugin.getTools().find((t) => t.name === 'network_flush_arp');

      const res = await flushTool!.handler({ address: '192.168.1.50' });
      expect(res.success).toBe(true);

      const call = mockApi.recordedCalls.find((c) => c.path === '/api/diagnostics/interface/flushArp');
      expect(call?.data).toEqual({ address: '192.168.1.50' });
    });
  });
});

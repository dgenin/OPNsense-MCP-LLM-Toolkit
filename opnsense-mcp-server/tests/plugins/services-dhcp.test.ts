import { describe, it, expect, beforeEach } from 'vitest';
import DhcpPlugin from '../../src/plugins/services/services-dhcp/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Services DHCP Plugin', () => {
  let plugin: DhcpPlugin;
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

    plugin = new DhcpPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Lease Inspection & Backend Caching', () => {
    it('detects and caches dnsmasq backend on first query', async () => {
      mockApi.mockPost('/api/dnsmasq/leases/search', {
        rows: [
          {
            address: '192.168.1.105',
            hwaddr: 'AA:BB:CC:DD:EE:01',
            hostname: 'workstation',
            descr: 'Office PC',
          },
        ],
      });

      expect(plugin.getActiveBackend()).toBeNull();

      const listTool = plugin.getTools().find((t) => t.name === 'dhcp_list_leases');
      const res = await listTool!.handler({});

      expect(res.count).toBe(1);
      expect(res.backend).toBe('dnsmasq');
      expect(res.leases[0].address).toBe('192.168.1.105');
      expect(res.leases[0].mac).toBe('aa:bb:cc:dd:ee:01');
      expect(res.leases[0].hostname).toBe('workstation');
      expect(plugin.getActiveBackend()).toBe('dnsmasq');

      // Subsequent query should use cached backend first
      const res2 = await listTool!.handler({});
      expect(res2.backend).toBe('dnsmasq');
      expect(plugin.getActiveBackend()).toBe('dnsmasq');
    });

    it('falls back to Kea when dnsmasq fails and caches Kea', async () => {
      // dnsmasq fails (not mocked / returns error)
      mockApi.mockPost('/api/kea/leases4/search', {
        rows: [
          {
            address: '10.0.1.50',
            hwaddr: '00:11:22:33:44:55',
            hostname: 'kea-host',
          },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'dhcp_list_leases');
      const res = await listTool!.handler({});

      expect(res.count).toBe(1);
      expect(res.backend).toBe('kea');
      expect(res.leases[0].address).toBe('10.0.1.50');
      expect(plugin.getActiveBackend()).toBe('kea');
    });

    it('falls back to ISC when both dnsmasq and kea fail', async () => {
      mockApi.mockPost('/api/dhcpv4/leases/searchLease', {
        rows: [
          {
            address: '172.16.0.22',
            mac: 'FE:DC:BA:98:76:54',
            hostname: 'isc-client',
          },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'dhcp_list_leases');
      const res = await listTool!.handler({});

      expect(res.count).toBe(1);
      expect(res.backend).toBe('isc');
      expect(res.leases[0].address).toBe('172.16.0.22');
      expect(res.leases[0].mac).toBe('fe:dc:ba:98:76:54');
      expect(plugin.getActiveBackend()).toBe('isc');
    });
  });

  describe('Static Reservations CRUD', () => {
    it('lists static mappings for the active backend', async () => {
      plugin.setActiveBackend('dnsmasq');
      mockApi.mockPost('/api/dnsmasq/settings/searchHost', {
        rows: [
          {
            uuid: 'uuid-host-1',
            mac: 'AA:BB:CC:11:22:33',
            ip: '192.168.1.50',
            host: 'nas',
            descr: 'Storage',
          },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'dhcp_list_static_mappings');
      const res = await listTool!.handler({});

      expect(res.count).toBe(1);
      expect(res.mappings[0].uuid).toBe('uuid-host-1');
      expect(res.mappings[0].ipaddr).toBe('192.168.1.50');
      expect(res.mappings[0].hostname).toBe('nas');
    });

    it('creates static mapping with deferred reconfigure', async () => {
      plugin.setActiveBackend('dnsmasq');
      mockApi.mockPost('/api/dnsmasq/settings/addHost', { uuid: 'created-uuid' });
      let reconfigureCalled = false;
      mockApi.mockPost('/api/dnsmasq/service/reconfigure', () => {
        reconfigureCalled = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'dhcp_create_static_mapping');
      const res = await createTool!.handler({
        mac: '00:AA:BB:CC:DD:EE',
        ipaddr: '192.168.1.200',
        hostname: 'printer',
        apply: false,
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('created-uuid');
      expect(res.applied).toBe(false);
      expect(reconfigureCalled).toBe(false);
    });

    it('creates static mapping with immediate reconfigure', async () => {
      plugin.setActiveBackend('kea');
      mockApi.mockPost('/api/kea/dhcp4/addReservation', { uuid: 'kea-uuid' });
      let reconfigureCalled = false;
      mockApi.mockPost('/api/kea/service/reconfigure', () => {
        reconfigureCalled = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'dhcp_create_static_mapping');
      const res = await createTool!.handler({
        mac: '00:11:22:33:44:55',
        ipaddr: '10.0.0.100',
        hostname: 'server1',
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('kea-uuid');
      expect(res.applied).toBe(true);
      expect(reconfigureCalled).toBe(true);
    });

    it('deletes static mapping and triggers reconfigure', async () => {
      plugin.setActiveBackend('isc');
      mockApi.mockPost('/api/dhcpv4/settings/delStaticMap/map-to-delete', { result: 'deleted' });
      let reconfigureCalled = false;
      mockApi.mockPost('/api/dhcpv4/service/reconfigure', () => {
        reconfigureCalled = true;
        return { status: 'ok' };
      });

      const deleteTool = plugin.getTools().find((t) => t.name === 'dhcp_delete_static_mapping');
      const res = await deleteTool!.handler({
        uuid: 'map-to-delete',
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.applied).toBe(true);
      expect(reconfigureCalled).toBe(true);
    });
  });

  describe('DHCP Service Reconfiguration', () => {
    it('calls active backend reconfigure endpoint', async () => {
      plugin.setActiveBackend('dnsmasq');
      mockApi.mockPost('/api/dnsmasq/service/reconfigure', { status: 'ok' });

      const reconfigTool = plugin.getTools().find((t) => t.name === 'dhcp_reconfigure');
      const res = await reconfigTool!.handler({});

      expect(res.success).toBe(true);
      expect(res.backend).toBe('dnsmasq');
      expect(res.status).toBe('ok');
    });

    it('allows reconfigure backend override', async () => {
      mockApi.mockPost('/api/kea/service/reconfigure', { status: 'reloaded' });

      const reconfigTool = plugin.getTools().find((t) => t.name === 'dhcp_reconfigure');
      const res = await reconfigTool!.handler({ backend: 'kea' });

      expect(res.success).toBe(true);
      expect(res.backend).toBe('kea');
      expect(res.status).toBe('reloaded');
    });
  });
});

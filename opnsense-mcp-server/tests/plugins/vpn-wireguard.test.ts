import { describe, it, expect, beforeEach } from 'vitest';
import WireGuardPlugin from '../../src/plugins/vpn/vpn-wireguard/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('VPN WireGuard Plugin', () => {
  let plugin: WireGuardPlugin;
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

    plugin = new WireGuardPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Diagnostics & Status', () => {
    it('retrieves daemon status and show diagnostics', async () => {
      mockApi.mockGet('/api/wireguard/service/status', {
        status: 'running',
      });
      mockApi.mockGet('/api/wireguard/service/show', {
        wg0: {
          publicKey: 'server-pubkey==',
          listenPort: 51820,
          peers: {
            'peer-pubkey==': {
              endpoint: '198.51.100.10:51820',
              latestHandshake: 1700000000,
              transferRx: 1048576,
              transferTx: 2097152,
            },
          },
        },
      });

      const statusTool = plugin.getTools().find(t => t.name === 'wireguard_status');
      const showTool = plugin.getTools().find(t => t.name === 'wireguard_show');

      const statusRes = await statusTool!.handler({});
      expect(statusRes.running).toBe(true);

      const showRes = await showTool!.handler({});
      expect(showRes.diagnostics.wg0.listenPort).toBe(51820);
    });

    it('generates cryptographic keypair', async () => {
      mockApi.mockPost('/api/wireguard/general/generateKeyPair', {
        pubkey: 'generated-pubkey==',
        privkey: 'generated-privkey==',
      });

      const genTool = plugin.getTools().find(t => t.name === 'wireguard_generate_keypair');
      const res = await genTool!.handler({});

      expect(res.pubkey).toBe('generated-pubkey==');
      expect(res.privkey).toBe('generated-privkey==');
    });
  });

  describe('Server Tunnel CRUD', () => {
    it('lists servers and creates a server tunnel', async () => {
      mockApi.mockPost('/api/wireguard/server/searchServer', {
        rows: [{ uuid: 'wg-srv-1', name: 'wg0', port: '51820', tunneladdress: '10.10.0.1/24' }],
      });
      mockApi.mockPost('/api/wireguard/general/generateKeyPair', {
        pubkey: 'auto-pubkey==',
        privkey: 'auto-privkey==',
      });
      mockApi.mockPost('/api/wireguard/server/addServer', { uuid: 'new-wg-srv-uuid' });
      let reconfigureCalled = false;
      mockApi.mockPost('/api/wireguard/service/reconfigure', () => {
        reconfigureCalled = true;
        return { status: 'ok' };
      });

      const listTool = plugin.getTools().find(t => t.name === 'wireguard_list_servers');
      const createTool = plugin.getTools().find(t => t.name === 'wireguard_create_server');

      const listRes = await listTool!.handler({});
      expect(listRes.count).toBe(1);
      expect(listRes.servers[0].uuid).toBe('wg-srv-1');

      const createRes = await createTool!.handler({
        name: 'wg1',
        port: 51821,
        tunneladdress: '10.10.1.1/24',
        apply: true,
      });

      expect(createRes.success).toBe(true);
      expect(createRes.uuid).toBe('new-wg-srv-uuid');
      expect(createRes.pubkey).toBe('auto-pubkey==');
      expect(reconfigureCalled).toBe(true);
    });

    it('deletes server tunnel by uuid', async () => {
      mockApi.mockPost('/api/wireguard/server/delServer/wg-del-1', { result: 'deleted' });
      mockApi.mockPost('/api/wireguard/service/reconfigure', { status: 'ok' });

      const delTool = plugin.getTools().find(t => t.name === 'wireguard_delete_server');
      const res = await delTool!.handler({ uuid: 'wg-del-1', apply: true });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('wg-del-1');
    });
  });

  describe('Client Peer CRUD', () => {
    it('lists clients and creates peer configuration', async () => {
      mockApi.mockPost('/api/wireguard/client/searchClient', {
        rows: [{ uuid: 'client-1', name: 'laptop', pubkey: 'client-pub==' }],
      });
      mockApi.mockPost('/api/wireguard/client/addClient', { uuid: 'created-client-uuid' });
      mockApi.mockPost('/api/wireguard/service/reconfigure', { status: 'ok' });

      const listTool = plugin.getTools().find(t => t.name === 'wireguard_list_clients');
      const createTool = plugin.getTools().find(t => t.name === 'wireguard_create_client');

      const listRes = await listTool!.handler({});
      expect(listRes.count).toBe(1);

      const createRes = await createTool!.handler({
        name: 'phone',
        pubkey: 'phone-pubkey==',
        allowedips: '10.10.0.3/32',
        keepalive: 25,
        apply: true,
      });

      expect(createRes.success).toBe(true);
      expect(createRes.uuid).toBe('created-client-uuid');
    });

    it('deletes client peer by uuid', async () => {
      mockApi.mockPost('/api/wireguard/client/delClient/client-to-del', { result: 'deleted' });
      mockApi.mockPost('/api/wireguard/service/reconfigure', { status: 'ok' });

      const delTool = plugin.getTools().find(t => t.name === 'wireguard_delete_client');
      const res = await delTool!.handler({ uuid: 'client-to-del', apply: true });

      expect(res.success).toBe(true);
    });

    it('applies wireguard service changes', async () => {
      mockApi.mockPost('/api/wireguard/service/reconfigure', { status: 'ok' });

      const applyTool = plugin.getTools().find(t => t.name === 'wireguard_apply');
      const res = await applyTool!.handler({});

      expect(res.success).toBe(true);
      expect(res.status).toBe('ok');
    });
  });
});

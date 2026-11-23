import { describe, it, expect, beforeEach } from 'vitest';
import OpenVPNPlugin from '../../src/plugins/vpn/vpn-openvpn/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('VPN OpenVPN Plugin', () => {
  let plugin: OpenVPNPlugin;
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
        enableConnectionMonitoring: false,
      },
      getPlugin: () => undefined,
    };

    plugin = new OpenVPNPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Server & Client Inspection', () => {
    it('lists servers and gets server status', async () => {
      mockApi.mockGet('/api/openvpn/instances/searchServers', {
        rows: [
          { uuid: 'ovpn-srv-1', description: 'Remote Access Server', port: 1194 },
        ],
        rowCount: 1,
      });
      mockApi.mockGet('/api/openvpn/service/status', {
        status: 'running',
      });

      const listServers = plugin.getTools().find(t => t.name === 'openvpn_list_servers');
      const getStatus = plugin.getTools().find(t => t.name === 'openvpn_get_server_status');

      const serversRes = await listServers!.handler({});
      expect(serversRes.count).toBe(1);
      expect(serversRes.servers[0].uuid).toBe('ovpn-srv-1');

      const statusRes = await getStatus!.handler({ serverId: 'ovpn-srv-1' });
      expect(statusRes.running).toBe(true);
    });

    it('lists clients and kills client session', async () => {
      mockApi.mockGet('/api/openvpn/instances/searchClients', {
        rows: [
          { uuid: 'ovpn-client-cfg-1', description: 'Site-to-site client' },
        ],
        rowCount: 1,
      });
      mockApi.mockPost('/api/openvpn/service/killSession', { result: 'ok' });

      let disconnectedEvent: any = null;
      plugin.on('vpn.client.disconnected', (data) => {
        disconnectedEvent = data.data || data;
      });

      const listClients = plugin.getTools().find(t => t.name === 'openvpn_list_clients');
      const killSession = plugin.getTools().find(t => t.name === 'openvpn_kill_client_session');

      const clientsRes = await listClients!.handler({});
      expect(clientsRes.count).toBe(1);

      const killRes = await killSession!.handler({ sessionId: 'session-client-99' });
      expect(killRes.success).toBe(true);
      expect(disconnectedEvent).not.toBeNull();
      const sessionId = disconnectedEvent.sessionId ?? disconnectedEvent.data?.sessionId;
      expect(sessionId).toBe('session-client-99');
    });
  });

  describe('Session State Monitoring & Events', () => {
    it('emits vpn.client.connected on new session and vpn.client.disconnected when session ends', async () => {
      let connectedEvent: any = null;
      let disconnectedEvent: any = null;

      plugin.on('vpn.client.connected', (data) => {
        connectedEvent = data.data || data;
      });
      plugin.on('vpn.client.disconnected', (data) => {
        disconnectedEvent = data.data || data;
      });

      // Step 1: 1 active session appears
      mockApi.mockGet('/api/openvpn/service/searchSessions', {
        rows: [
          { id: 'sess-alice', common_name: 'alice', real_address: '203.0.113.5:54321' },
        ],
      });

      const poll1 = await plugin.pollSessions();
      expect(poll1.connected.length).toBe(1);
      expect(connectedEvent).not.toBeNull();
      const connId = connectedEvent.sessionId ?? connectedEvent.data?.sessionId;
      expect(connId).toBe('sess-alice');

      // Step 2: Session disconnects (empty list returned)
      mockApi.mockGet('/api/openvpn/service/searchSessions', {
        rows: [],
      });

      const poll2 = await plugin.pollSessions();
      expect(poll2.disconnected.length).toBe(1);
      expect(disconnectedEvent).not.toBeNull();
      const discId = disconnectedEvent.sessionId ?? disconnectedEvent.data?.sessionId;
      expect(discId).toBe('sess-alice');
    });
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import HAProxyPlugin from '../../src/plugins/services/services-haproxy/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Services HAProxy Plugin', () => {
  let plugin: HAProxyPlugin;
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

    plugin = new HAProxyPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Service Control & Status', () => {
    it('retrieves service status', async () => {
      mockApi.mockGet('/haproxy/service/status', {
        status: 'enabled',
        running: true,
        pid: 1234,
      });

      const controlTool = plugin.getTools().find((t) => t.name === 'haproxy_service_control');
      const res = await controlTool!.handler({ action: 'status' });

      expect(res.success).toBe(true);
      expect(res.status.running).toBe(true);
      expect(res.status.pid).toBe(1234);
    });

    it('controls service actions (start/stop/restart/reload/reconfigure)', async () => {
      mockApi.mockPost('/haproxy/service/restart', { result: 'ok' });
      mockApi.mockPost('/haproxy/service/reconfigure', { result: 'ok' });

      const controlTool = plugin.getTools().find((t) => t.name === 'haproxy_service_control');

      const restartRes = await controlTool!.handler({ action: 'restart' });
      expect(restartRes.success).toBe(true);
      expect(restartRes.action).toBe('restart');

      const reconfigRes = await controlTool!.handler({ action: 'reconfigure' });
      expect(reconfigRes.success).toBe(true);
      expect(reconfigRes.action).toBe('reconfigure');
    });
  });

  describe('Stats & Backend Health', () => {
    it('fetches live stats and backend health', async () => {
      mockApi.mockGet('/haproxy/stats/show', {
        stats: {
          frontends: {
            https_front: { status: 'OPEN', scur: 12, bin: 1024, bout: 2048 },
          },
          backends: {
            web_back: {
              status: 'UP',
              act: 2,
              scur: 8,
              servers: {
                server1: { status: 'UP', check_status: 'L7OK', weight: 1, chkpass: 100 },
                server2: { status: 'DOWN', check_status: 'L7TOUT', weight: 1, chkfail: 5 },
              },
            },
          },
        },
      });

      const statsTool = plugin.getTools().find((t) => t.name === 'haproxy_stats');
      const statsRes = await statsTool!.handler({});

      expect(statsRes.success).toBe(true);
      expect(statsRes.stats.frontends['https_front'].status).toBe('OPEN');
      expect(statsRes.stats.backends['web_back'].status).toBe('UP');

      const healthTool = plugin.getTools().find((t) => t.name === 'haproxy_backend_health');
      const healthRes = await healthTool!.handler({ backend_name: 'web_back' });

      expect(healthRes.success).toBe(true);
      expect(healthRes.backend).toBe('web_back');
      expect(healthRes.health['server1'].status).toBe('up');
      expect(healthRes.health['server2'].status).toBe('down');
    });
  });

  describe('Backend Pool Management', () => {
    it('lists backends', async () => {
      mockApi.mockGet('/haproxy/settings/searchBackends', {
        rows: [
          { uuid: 'be-1', name: 'app_backend', mode: 'http', algorithm: 'roundrobin', enabled: '1' },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'haproxy_backend_list');
      const res = await listTool!.handler({});

      expect(res.count).toBe(1);
      expect(res.backends[0].name).toBe('app_backend');
      expect(res.backends[0].mode).toBe('http');
    });

    it('creates backend with member servers and applies config', async () => {
      mockApi.mockPost('/haproxy/settings/addBackend', { uuid: 'created-be-uuid' });
      mockApi.mockPost('/haproxy/settings/addServer', { uuid: 'server-1-uuid' });
      let reconfigureCalled = false;
      mockApi.mockPost('/haproxy/service/reconfigure', () => {
        reconfigureCalled = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'haproxy_backend_create');
      const res = await createTool!.handler({
        name: 'api_pool',
        mode: 'http',
        balance: 'leastconn',
        servers: [
          { name: 'api-1', address: '192.168.1.101', port: 8080, checkEnabled: true, weight: 1 },
        ],
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('created-be-uuid');
      expect(res.servers).toContain('server-1-uuid');
      expect(reconfigureCalled).toBe(true);
    });

    it('deletes backend by UUID', async () => {
      mockApi.mockPost('/haproxy/settings/delBackend/del-be-uuid', { result: 'deleted' });
      mockApi.mockPost('/haproxy/service/reconfigure', { status: 'ok' });

      const deleteTool = plugin.getTools().find((t) => t.name === 'haproxy_backend_delete');
      const res = await deleteTool!.handler({ uuid: 'del-be-uuid', apply: true });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('del-be-uuid');
    });
  });

  describe('Frontend Listener & Rules Management', () => {
    it('lists frontends', async () => {
      mockApi.mockGet('/haproxy/settings/searchFrontends', {
        rows: [
          { uuid: 'fe-1', name: 'http_front', bind: '0.0.0.0:80', mode: 'http', enabled: '1' },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'haproxy_frontend_list');
      const res = await listTool!.handler({});

      expect(res.count).toBe(1);
      expect(res.frontends[0].name).toBe('http_front');
      expect(res.frontends[0].bind).toBe('0.0.0.0:80');
    });

    it('creates frontend listener with SSL certificate', async () => {
      mockApi.mockPost('/haproxy/settings/addFrontend', { uuid: 'created-fe-uuid' });
      mockApi.mockPost('/haproxy/service/reconfigure', { status: 'ok' });

      const createTool = plugin.getTools().find((t) => t.name === 'haproxy_frontend_create');
      const res = await createTool!.handler({
        name: 'https_front',
        bind: '0.0.0.0:443',
        mode: 'http',
        sslEnabled: true,
        certificate: 'cert-uuid-123',
        defaultBackend: 'be-uuid-456',
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('created-fe-uuid');
    });

    it('creates ACL condition on frontend', async () => {
      mockApi.mockPost('/haproxy/settings/addAcl', { uuid: 'created-acl-uuid' });
      mockApi.mockPost('/haproxy/service/reconfigure', { status: 'ok' });

      const createAclTool = plugin.getTools().find((t) => t.name === 'haproxy_acl_create');
      const res = await createAclTool!.handler({
        frontend: 'created-fe-uuid',
        name: 'is_api',
        expression: 'hdr_host',
        value: 'api.example.com',
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('created-acl-uuid');
    });

    it('creates action routing to backend based on ACL', async () => {
      mockApi.mockPost('/haproxy/settings/addAction', { uuid: 'created-action-uuid' });
      mockApi.mockPost('/haproxy/service/reconfigure', { status: 'ok' });

      const createActionTool = plugin.getTools().find((t) => t.name === 'haproxy_action_create');
      const res = await createActionTool!.handler({
        frontend: 'created-fe-uuid',
        type: 'use_backend',
        backend: 'api_backend_uuid',
        aclNames: ['is_api'],
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('created-action-uuid');
    });
  });

  describe('Certificate Management', () => {
    it('lists system certificates for HAProxy binding', async () => {
      mockApi.mockGet('/system/certificates/searchCertificate', {
        rows: [
          { uuid: 'cert-1', descr: 'wildcard.example.com', method: 'import', dn: { CN: '*.example.com' } },
        ],
      });

      const certListTool = plugin.getTools().find((t) => t.name === 'haproxy_certificate_list');
      const res = await certListTool!.handler({});

      expect(res.count).toBe(1);
      expect(res.certificates[0].name).toBe('wildcard.example.com');
      expect(res.certificates[0].cn).toBe('*.example.com');
    });

    it('creates a self-signed certificate', async () => {
      mockApi.mockPost('/system/certificates/addCertificate', { uuid: 'cert-self-uuid' });

      const certCreateTool = plugin.getTools().find((t) => t.name === 'haproxy_certificate_create');
      const res = await certCreateTool!.handler({
        name: 'self-signed-test',
        type: 'selfsigned',
        cn: 'internal.test.local',
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('cert-self-uuid');
    });
  });
});

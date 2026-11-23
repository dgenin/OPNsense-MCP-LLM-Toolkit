import { describe, it, expect, beforeEach } from 'vitest';
import CertificatePlugin from '../../src/plugins/security/security-cert/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Security Certificate Plugin', () => {
  let plugin: CertificatePlugin;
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
        enableExpiryMonitoring: false,
        expiryWarningDays: 30,
      },
      getPlugin: () => undefined,
    };

    plugin = new CertificatePlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Certificate CRUD', () => {
    it('lists certificates and gets certificate by uuid', async () => {
      mockApi.mockGet('/api/trust/cert/search', {
        rows: [
          { uuid: 'cert-1', descr: 'Web Certificate', valid_to: '2027-01-01' },
        ],
        rowCount: 1,
      });
      mockApi.mockGet('/api/trust/cert/get/cert-1', {
        cert: { uuid: 'cert-1', descr: 'Web Certificate', valid_to: '2027-01-01' },
      });

      const listTool = plugin.getTools().find(t => t.name === 'cert_list');
      const getTool = plugin.getTools().find(t => t.name === 'cert_get');

      const listRes = await listTool!.handler({});
      expect(listRes.count).toBe(1);
      expect(listRes.certificates[0].uuid).toBe('cert-1');

      const getRes = await getTool!.handler({ uuid: 'cert-1' });
      expect(getRes.uuid).toBe('cert-1');
      expect(getRes.descr).toBe('Web Certificate');
    });

    it('creates/imports a certificate', async () => {
      mockApi.mockPost('/api/trust/cert/import', {
        result: 'saved',
        uuid: 'imported-cert-uuid',
      });

      const createTool = plugin.getTools().find(t => t.name === 'cert_create');
      const res = await createTool!.handler({
        certificate: '-----BEGIN CERTIFICATE-----\nMIID...\n-----END CERTIFICATE-----',
        privateKey: '-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----',
        description: 'New SSL Cert',
      });

      expect(res.success).toBe(true);
      expect(res.uuid).toBe('imported-cert-uuid');
    });

    it('revokes/deletes a certificate by uuid', async () => {
      mockApi.mockPost('/api/trust/cert/del/cert-to-del', {
        result: 'deleted',
      });

      const revokeTool = plugin.getTools().find(t => t.name === 'cert_revoke');
      const res = await revokeTool!.handler({ uuid: 'cert-to-del' });

      expect(res.success).toBe(true);
    });
  });

  describe('ACME (Let\'s Encrypt) Integration', () => {
    it('lists ACME certificates, requests, and renews', async () => {
      mockApi.mockPost('/api/acmeclient/certificates/search', {
        rows: [
          { uuid: 'acme-1', name: 'app.example.com', statusCode: '200' },
        ],
      });
      mockApi.mockPost('/api/letsencrypt/acme/request', {
        result: 'ok',
      });
      mockApi.mockPost('/api/letsencrypt/acme/renew/acme-1', {
        result: 'ok',
      });

      const listAcme = plugin.getTools().find(t => t.name === 'acme_list_certificates');
      const issueAcme = plugin.getTools().find(t => t.name === 'acme_issue_certificate');
      const renewAcme = plugin.getTools().find(t => t.name === 'acme_renew_certificate');

      const listRes = await listAcme!.handler({});
      expect(listRes.count).toBe(1);
      expect(listRes.certificates[0].name).toBe('app.example.com');

      const issueRes = await issueAcme!.handler({
        domain: 'app.example.com',
        email: 'admin@example.com',
      });
      expect(issueRes.success).toBe(true);

      const renewRes = await renewAcme!.handler({ uuid: 'acme-1' });
      expect(renewRes.success).toBe(true);
    });
  });

  describe('Expiry Monitoring & Alerts (< 30 days)', () => {
    it('detects expiring certificates and emits security.cert.expiring', async () => {
      let emittedExpiring: any = null;
      plugin.on('security.cert.expiring', (data) => {
        emittedExpiring = data.data || data;
      });

      // Valid to in 10 days
      const soon = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
      mockApi.mockGet('/api/trust/cert/search', {
        rows: [
          { uuid: 'expiring-cert', descr: 'Expiring In 10 Days', valid_to: soon },
        ],
        rowCount: 1,
      });

      const checkTool = plugin.getTools().find(t => t.name === 'cert_check_expiring');
      const res = await checkTool!.handler({ warningDays: 30 });

      expect(res.expiringCount).toBe(1);
      expect(res.expiring[0].uuid).toBe('expiring-cert');
      expect(emittedExpiring).not.toBeNull();
      const uuid = emittedExpiring.uuid ?? emittedExpiring.data?.uuid;
      expect(uuid).toBe('expiring-cert');
    });
  });
});

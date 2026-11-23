import { describe, it, expect, beforeEach } from 'vitest';
import DnsPlugin, { parseDomain } from '../../src/plugins/services/services-dns/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Services DNS Plugin', () => {
  let plugin: DnsPlugin;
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

    plugin = new DnsPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Domain Tokenization (parseDomain)', () => {
    it('handles standard single-part TLD root domains', () => {
      const parsed = parseDomain('example.com');
      expect(parsed.host).toBe('@');
      expect(parsed.domain).toBe('example.com');
    });

    it('handles standard single-part TLD subdomains', () => {
      const parsed = parseDomain('ads.example.com');
      expect(parsed.host).toBe('ads');
      expect(parsed.domain).toBe('example.com');
    });

    it('handles nested subdomains', () => {
      const parsed = parseDomain('tracker.telemetry.example.org');
      expect(parsed.host).toBe('tracker.telemetry');
      expect(parsed.domain).toBe('example.org');
    });

    it('handles multi-part TLD root domains (.co.uk, .com.au)', () => {
      const parsedUk = parseDomain('company.co.uk');
      expect(parsedUk.host).toBe('@');
      expect(parsedUk.domain).toBe('company.co.uk');

      const parsedAu = parseDomain('business.com.au');
      expect(parsedAu.host).toBe('@');
      expect(parsedAu.domain).toBe('business.com.au');
    });

    it('handles multi-part TLD subdomains', () => {
      const parsedUk = parseDomain('ads.company.co.uk');
      expect(parsedUk.host).toBe('ads');
      expect(parsedUk.domain).toBe('company.co.uk');

      const parsedAu = parseDomain('tracking.portal.business.com.au');
      expect(parsedAu.host).toBe('tracking.portal');
      expect(parsedAu.domain).toBe('business.com.au');
    });

    it('throws error for invalid domain format', () => {
      expect(() => parseDomain('localhost')).toThrow('Invalid domain format');
    });
  });

  describe('Overrides Management & Targeted Reconfigure', () => {
    it('lists overrides aggregated from Unbound and Dnsmasq', async () => {
      mockApi.mockPost('/api/unbound/settings/searchHostOverride', {
        rows: [
          { uuid: 'u-1', host: 'nas', domain: 'lan', server: '192.168.1.10' },
        ],
      });
      mockApi.mockPost('/api/unbound/settings/searchDomainOverride', {
        rows: [
          { uuid: 'u-2', domain: 'corp.local', server: '10.0.0.1', port: '53' },
        ],
      });
      mockApi.mockPost('/api/dnsmasq/settings/searchHost', {
        rows: [
          { uuid: 'd-1', host: 'router', domain: 'lan', ip: '192.168.1.1' },
        ],
      });
      mockApi.mockPost('/api/dnsmasq/settings/searchDomain', {
        rows: [],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'dns_list_overrides');
      const res = await listTool!.handler({ type: 'all', engine: 'all' });

      expect(res.total).toBe(3);
      expect(res.hostOverrides.length).toBe(2);
      expect(res.domainOverrides.length).toBe(1);

      const unboundHost = res.hostOverrides.find((h: any) => h.engine === 'unbound');
      expect(unboundHost?.hostname).toBe('nas');

      const dnsmasqHost = res.hostOverrides.find((h: any) => h.engine === 'dnsmasq');
      expect(dnsmasqHost?.hostname).toBe('router');
    });

    it('creates host override and reconfigures ONLY target engine (Unbound)', async () => {
      let unboundReconfigured = false;
      let dnsmasqReconfigured = false;

      mockApi.mockPost('/api/unbound/settings/addHostOverride', { uuid: 'new-unbound-host' });
      mockApi.mockPost('/api/unbound/service/reconfigure', () => {
        unboundReconfigured = true;
        return { status: 'ok' };
      });
      mockApi.mockPost('/api/dnsmasq/service/reconfigure', () => {
        dnsmasqReconfigured = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'dns_create_override');
      const res = await createTool!.handler({
        type: 'host',
        engine: 'unbound',
        hostname: 'web',
        domain: 'home.arpa',
        ip: '192.168.1.55',
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.engine).toBe('unbound');
      expect(unboundReconfigured).toBe(true);
      expect(dnsmasqReconfigured).toBe(false);
    });

    it('creates host override and reconfigures ONLY target engine (Dnsmasq)', async () => {
      let unboundReconfigured = false;
      let dnsmasqReconfigured = false;

      mockApi.mockPost('/api/dnsmasq/settings/addHost', { uuid: 'new-dnsmasq-host' });
      mockApi.mockPost('/api/unbound/service/reconfigure', () => {
        unboundReconfigured = true;
        return { status: 'ok' };
      });
      mockApi.mockPost('/api/dnsmasq/service/reconfigure', () => {
        dnsmasqReconfigured = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'dns_create_override');
      const res = await createTool!.handler({
        type: 'host',
        engine: 'dnsmasq',
        hostname: 'dnsmasq-host',
        domain: 'lan',
        ip: '192.168.1.60',
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.engine).toBe('dnsmasq');
      expect(dnsmasqReconfigured).toBe(true);
      expect(unboundReconfigured).toBe(false);
    });

    it('supports deferred apply without reconfiguring engine', async () => {
      let reconfigureCalled = false;
      mockApi.mockPost('/api/unbound/settings/addDomainOverride', { uuid: 'deferred-domain' });
      mockApi.mockPost('/api/unbound/service/reconfigure', () => {
        reconfigureCalled = true;
        return { status: 'ok' };
      });

      const createTool = plugin.getTools().find((t) => t.name === 'dns_create_override');
      const res = await createTool!.handler({
        type: 'domain',
        engine: 'unbound',
        domain: 'internal.corp',
        ip: '10.10.10.1',
        apply: false,
      });

      expect(res.success).toBe(true);
      expect(res.applied).toBe(false);
      expect(reconfigureCalled).toBe(false);
    });

    it('deletes override and reconfigures target engine', async () => {
      let unboundReconfigured = false;
      mockApi.mockPost('/api/unbound/settings/delHostOverride/uuid-to-del', { result: 'deleted' });
      mockApi.mockPost('/api/unbound/service/reconfigure', () => {
        unboundReconfigured = true;
        return { status: 'ok' };
      });

      const delTool = plugin.getTools().find((t) => t.name === 'dns_delete_override');
      const res = await delTool!.handler({
        uuid: 'uuid-to-del',
        type: 'host',
        engine: 'unbound',
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(unboundReconfigured).toBe(true);
    });
  });

  describe('Blocklist & Batching Optimization (No N+1 Loop)', () => {
    it('lists blocklist entries pointing to 0.0.0.0 or 127.0.0.1', async () => {
      mockApi.mockPost('/api/unbound/settings/searchHostOverride', {
        rows: [
          { uuid: 'b-1', host: 'ads', domain: 'doubleclick.net', server: '0.0.0.0', enabled: '1' },
          { uuid: 'b-2', host: '@', domain: 'tracker.com', server: '127.0.0.1', enabled: '1' },
          { uuid: 'normal-1', host: 'wiki', domain: 'home.arpa', server: '192.168.1.100', enabled: '1' },
        ],
      });

      const listTool = plugin.getTools().find((t) => t.name === 'dns_list_blocklists');
      const res = await listTool!.handler({});

      expect(res.count).toBe(2);
      expect(res.blocklist[0].domain).toBe('ads.doubleclick.net');
      expect(res.blocklist[1].domain).toBe('tracker.com');
    });

    it('batches multiple domain block additions and executes exactly 1 reload', async () => {
      let addCallCount = 0;
      let reconfigureCallCount = 0;

      mockApi.mockPost('/api/unbound/settings/addHostOverride', () => {
        addCallCount++;
        return { uuid: `block-uuid-${addCallCount}` };
      });

      mockApi.mockPost('/api/unbound/service/reconfigure', () => {
        reconfigureCallCount++;
        return { status: 'ok' };
      });

      const blockTool = plugin.getTools().find((t) => t.name === 'dns_block_domains');
      const res = await blockTool!.handler({
        domains: ['ads.example.com', 'tracking.example.co.uk', 'telemetry.data.org'],
        description: 'Malware blocklist',
        apply: true,
      });

      expect(res.success).toBe(true);
      expect(res.blocked.length).toBe(3);
      expect(res.failed.length).toBe(0);
      expect(addCallCount).toBe(3);
      // Crucial test: Exactly ONE reconfigure call instead of 3
      expect(reconfigureCallCount).toBe(1);
    });
  });
});

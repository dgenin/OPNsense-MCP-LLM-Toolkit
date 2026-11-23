import { describe, it, expect, beforeEach } from 'vitest';
import IDSPlugin from '../../src/plugins/security/security-ids/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('Security IDS Plugin (Suricata)', () => {
  let plugin: IDSPlugin;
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
        enableAlertMonitoring: false,
      },
      getPlugin: () => undefined,
    };

    plugin = new IDSPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Service Control & Status', () => {
    it('retrieves IDS service status', async () => {
      mockApi.mockGet('/api/ids/service/status', {
        status: 'ok',
        running: 'true',
        enabled: 'true',
      });

      const tool = plugin.getTools().find(t => t.name === 'ids_get_status');
      const res = await tool!.handler({});

      expect(res.running).toBe(true);
      expect(res.enabled).toBe(true);
    });

    it('controls IDS service (start, stop, restart, updateRules)', async () => {
      mockApi.mockPost('/api/ids/service/start', { status: 'started' });
      mockApi.mockPost('/api/ids/service/stop', { status: 'stopped' });
      mockApi.mockPost('/api/ids/service/restart', { status: 'restarted' });
      mockApi.mockPost('/api/ids/service/updateRules', { status: 'updated' });

      const startTool = plugin.getTools().find(t => t.name === 'ids_start');
      const stopTool = plugin.getTools().find(t => t.name === 'ids_stop');
      const restartTool = plugin.getTools().find(t => t.name === 'ids_restart');
      const updateRulesTool = plugin.getTools().find(t => t.name === 'ids_update_rules');

      const startRes = await startTool!.handler({});
      expect(startRes.success).toBe(true);

      const stopRes = await stopTool!.handler({});
      expect(stopRes.success).toBe(true);

      const restartRes = await restartTool!.handler({});
      expect(restartRes.success).toBe(true);

      const updateRes = await updateRulesTool!.handler({});
      expect(updateRes.success).toBe(true);
    });
  });

  describe('Alerts & EventBus Emission', () => {
    it('fetches and filters alert logs', async () => {
      mockApi.mockGet('/api/ids/service/getAlertLogs', {
        rows: [
          {
            id: 'alert-1',
            timestamp: '2026-11-23T12:00:00Z',
            src_ip: '192.168.1.100',
            dest_ip: '10.0.0.1',
            alert: 'ET SCAN Potential SSH Scan',
            severity: 'high',
            category: 'Attempted Information Leak',
          },
          {
            id: 'alert-2',
            timestamp: '2026-11-23T12:01:00Z',
            src_ip: '192.168.1.101',
            dest_ip: '10.0.0.2',
            alert: 'GPL ICMP PING',
            severity: 'low',
            category: 'Misc activity',
          },
        ],
      });

      const listTool = plugin.getTools().find(t => t.name === 'ids_list_alerts');
      const allRes = await listTool!.handler({});
      expect(allRes.count).toBe(2);

      const filteredRes = await listTool!.handler({ severity: 'high' });
      expect(filteredRes.count).toBe(1);
      expect(filteredRes.alerts[0].id).toBe('alert-1');

      const getAlertTool = plugin.getTools().find(t => t.name === 'ids_get_alert');
      const singleAlert = await getAlertTool!.handler({ alertId: 'alert-1' });
      expect(singleAlert.id).toBe('alert-1');
      expect(singleAlert.src_ip).toBe('192.168.1.100');
    });

    it('polls alerts and emits security.ids.alert on eventBus', async () => {
      let emittedAlertEvent: any = null;
      plugin.on('security.ids.alert', (data) => {
        emittedAlertEvent = data.data || data;
      });

      mockApi.mockGet('/api/ids/service/getAlertLogs', {
        rows: [
          {
            id: 'alert-crit',
            timestamp: '2026-11-23T12:05:00Z',
            src_ip: '198.51.100.22',
            alert: 'ET EXPLOIT Apache Struts RCE',
            severity: 'critical',
          },
        ],
      });

      const polled = await plugin.pollAlertLogs();
      expect(polled.length).toBe(1);
      expect(emittedAlertEvent).not.toBeNull();
      const count = emittedAlertEvent.count ?? emittedAlertEvent.data?.count;
      expect(count).toBeGreaterThanOrEqual(1);
    });
  });
});

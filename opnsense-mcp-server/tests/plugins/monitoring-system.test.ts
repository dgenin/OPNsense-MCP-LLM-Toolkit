import { describe, it, expect, beforeEach } from 'vitest';
import SystemMonitoringPlugin from '../../src/plugins/monitoring/monitoring-system/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';

describe('System Monitoring Plugin', () => {
  let plugin: SystemMonitoringPlugin;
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
        enableAlerts: true,
        alertThresholds: {
          cpu: 85,
          memory: 90,
          disk: 85,
        },
      },
      getPlugin: () => undefined,
    };

    plugin = new SystemMonitoringPlugin();
    await plugin.initialize(context);
    await plugin.start();
  });

  describe('Resource Metrics & System Status', () => {
    it('retrieves CPU, memory, disk, and overall metrics', async () => {
      mockApi.mockGet('/api/diagnostics/system/systemResources', {
        cpu: { usage: 42, cores: 4, loadAverage: [0.5, 0.4, 0.3] },
        memory: { total: 16384, used: 8192, free: 8192, percentage: 50 },
      });
      mockApi.mockGet('/api/diagnostics/system/systemDisk', {
        disk: { total: 100000, used: 40000, free: 60000, percentage: 40 },
      });

      const metricsTool = plugin.getTools().find(t => t.name === 'monitoring_get_metrics');
      const cpuTool = plugin.getTools().find(t => t.name === 'monitoring_get_cpu_usage');
      const memTool = plugin.getTools().find(t => t.name === 'monitoring_get_memory_usage');
      const diskTool = plugin.getTools().find(t => t.name === 'monitoring_get_disk_usage');

      const cpuRes = await cpuTool!.handler({});
      expect(cpuRes.usage).toBe(42);
      expect(cpuRes.cores).toBe(4);

      const memRes = await memTool!.handler({});
      expect(memRes.percentage).toBe(50);

      const diskRes = await diskTool!.handler({});
      expect(diskRes.percentage).toBe(40);

      const metricsRes = await metricsTool!.handler({});
      expect(metricsRes.cpu.usage).toBe(42);
      expect(metricsRes.memory.percentage).toBe(50);
      expect(metricsRes.disk.percentage).toBe(40);
    });

    it('retrieves system status and gateway status', async () => {
      mockApi.mockGet('/api/core/system/status', {
        status: 'online',
        uptime: '10 days',
      });
      mockApi.mockGet('/api/routes/gateway/status', {
        items: [
          { name: 'WAN_GW', status: 'online', rtt: 12.5, loss: '0.0%' },
          { name: 'VPN_GW', status: 'online', rtt: 35.1, loss: '0.0%' },
        ],
      });

      const sysStatusTool = plugin.getTools().find(t => t.name === 'monitoring_get_system_status');
      const gwStatusTool = plugin.getTools().find(t => t.name === 'gateway_status');

      const sysRes = await sysStatusTool!.handler({});
      expect(sysRes.status.status).toBe('online');

      const gwRes = await gwStatusTool!.handler({});
      expect(gwRes.count).toBe(2);
      expect(gwRes.gateways[0].name).toBe('WAN_GW');
    });
  });

  describe('Threshold Alerts (CPU > 85%, Memory > 90%)', () => {
    it('emits monitor.cpu.high when CPU usage exceeds 85%', () => {
      let emittedCpuAlert: any = null;
      plugin.on('monitor.cpu.high', (data) => {
        emittedCpuAlert = data.data || data;
      });

      plugin.checkThresholds({
        cpu: { usage: 92 },
        memory: { percentage: 70 },
        disk: { percentage: 60 },
      });

      expect(emittedCpuAlert).not.toBeNull();
      const current = emittedCpuAlert.current ?? emittedCpuAlert.data?.current;
      expect(current).toBe(92);
    });

    it('emits monitor.memory.high when memory usage exceeds 90%', () => {
      let emittedMemAlert: any = null;
      plugin.on('monitor.memory.high', (data) => {
        emittedMemAlert = data.data || data;
      });

      plugin.checkThresholds({
        cpu: { usage: 60 },
        memory: { percentage: 95 },
        disk: { percentage: 60 },
      });

      expect(emittedMemAlert).not.toBeNull();
      const current = emittedMemAlert.current ?? emittedMemAlert.data?.current;
      expect(current).toBe(95);
    });
  });
});

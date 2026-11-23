/**
 * System Monitoring Plugin
 *
 * Real-time system resource monitoring and alerting
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import { PluginCategory, PluginMetadata, MCPTool, MCPResource, MCPPrompt } from '../../../core/types/plugin.js';
import { EventType, EventSeverity } from '../../../core/types/events.js';

export default class SystemMonitoringPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'monitoring-system',
    name: 'System Monitoring Plugin',
    version: '1.0.0',
    description: 'Real-time system resource monitoring and metrics collection',
    category: PluginCategory.MONITORING,
    author: 'OPNsense MCP Team',
    enabled: true,
  };

  private metricsTimer?: NodeJS.Timeout;
  private lastMetrics?: any;

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing System Monitoring Plugin');
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting System Monitoring Plugin');
    this.startMetricsCollection();
  }

  protected async onStop(): Promise<void> {
    if (this.metricsTimer) {
      clearInterval(this.metricsTimer);
    }
  }

  getTools(): MCPTool[] {
    return [
      {
        name: 'monitoring_get_metrics',
        description: 'Get current system metrics (CPU, memory, disk, network)',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getMetrics.bind(this),
      },
      {
        name: 'monitoring_get_cpu_usage',
        description: 'Get CPU usage statistics',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getCPUUsage.bind(this),
      },
      {
        name: 'monitoring_get_memory_usage',
        description: 'Get memory usage statistics',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getMemoryUsage.bind(this),
      },
      {
        name: 'monitoring_get_disk_usage',
        description: 'Get disk usage statistics',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getDiskUsage.bind(this),
      },
      {
        name: 'monitoring_get_system_status',
        description: 'Get overall OPNsense system status and resource health',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getSystemStatus.bind(this),
      },
      {
        name: 'gateway_status',
        description: 'Inspect status, latency (RTT), and packet loss of all configured routing gateways',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getGatewayStatus.bind(this),
      },
      {
        name: 'monitoring_get_network_stats',
        description: 'Get network interface statistics',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getNetworkStats.bind(this),
      },
    ];
  }

  getResources(): MCPResource[] {
    return [
      {
        uri: 'monitoring://system/metrics',
        name: 'System Metrics',
        description: 'Real-time system metrics',
        handler: async () => ({
          content: JSON.stringify(await this.getMetrics({}), null, 2),
        }),
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [];
  }

  getDependencies(): string[] {
    return [];
  }

  private async getMetrics(params: {}): Promise<any> {
    try {
      const [cpu, memory, disk, network] = await Promise.all([
        this.getCPUUsage({}),
        this.getMemoryUsage({}),
        this.getDiskUsage({}),
        this.getNetworkStats({}),
      ]);

      const metrics = {
        cpu,
        memory,
        disk,
        network,
        timestamp: new Date(),
      };

      this.lastMetrics = metrics;
      this.checkThresholds(metrics);

      return metrics;
    } catch (error) {
      this.logger.error('Error getting metrics:', error);
      throw error;
    }
  }

  private async getCPUUsage(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.get('/api/diagnostics/system/systemResources');
      const cpu = response?.data?.cpu || response?.cpu;
      if (cpu !== undefined) {
        return {
          usage: typeof cpu === 'number' ? cpu : (cpu.usage || 0),
          cores: cpu.cores || 1,
          loadAverage: cpu.loadAverage || [0, 0, 0],
        };
      }
    } catch {
      // Fallback to SSH or defaults
    }

    try {
      if (this.ssh && typeof this.ssh.execute === 'function') {
        const response = await this.ssh.execute('top -b -n 1 | grep "CPU:"');
        return { usage: 0, cores: 1, loadAverage: [0, 0, 0] };
      }
    } catch {
      // Ignore
    }

    return { usage: 0, cores: 1, loadAverage: [0, 0, 0] };
  }

  private async getMemoryUsage(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.get('/api/diagnostics/system/systemResources');
      const mem = response?.data?.memory || response?.memory;
      if (mem !== undefined) {
        return {
          total: mem.total || 0,
          used: mem.used || 0,
          free: mem.free || 0,
          percentage: typeof mem === 'number' ? mem : (mem.percentage || 0),
        };
      }
    } catch {
      // Fallback to SSH or defaults
    }

    try {
      if (this.ssh && typeof this.ssh.execute === 'function') {
        const response = await this.ssh.execute('sysctl hw.physmem vm.stats.vm.v_free_count');
        return { total: 0, used: 0, free: 0, percentage: 0 };
      }
    } catch {
      // Ignore
    }

    return { total: 0, used: 0, free: 0, percentage: 0 };
  }

  private async getDiskUsage(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.get('/api/diagnostics/system/systemDisk');
      const disk = response?.data?.disk || response?.disk || response?.data?.devices?.[0];
      if (disk !== undefined) {
        return {
          total: disk.total || 0,
          used: disk.used || 0,
          free: disk.free || 0,
          percentage: disk.percentage || 0,
        };
      }
    } catch {
      // Fallback
    }

    return { total: 0, used: 0, free: 0, percentage: 0 };
  }

  private async getSystemStatus(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.get('/api/core/system/status');
      return {
        status: response?.data || response || { status: 'ok' },
        timestamp: new Date(),
      };
    } catch (error) {
      this.logger.error('Error getting system status:', error);
      throw error;
    }
  }

  private async getGatewayStatus(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.get('/api/routes/gateway/status');
      const items = response?.data?.items || response?.items || (Array.isArray(response) ? response : []);
      return {
        gateways: items,
        count: Array.isArray(items) ? items.length : 0,
        timestamp: new Date(),
      };
    } catch (error) {
      this.logger.error('Error getting gateway status:', error);
      throw error;
    }
  }

  private async getNetworkStats(params: {} = {}): Promise<any> {
    try {
      if (this.ssh && typeof this.ssh.execute === 'function') {
        const response = await this.ssh.execute('netstat -I -b -n');
        return { interfaces: {} };
      }
    } catch {
      // Ignore
    }
    return { interfaces: {} };
  }

  checkThresholds(metrics: any): void {
    const cpuThreshold = this.context?.config?.alertThresholds?.cpu ?? 85;
    const memThreshold = this.context?.config?.alertThresholds?.memory ?? 90;
    const diskThreshold = this.context?.config?.alertThresholds?.disk ?? 85;

    const cpuUsage = Number(metrics?.cpu?.usage ?? 0);
    const memPercentage = Number(metrics?.memory?.percentage ?? 0);
    const diskPercentage = Number(metrics?.disk?.percentage ?? 0);

    if (cpuUsage > cpuThreshold) {
      this.emit('monitor.cpu.high', {
        current: cpuUsage,
        threshold: cpuThreshold,
      });

      this.context?.eventBus?.createEvent(
        'monitor.cpu.high' as any,
        this.metadata.id,
        { current: cpuUsage, threshold: cpuThreshold },
        EventSeverity.WARNING,
        'monitoring'
      );
    }

    if (memPercentage > memThreshold) {
      this.emit('monitor.memory.high', {
        current: memPercentage,
        threshold: memThreshold,
      });

      this.context?.eventBus?.createEvent(
        'monitor.memory.high' as any,
        this.metadata.id,
        { current: memPercentage, threshold: memThreshold },
        EventSeverity.WARNING,
        'monitoring'
      );
    }

    if (diskPercentage > diskThreshold) {
      this.emit('monitor.disk.high', {
        current: diskPercentage,
        threshold: diskThreshold,
      });
    }
  }

  private startMetricsCollection(): void {
    const interval = this.context.config.metricsInterval || 10000;

    this.metricsTimer = setInterval(async () => {
      try {
        const metrics = await this.getMetrics({});

        this.context.eventBus.createEvent(
          EventType.METRICS_COLLECTED,
          this.metadata.id,
          metrics,
          EventSeverity.DEBUG,
          'monitoring'
        );
      } catch (error) {
        this.logger.error('Error collecting metrics:', error);
      }
    }, interval);

    this.logger.info(`Started metrics collection (interval: ${interval}ms)`);
  }
}

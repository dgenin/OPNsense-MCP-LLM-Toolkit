/**
 * FRRouting (FRR) Dynamic Routing Plugin
 *
 * Provides BGP status/neighbor inspection, OSPF status/neighbor inspection,
 * and routing table diagnostics.
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
  HealthStatus,
} from '../../../core/types/plugin.js';

export default class FRRPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'routing-frr',
    name: 'FRRouting Plugin',
    version: '1.0.0',
    description: 'Dynamic routing with FRRouting (BGP, OSPF, RIP)',
    category: PluginCategory.ROUTING,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['routing', 'bgp', 'ospf', 'frr', 'dynamic'],
  };

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing FRRouting Plugin');
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting FRRouting Plugin');
    this.emit('routing.plugin.started', {});
  }

  protected async onStop(): Promise<void> {
    this.logger.info('Stopping FRRouting Plugin');
    this.emit('routing.plugin.stopped', {});
  }

  getDependencies(): string[] {
    return ['core-network'];
  }

  getTools(): MCPTool[] {
    return [
      {
        name: 'routing_get_bgp_status',
        description: 'Get BGP routing daemon status, router ID, and autonomous system (AS) information',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getBgpStatus.bind(this),
      },
      {
        name: 'routing_list_bgp_neighbors',
        description: 'List BGP neighbor sessions, states (Established, Active, Idle), and prefix counts',
        inputSchema: { type: 'object', properties: {} },
        handler: this.listBgpNeighbors.bind(this),
      },
      {
        name: 'routing_get_ospf_status',
        description: 'Get OSPF routing daemon status and area information',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getOspfStatus.bind(this),
      },
      {
        name: 'routing_list_ospf_neighbors',
        description: 'List OSPF neighbor adjacencies and states (Full, 2-Way, Init)',
        inputSchema: { type: 'object', properties: {} },
        handler: this.listOspfNeighbors.bind(this),
      },
      {
        name: 'routing_get_routing_table',
        description: 'Get active kernel routing table entries with destinations, gateways, and interfaces',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getRoutingTable.bind(this),
      },
    ];
  }

  getResources(): MCPResource[] {
    return [
      {
        uri: 'routing://bgp',
        name: 'BGP Routing',
        description: 'BGP daemon status and neighbor sessions',
        mimeType: 'application/json',
        handler: async () => {
          const [status, neighbors] = await Promise.all([
            this.getBgpStatus({}),
            this.listBgpNeighbors({}),
          ]);
          return { content: JSON.stringify({ status, neighbors }, null, 2) };
        },
      },
      {
        uri: 'routing://ospf',
        name: 'OSPF Routing',
        description: 'OSPF daemon status and neighbor adjacencies',
        mimeType: 'application/json',
        handler: async () => {
          const [status, neighbors] = await Promise.all([
            this.getOspfStatus({}),
            this.listOspfNeighbors({}),
          ]);
          return { content: JSON.stringify({ status, neighbors }, null, 2) };
        },
      },
      {
        uri: 'routing://table',
        name: 'Routing Table',
        description: 'Active system routing table entries',
        mimeType: 'application/json',
        handler: async () => {
          const table = await this.getRoutingTable({});
          return { content: JSON.stringify(table, null, 2) };
        },
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'routing_diagnostics',
        description: 'Diagnose dynamic routing protocols (BGP/OSPF) and routing table reachability',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Examine BGP and OSPF neighbor states and check for missing routes in the routing table.',
              },
            },
          ],
        }),
      },
    ];
  }

  // ==========================================
  // Tool Implementations
  // ==========================================

  private async getBgpStatus(params: {} = {}): Promise<any> {
    try {
      let response: any;
      try {
        response = await this.api.get('/api/quagga/bgp/status');
      } catch {
        response = await this.api.get('/api/frr/bgp/status');
      }

      return {
        status: response?.status || response?.data?.status || 'ok',
        data: response?.data || response,
      };
    } catch (error) {
      this.logger.error('Error getting BGP status:', error);
      throw error;
    }
  }

  private async listBgpNeighbors(params: {} = {}): Promise<any> {
    try {
      let response: any;
      try {
        response = await this.api.get('/api/quagga/bgp/neighbors');
      } catch {
        response = await this.api.get('/api/frr/bgp/neighbors');
      }

      const rows = response?.data?.rows || response?.rows || response?.data?.neighbors || response?.neighbors || (Array.isArray(response) ? response : []);
      const count = response?.data?.rowCount || response?.rowCount || rows.length;

      return {
        neighbors: rows,
        count,
      };
    } catch (error) {
      this.logger.error('Error listing BGP neighbors:', error);
      throw error;
    }
  }

  private async getOspfStatus(params: {} = {}): Promise<any> {
    try {
      let response: any;
      try {
        response = await this.api.get('/api/quagga/ospf/status');
      } catch {
        response = await this.api.get('/api/frr/ospf/status');
      }

      return {
        status: response?.status || response?.data?.status || 'ok',
        data: response?.data || response,
      };
    } catch (error) {
      this.logger.error('Error getting OSPF status:', error);
      throw error;
    }
  }

  private async listOspfNeighbors(params: {} = {}): Promise<any> {
    try {
      let response: any;
      try {
        response = await this.api.get('/api/quagga/ospf/neighbors');
      } catch {
        response = await this.api.get('/api/frr/ospf/neighbors');
      }

      const rows = response?.data?.rows || response?.rows || response?.data?.neighbors || response?.neighbors || (Array.isArray(response) ? response : []);
      const count = response?.data?.rowCount || response?.rowCount || rows.length;

      return {
        neighbors: rows,
        count,
      };
    } catch (error) {
      this.logger.error('Error listing OSPF neighbors:', error);
      throw error;
    }
  }

  protected async onHealthCheck(): Promise<HealthStatus> {
    try {
      await this.getRoutingTable({});
      return {
        healthy: true,
        status: 'healthy',
        timestamp: new Date(),
      };
    } catch (error) {
      return {
        healthy: false,
        status: 'degraded',
        message: error instanceof Error ? error.message : 'FRR/Routing table endpoint not available',
        timestamp: new Date(),
      };
    }
  }

  private async getRoutingTable(params: {} = {}): Promise<any> {
    try {
      let response: any;
      try {
        response = await this.api.get('/api/diagnostics/interface/getRoutes');
      } catch {
        try {
          response = await this.api.post('/api/routes/routes/searchroute', { current: 1, rowCount: -1 });
        } catch {
          response = await this.api.get('/api/routes/gateway/status');
        }
      }
      const rows = response?.data?.rows || response?.rows || (Array.isArray(response) ? response : []);
      const count = response?.data?.rowCount || response?.rowCount || rows.length;

      return {
        routes: rows,
        count,
      };
    } catch (error) {
      this.logger.debug('Error getting routing table:', error instanceof Error ? error.message : error);
      throw error;
    }
  }
}

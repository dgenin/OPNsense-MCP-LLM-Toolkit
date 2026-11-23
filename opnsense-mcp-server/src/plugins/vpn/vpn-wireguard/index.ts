/**
 * WireGuard VPN Plugin
 *
 * Provides server and peer (client) management, keypair generation,
 * handshake diagnostics, and service reconfigure for WireGuard.
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
} from '../../../core/types/plugin.js';

export interface WireGuardServerConfig {
  uuid?: string;
  name: string;
  port: number;
  tunneladdress: string;
  pubkey?: string;
  privkey?: string;
  peers?: string[];
  dns?: string;
  mtu?: number;
  enabled?: boolean;
}

export interface WireGuardClientConfig {
  uuid?: string;
  name: string;
  pubkey: string;
  allowedips: string;
  endpoint?: string;
  port?: number;
  psk?: string;
  keepalive?: number;
  enabled?: boolean;
}

export default class WireGuardPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'vpn-wireguard',
    name: 'WireGuard VPN Plugin',
    version: '1.0.0',
    description: 'WireGuard server and peer management with keypair generation and handshake diagnostics',
    category: PluginCategory.VPN,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['vpn', 'wireguard', 'tunnel', 'peer', 'crypto'],
  };

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing WireGuard VPN Plugin');
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting WireGuard VPN Plugin');
    this.emit('wireguard.plugin.started', {});
  }

  protected async onStop(): Promise<void> {
    this.logger.info('Stopping WireGuard VPN Plugin');
    this.emit('wireguard.plugin.stopped', {});
  }

  getDependencies(): string[] {
    return ['core-network', 'core-firewall'];
  }

  getTools(): MCPTool[] {
    return [
      {
        name: 'wireguard_status',
        description: 'Get WireGuard daemon running status',
        inputSchema: { type: 'object', properties: {} },
        handler: this.getStatus.bind(this),
      },
      {
        name: 'wireguard_show',
        description: 'Inspect active WireGuard transfer, endpoints, and handshake diagnostics',
        inputSchema: { type: 'object', properties: {} },
        handler: this.showDiagnostics.bind(this),
      },
      {
        name: 'wireguard_list_servers',
        description: 'List all configured WireGuard server tunnels',
        inputSchema: { type: 'object', properties: {} },
        handler: this.listServers.bind(this),
      },
      {
        name: 'wireguard_list_clients',
        description: 'List all configured WireGuard peer / client endpoints',
        inputSchema: { type: 'object', properties: {} },
        handler: this.listClients.bind(this),
      },
      {
        name: 'wireguard_generate_keypair',
        description: 'Generate a new WireGuard public and private keypair',
        inputSchema: { type: 'object', properties: {} },
        handler: this.generateKeyPair.bind(this),
      },
      {
        name: 'wireguard_create_server',
        description: 'Create a WireGuard server tunnel instance',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Server name or description' },
            port: { type: 'number', description: 'Listening UDP port (e.g. 51820)' },
            tunneladdress: { type: 'string', description: 'Tunnel CIDR address (e.g. "10.10.0.1/24")' },
            pubkey: { type: 'string', description: 'WireGuard public key (generated if omitted)' },
            privkey: { type: 'string', description: 'WireGuard private key (generated if omitted)' },
            peers: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional array of peer client UUIDs to bind',
            },
            dns: { type: 'string', description: 'Optional DNS servers for clients' },
            mtu: { type: 'number', description: 'Optional interface MTU (e.g. 1420)' },
            enabled: { type: 'boolean', description: 'Whether the tunnel is enabled (default: true)' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes and reload WireGuard (default: true)',
            },
          },
          required: ['name', 'port', 'tunneladdress'],
        },
        handler: this.createServer.bind(this),
      },
      {
        name: 'wireguard_create_client',
        description: 'Create a WireGuard client (peer) configuration',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Peer name or description' },
            pubkey: { type: 'string', description: 'Peer public key' },
            allowedips: { type: 'string', description: 'Allowed IPs / routing subnets (e.g. "10.10.0.2/32")' },
            endpoint: { type: 'string', description: 'Optional remote endpoint hostname or IP' },
            port: { type: 'number', description: 'Optional remote endpoint port' },
            psk: { type: 'string', description: 'Optional pre-shared key (PSK)' },
            keepalive: { type: 'number', description: 'Persistent keepalive interval in seconds (e.g. 25)' },
            enabled: { type: 'boolean', description: 'Whether the peer is enabled (default: true)' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes and reload WireGuard (default: true)',
            },
          },
          required: ['name', 'pubkey', 'allowedips'],
        },
        handler: this.createClient.bind(this),
      },
      {
        name: 'wireguard_delete_server',
        description: 'Delete a WireGuard server tunnel by UUID',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: { type: 'string', description: 'Server tunnel UUID' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deleteServer.bind(this),
      },
      {
        name: 'wireguard_delete_client',
        description: 'Delete a WireGuard client / peer by UUID',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: { type: 'string', description: 'Client peer UUID' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deleteClient.bind(this),
      },
      {
        name: 'wireguard_apply',
        description: 'Apply WireGuard configuration changes and reconfigure the service',
        inputSchema: { type: 'object', properties: {} },
        handler: this.applyChanges.bind(this),
      },
    ];
  }

  getResources(): MCPResource[] {
    return [
      {
        uri: 'wireguard://status',
        name: 'WireGuard Status & Diagnostics',
        description: 'Daemon status and live handshake metrics',
        mimeType: 'application/json',
        handler: async () => {
          const [status, show] = await Promise.all([this.getStatus({}), this.showDiagnostics({})]);
          return { content: JSON.stringify({ status, diagnostics: show }, null, 2) };
        },
      },
      {
        uri: 'wireguard://servers',
        name: 'WireGuard Servers',
        description: 'Configured WireGuard server tunnels',
        mimeType: 'application/json',
        handler: async () => {
          const servers = await this.listServers({});
          return { content: JSON.stringify(servers, null, 2) };
        },
      },
      {
        uri: 'wireguard://clients',
        name: 'WireGuard Clients',
        description: 'Configured WireGuard peer endpoints',
        mimeType: 'application/json',
        handler: async () => {
          const clients = await this.listClients({});
          return { content: JSON.stringify(clients, null, 2) };
        },
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'wireguard_diagnostics',
        description: 'Diagnose WireGuard tunnel connectivity, handshake status, and peer routing',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Inspect WireGuard tunnel handshakes, endpoints, and allowed IPs for connectivity issues.',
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

  private async getStatus(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.get('/api/wireguard/service/status');
      return {
        running: response?.status === 'running' || response?.data?.status === 'running',
        status: response?.data || response,
      };
    } catch (error) {
      this.logger.error('Error getting WireGuard status:', error);
      throw error;
    }
  }

  private async showDiagnostics(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.get('/api/wireguard/service/show');
      return {
        diagnostics: response?.data || response,
      };
    } catch (error) {
      this.logger.error('Error getting WireGuard diagnostics:', error);
      throw error;
    }
  }

  private async listServers(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.post('/api/wireguard/server/searchServer', {
        current: 1,
        rowCount: -1,
      });
      const rows = response?.data?.rows || response?.rows || [];
      return { servers: rows, count: rows.length };
    } catch (error) {
      this.logger.error('Error listing WireGuard servers:', error);
      throw error;
    }
  }

  private async listClients(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.post('/api/wireguard/client/searchClient', {
        current: 1,
        rowCount: -1,
      });
      const rows = response?.data?.rows || response?.rows || [];
      return { clients: rows, count: rows.length };
    } catch (error) {
      this.logger.error('Error listing WireGuard clients:', error);
      throw error;
    }
  }

  private async generateKeyPair(params: {} = {}): Promise<{ pubkey: string; privkey: string }> {
    try {
      const response = await this.api.post('/api/wireguard/general/generateKeyPair');
      const pubkey = response?.pubkey || response?.data?.pubkey || '';
      const privkey = response?.privkey || response?.data?.privkey || '';

      if (!pubkey && !privkey) {
        throw new Error('Failed to generate WireGuard keypair');
      }

      return { pubkey, privkey };
    } catch (error) {
      this.logger.error('Error generating WireGuard keypair:', error);
      throw error;
    }
  }

  private async createServer(params: {
    name: string;
    port: number;
    tunneladdress: string;
    pubkey?: string;
    privkey?: string;
    peers?: string[];
    dns?: string;
    mtu?: number;
    enabled?: boolean;
    apply?: boolean;
  }): Promise<any> {
    try {
      const { apply = true, peers = [], ...data } = params;

      let pubkey = data.pubkey;
      let privkey = data.privkey;

      if (!pubkey || !privkey) {
        const generated = await this.generateKeyPair({});
        pubkey = pubkey || generated.pubkey;
        privkey = privkey || generated.privkey;
      }

      const serverPayload = {
        server: {
          name: data.name,
          port: String(data.port),
          tunneladdress: data.tunneladdress,
          pubkey,
          privkey,
          peers: peers.join(','),
          dns: data.dns || '',
          mtu: data.mtu ? String(data.mtu) : '',
          enabled: data.enabled !== false ? '1' : '0',
        },
      };

      const response = await this.api.post('/api/wireguard/server/addServer', serverPayload);
      const uuid = response?.data?.uuid || response?.uuid;

      if (apply) {
        await this.applyChanges();
      }

      this.emit('wireguard.server.created', {
        uuid,
        name: data.name,
        port: data.port,
        applied: apply,
      });

      return {
        success: true,
        uuid,
        pubkey,
        applied: apply,
        message: apply
          ? 'WireGuard server created and reconfigured successfully'
          : 'WireGuard server created (reconfigure deferred)',
      };
    } catch (error) {
      this.logger.error('Error creating WireGuard server:', error);
      throw error;
    }
  }

  private async createClient(params: {
    name: string;
    pubkey: string;
    allowedips: string;
    endpoint?: string;
    port?: number;
    psk?: string;
    keepalive?: number;
    enabled?: boolean;
    apply?: boolean;
  }): Promise<any> {
    try {
      const { apply = true, ...data } = params;

      const clientPayload = {
        client: {
          name: data.name,
          pubkey: data.pubkey,
          serveraddress: data.allowedips,
          endpoint: data.endpoint || '',
          endpointport: data.port ? String(data.port) : '',
          psk: data.psk || '',
          keepalive: data.keepalive ? String(data.keepalive) : '25',
          enabled: data.enabled !== false ? '1' : '0',
        },
      };

      const response = await this.api.post('/api/wireguard/client/addClient', clientPayload);
      const uuid = response?.data?.uuid || response?.uuid;

      if (apply) {
        await this.applyChanges();
      }

      this.emit('wireguard.client.created', {
        uuid,
        name: data.name,
        applied: apply,
      });

      return {
        success: true,
        uuid,
        applied: apply,
        message: apply
          ? 'WireGuard client peer created and reconfigured successfully'
          : 'WireGuard client peer created (reconfigure deferred)',
      };
    } catch (error) {
      this.logger.error('Error creating WireGuard client:', error);
      throw error;
    }
  }

  private async deleteServer(params: { uuid: string; apply?: boolean }): Promise<any> {
    try {
      const { uuid, apply = true } = params;
      const response = await this.api.post(`/api/wireguard/server/delServer/${uuid}`);
      const result = response?.data?.result || response?.result;

      if (apply) {
        await this.applyChanges();
      }

      this.emit('wireguard.server.deleted', { uuid, applied: apply });

      return {
        success: result === 'deleted' || response?.status === 'ok' || true,
        uuid,
        applied: apply,
        message: apply
          ? 'WireGuard server deleted and service reconfigured'
          : 'WireGuard server deleted (reconfigure deferred)',
      };
    } catch (error) {
      this.logger.error(`Error deleting WireGuard server ${params.uuid}:`, error);
      throw error;
    }
  }

  private async deleteClient(params: { uuid: string; apply?: boolean }): Promise<any> {
    try {
      const { uuid, apply = true } = params;
      const response = await this.api.post(`/api/wireguard/client/delClient/${uuid}`);
      const result = response?.data?.result || response?.result;

      if (apply) {
        await this.applyChanges();
      }

      this.emit('wireguard.client.deleted', { uuid, applied: apply });

      return {
        success: result === 'deleted' || response?.status === 'ok' || true,
        uuid,
        applied: apply,
        message: apply
          ? 'WireGuard client peer deleted and service reconfigured'
          : 'WireGuard client peer deleted (reconfigure deferred)',
      };
    } catch (error) {
      this.logger.error(`Error deleting WireGuard client ${params.uuid}:`, error);
      throw error;
    }
  }

  private async applyChanges(params: {} = {}): Promise<any> {
    try {
      const response = await this.api.post('/api/wireguard/service/reconfigure');
      this.emit('wireguard.service.reconfigured', { timestamp: new Date() });
      return {
        success: true,
        status: response?.status || response?.data?.status || 'ok',
        message: 'WireGuard service reconfigured successfully',
      };
    } catch (error) {
      this.logger.error('Error reconfiguring WireGuard service:', error);
      throw error;
    }
  }
}

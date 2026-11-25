/**
 * Core Network Plugin
 *
 * Provides VLAN management, Interface querying, and ARP table management.
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
} from '../../../core/types/plugin.js';

export interface VlanConfig {
  uuid?: string;
  if: string;
  tag: string;
  descr?: string;
  pcp?: string;
  proto?: string;
  vlanif?: string;
}

export interface ArpEntry {
  ip: string;
  mac: string;
  interface: string;
  expires?: number;
  permanent?: boolean;
  hostname?: string;
  type?: string;
  state?: string;
}

export default class NetworkPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'core-network',
    name: 'Core Network Plugin',
    version: '1.0.0',
    description: 'Network interfaces, VLANs, and ARP table management',
    category: PluginCategory.CORE,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['network', 'interfaces', 'vlans', 'arp'],
  };

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing Network Plugin');
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting Network Plugin');
    this.emit('network.plugin.started', {});
  }

  protected async onStop(): Promise<void> {
    this.logger.info('Stopping Network Plugin');
    this.emit('network.plugin.stopped', {});
  }

  getDependencies(): string[] {
    return [];
  }

  getTools(): MCPTool[] {
    return [
      // VLAN Tools
      {
        name: 'network_list_vlans',
        description: 'List all configured VLANs',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listVlans.bind(this),
      },
      {
        name: 'network_get_vlan',
        description: 'Get details of a specific VLAN by UUID or VLAN tag',
        inputSchema: {
          type: 'object',
          properties: {
            identifier: {
              type: 'string',
              description: 'VLAN UUID or numeric VLAN tag',
            },
          },
          required: ['identifier'],
        },
        handler: this.getVlan.bind(this),
      },
      {
        name: 'network_create_vlan',
        description: 'Create a new VLAN interface',
        inputSchema: {
          type: 'object',
          properties: {
            if: { type: 'string', description: 'Parent physical interface (e.g. igc0, em0, vtnet0)' },
            tag: { type: 'string', description: 'VLAN tag ID (1-4094)' },
            descr: { type: 'string', description: 'Description' },
            pcp: { type: 'string', description: 'Priority Code Point (0-7, default 0)' },
            proto: { type: 'string', description: 'VLAN protocol (e.g. 802.1q)' },
            apply: { type: 'boolean', description: 'Whether to immediately apply changes (default: true)' },
          },
          required: ['if', 'tag'],
        },
        handler: this.createVlan.bind(this),
      },
      {
        name: 'network_delete_vlan',
        description: 'Delete a VLAN interface by UUID or VLAN tag',
        inputSchema: {
          type: 'object',
          properties: {
            identifier: {
              type: 'string',
              description: 'VLAN UUID or numeric VLAN tag to delete',
            },
            apply: { type: 'boolean', description: 'Whether to immediately apply changes (default: true)' },
          },
          required: ['identifier'],
        },
        handler: this.deleteVlan.bind(this),
      },
      {
        name: 'network_apply_vlans',
        description: 'Apply pending VLAN configuration changes',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.applyVlans.bind(this),
      },

      // Interface Tools
      {
        name: 'network_list_interfaces',
        description: 'List all network interfaces with live operational status and addressing',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listInterfaces.bind(this),
      },
      {
        name: 'network_get_interface_config',
        description: 'Get detailed configuration and status for a specific interface (resolves dynamically by name, device, or description)',
        inputSchema: {
          type: 'object',
          properties: {
            interface: {
              type: 'string',
              description: 'Interface identifier, name, or device (e.g. wan, lan, opt1, igc0)',
            },
          },
          required: ['interface'],
        },
        handler: this.getInterfaceConfig.bind(this),
      },

      // ARP Tools
      {
        name: 'network_list_arp',
        description: 'List ARP table entries with optional interface filtering',
        inputSchema: {
          type: 'object',
          properties: {
            interface: {
              type: 'string',
              description: 'Filter entries by interface (e.g. lan, wan)',
            },
          },
        },
        handler: this.listArp.bind(this),
      },
      {
        name: 'network_find_arp_by_ip',
        description: 'Find ARP entry matching a specific IP address',
        inputSchema: {
          type: 'object',
          properties: {
            ip: { type: 'string', description: 'IP address to look up' },
          },
          required: ['ip'],
        },
        handler: this.findArpByIp.bind(this),
      },
      {
        name: 'network_find_arp_by_mac',
        description: 'Find ARP entry matching a specific MAC address',
        inputSchema: {
          type: 'object',
          properties: {
            mac: { type: 'string', description: 'MAC address to look up (with or without colons)' },
          },
          required: ['mac'],
        },
        handler: this.findArpByMac.bind(this),
      },
      {
        name: 'network_flush_arp',
        description: 'Flush ARP table entry or all dynamic entries',
        inputSchema: {
          type: 'object',
          properties: {
            address: {
              type: 'string',
              description: 'Specific IP address to flush (omit or empty to flush table)',
            },
            interface: {
              type: 'string',
              description: 'Optional interface scope for flush',
            },
          },
        },
        handler: this.flushArp.bind(this),
      },
    ];
  }

  getResources(): MCPResource[] {
    return [
      {
        uri: 'network://vlans',
        name: 'VLAN Configuration',
        description: 'Configured VLAN interfaces',
        mimeType: 'application/json',
        handler: async () => {
          const vlans = await this.listVlans({});
          return { content: JSON.stringify(vlans, null, 2) };
        },
      },
      {
        uri: 'network://interfaces',
        name: 'Network Interfaces',
        description: 'Operational status of network interfaces',
        mimeType: 'application/json',
        handler: async () => {
          const interfaces = await this.listInterfaces({});
          return { content: JSON.stringify(interfaces, null, 2) };
        },
      },
      {
        uri: 'network://arp',
        name: 'ARP Table',
        description: 'Current ARP table entries',
        mimeType: 'application/json',
        handler: async () => {
          const arp = await this.listArp({});
          return { content: JSON.stringify(arp, null, 2) };
        },
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'network_diagnostics',
        description: 'Diagnose network interfaces and ARP entries',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Analyze network interfaces, VLAN configurations, and ARP table for connectivity or subnet issues.',
              },
            },
          ],
        }),
      },
    ];
  }

  // ==========================================
  // VLAN Operations
  // ==========================================

  private async listVlans(params: any = {}): Promise<{ vlans: VlanConfig[]; count: number }> {
    try {
      const response = await this.api.post('/api/interfaces/vlan_settings/searchItem', {
        current: 1,
        rowCount: -1,
      });

      const rows = response?.data?.rows || response?.rows || [];
      return { vlans: rows, count: rows.length };
    } catch (error) {
      this.logger.error('Error listing VLANs:', error);
      throw error;
    }
  }

  private async getVlan(params: { identifier: string }): Promise<VlanConfig | null> {
    try {
      const { vlans } = await this.listVlans({});
      const target = params.identifier.trim();

      const found = vlans.find(
        (v: any) => v.uuid === target || String(v.tag) === target || v.vlanif === target
      );
      return found || null;
    } catch (error) {
      this.logger.error(`Error getting VLAN ${params.identifier}:`, error);
      throw error;
    }
  }

  private async createVlan(params: {
    if: string;
    tag: string;
    descr?: string;
    pcp?: string;
    proto?: string;
    apply?: boolean;
  }): Promise<any> {
    try {
      const { apply = true, ...vlanData } = params;

      // Validate tag range strictly as integer
      const tagStr = String(vlanData.tag).trim();
      if (!/^\d+$/.test(tagStr)) {
        throw new Error(`Invalid VLAN tag: ${vlanData.tag}. Must be an integer between 1 and 4094.`);
      }
      const tagNum = parseInt(tagStr, 10);
      if (tagNum < 1 || tagNum > 4094) {
        throw new Error(`Invalid VLAN tag: ${vlanData.tag}. Must be between 1 and 4094.`);
      }

      // Check for existing VLAN with the same tag on the same parent interface
      const { vlans } = await this.listVlans({});
      const duplicate = vlans.find((v: any) => v.if === vlanData.if && String(v.tag) === String(vlanData.tag));
      if (duplicate) {
        throw new Error(`VLAN tag ${vlanData.tag} already exists on interface ${vlanData.if}`);
      }

      const response = await this.api.post('/api/interfaces/vlan_settings/addItem', {
        vlan: {
          if: vlanData.if,
          tag: String(vlanData.tag),
          descr: vlanData.descr || '',
          pcp: vlanData.pcp || '0',
          proto: vlanData.proto || '',
        },
      });

      const uuid = response?.data?.uuid || response?.uuid;
      if (uuid) {
        if (apply) {
          await this.applyVlans({});
        }

        this.emit('network.vlan.created', { uuid, vlan: vlanData, applied: apply });

        return {
          success: true,
          uuid,
          applied: apply,
          message: apply ? 'VLAN created and applied successfully' : 'VLAN created (changes deferred)',
        };
      }

      throw new Error('Failed to create VLAN');
    } catch (error) {
      this.logger.error('Error creating VLAN:', error);
      throw error;
    }
  }

  private async deleteVlan(params: { identifier: string; apply?: boolean }): Promise<any> {
    try {
      const { identifier, apply = true } = params;
      let targetUuid = identifier;

      // If identifier is not a UUID, resolve it
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUuid)) {
        const found = await this.getVlan({ identifier });
        if (!found || !found.uuid) {
          throw new Error(`VLAN "${identifier}" not found`);
        }
        targetUuid = found.uuid;
      }

      const response = await this.api.post(`/api/interfaces/vlan_settings/delItem/${targetUuid}`);
      const result = response?.data?.result || response?.result;

      if (result === 'deleted' || !response?.error) {
        if (apply) {
          await this.applyVlans({});
        }

        this.emit('network.vlan.deleted', { uuid: targetUuid, applied: apply });

        return {
          success: true,
          applied: apply,
          message: apply ? 'VLAN deleted and applied successfully' : 'VLAN deleted (changes deferred)',
        };
      }

      throw new Error('Failed to delete VLAN');
    } catch (error) {
      this.logger.error(`Error deleting VLAN ${params.identifier}:`, error);
      throw error;
    }
  }

  private async applyVlans(params: any = {}): Promise<any> {
    try {
      const response = await this.api.post('/api/interfaces/vlan_settings/reconfigure');
      return {
        success: true,
        status: response?.data?.status || response?.status || 'ok',
        message: 'VLAN changes applied successfully',
      };
    } catch (error) {
      this.logger.error('Error applying VLAN changes:', error);
      throw error;
    }
  }

  // ==========================================
  // Interface Operations
  // ==========================================

  private async listInterfaces(params: any = {}): Promise<{ interfaces: any[]; count: number }> {
    try {
      let response: any;
      try {
        response = await this.api.get('/api/interfaces/overview/list');
      } catch {
        try {
          response = await this.api.get('/api/interfaces/overview/export');
        } catch {
          response = await this.api.get('/api/interfaces/overview/interfacesInfo');
        }
      }
      let interfaces: any[] = [];

      if (Array.isArray(response)) {
        interfaces = response;
      } else if (response?.rows && Array.isArray(response.rows)) {
        interfaces = response.rows;
      } else if (response?.data && Array.isArray(response.data)) {
        interfaces = response.data;
      } else if (response && typeof response === 'object') {
        interfaces = Object.entries(response).map(([name, data]: [string, any]) => ({
          name,
          ...data,
        }));
      }

      return { interfaces, count: interfaces.length };
    } catch (error) {
      this.logger.error('Error listing interfaces:', error);
      throw error;
    }
  }

  private async getInterfaceConfig(params: { interface: string }): Promise<any> {
    try {
      const { interfaces } = await this.listInterfaces({});
      const query = params.interface.toLowerCase().trim();

      // Resolve strictly against live interface list by name, device, identifier, or description
      // STRICT ANTI-PATTERN COMPLIANCE: No synthetic personal fallbacks (e.g. dmz -> opt1)
      const found = interfaces.find((iface: any) => {
        const name = (iface.name || '').toLowerCase();
        const device = (iface.device || iface.if || '').toLowerCase();
        const descr = (iface.descr || iface.description || '').toLowerCase();
        const identifier = (iface.identifier || '').toLowerCase();

        return (
          name === query ||
          device === query ||
          identifier === query ||
          (descr && descr === query) ||
          (descr && descr.includes(query))
        );
      });

      if (!found) {
        throw new Error(
          `Interface "${params.interface}" not found in router interface list. Available interfaces: ${interfaces
            .map((i) => i.name || i.device)
            .join(', ')}`
        );
      }

      return found;
    } catch (error) {
      this.logger.error(`Error getting interface config for ${params.interface}:`, error);
      throw error;
    }
  }

  // ==========================================
  // ARP Operations
  // ==========================================

  private normalizeArpEntry(raw: any): ArpEntry {
    return {
      ip: raw.ip || raw.address || raw.ipaddr || '',
      mac: (raw.mac || raw.hwaddr || raw.ethernet || '').toLowerCase(),
      interface: raw.intf || raw.interface || raw.if || '',
      expires: raw.expires || raw.expire || raw.timeout,
      permanent: raw.permanent || raw.perm || raw.static || false,
      hostname: raw.hostname || raw.host || '',
      type: raw.type || (raw.permanent ? 'static' : 'dynamic'),
      state: raw.state || 'active',
    };
  }

  private async listArp(params: { interface?: string } = {}): Promise<{ entries: ArpEntry[]; count: number }> {
    try {
      let rawEntries: any[] = [];

      try {
        const response = await this.api.get('/api/diagnostics/interface/getArp');
        if (response && response.rows && Array.isArray(response.rows)) {
          rawEntries = response.rows;
        } else if (Array.isArray(response)) {
          rawEntries = response;
        } else if (response?.arp && Array.isArray(response.arp)) {
          rawEntries = response.arp;
        }
      } catch {
        // Fallback to searchArp
        const altResponse = await this.api.post('/api/diagnostics/interface/searchArp', {
          current: 1,
          rowCount: 10000,
          sort: {},
          searchPhrase: '',
        });
        if (altResponse?.rows && Array.isArray(altResponse.rows)) {
          rawEntries = altResponse.rows;
        }
      }

      let entries = rawEntries.map((e) => this.normalizeArpEntry(e));

      if (params.interface) {
        const ifQuery = params.interface.toLowerCase().trim();
        entries = entries.filter((e) => e.interface.toLowerCase() === ifQuery);
      }

      return { entries, count: entries.length };
    } catch (error) {
      this.logger.error('Error listing ARP table:', error);
      throw error;
    }
  }

  private async findArpByIp(params: { ip: string }): Promise<ArpEntry | null> {
    try {
      const { entries } = await this.listArp({});
      const targetIp = params.ip.trim();
      return entries.find((e) => e.ip === targetIp) || null;
    } catch (error) {
      this.logger.error(`Error finding ARP entry for IP ${params.ip}:`, error);
      throw error;
    }
  }

  private async findArpByMac(params: { mac: string }): Promise<ArpEntry | null> {
    try {
      const { entries } = await this.listArp({});
      const cleanTarget = params.mac.replace(/[:-]/g, '').toLowerCase().trim();

      return (
        entries.find((e) => {
          const cleanMac = e.mac.replace(/[:-]/g, '').toLowerCase();
          return cleanMac === cleanTarget;
        }) || null
      );
    } catch (error) {
      this.logger.error(`Error finding ARP entry for MAC ${params.mac}:`, error);
      throw error;
    }
  }

  private async flushArp(params: { address?: string; interface?: string }): Promise<any> {
    try {
      const data: any = {};
      if (params.address) {
        data.address = params.address;
      }
      if (params.interface) {
        data.interface = params.interface;
      }

      const response = await this.api.post('/api/diagnostics/interface/flushArp', data);
      return {
        success: true,
        message: params.address
          ? `Flushed ARP entry for ${params.address}`
          : 'Flushed ARP table entries',
        result: response?.result || response?.status || 'ok',
      };
    } catch (error) {
      this.logger.error('Error flushing ARP table:', error);
      throw error;
    }
  }
}

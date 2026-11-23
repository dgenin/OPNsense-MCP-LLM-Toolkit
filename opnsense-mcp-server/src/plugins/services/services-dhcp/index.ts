/**
 * DHCP Service Plugin
 *
 * Provides lease inspection, static reservations, and service reconfigure
 * across Dnsmasq, Kea, and ISC DHCP backends with active backend caching.
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
} from '../../../core/types/plugin.js';

export type DhcpBackend = 'dnsmasq' | 'kea' | 'isc';

export interface DhcpLease {
  address: string;
  mac: string;
  hostname?: string;
  description?: string;
  starts?: string;
  ends?: string;
  state?: string;
  interface?: string;
  backend?: DhcpBackend;
}

export interface DhcpStaticMapping {
  uuid?: string;
  mac: string;
  ipaddr: string;
  hostname?: string;
  description?: string;
  backend?: DhcpBackend;
}

export default class DhcpPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'services-dhcp',
    name: 'DHCP Service Plugin',
    version: '1.0.0',
    description: 'DHCPv4 and DHCPv6 server management',
    category: PluginCategory.SERVICES,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['dhcp', 'dhcpv6', 'ip', 'lease'],
  };

  private activeBackend: DhcpBackend | null = null;

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing DHCP Plugin');
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting DHCP Plugin');
    this.emit('dhcp.plugin.started', {});
  }

  protected async onStop(): Promise<void> {
    this.logger.info('Stopping DHCP Plugin');
    this.emit('dhcp.plugin.stopped', {});
  }

  getDependencies(): string[] {
    return ['core-network'];
  }

  getTools(): MCPTool[] {
    return [
      {
        name: 'dhcp_list_leases',
        description: 'List all active DHCP leases from the detected backend (Dnsmasq, Kea, or ISC)',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listLeases.bind(this),
      },
      {
        name: 'dhcp_list_static_mappings',
        description: 'List all static DHCP host reservations',
        inputSchema: {
          type: 'object',
          properties: {
            backend: {
              type: 'string',
              enum: ['dnsmasq', 'kea', 'isc'],
              description: 'Optional backend override',
            },
          },
        },
        handler: this.listStaticMappings.bind(this),
      },
      {
        name: 'dhcp_create_static_mapping',
        description: 'Create a static DHCP host reservation',
        inputSchema: {
          type: 'object',
          properties: {
            mac: { type: 'string', description: 'MAC address of host reservation' },
            ipaddr: { type: 'string', description: 'Static IP address to assign' },
            hostname: { type: 'string', description: 'Hostname for DNS resolution' },
            description: { type: 'string', description: 'Description' },
            backend: {
              type: 'string',
              enum: ['dnsmasq', 'kea', 'isc'],
              description: 'Optional backend override',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure DHCP service (default: true)',
            },
          },
          required: ['mac', 'ipaddr'],
        },
        handler: this.createStaticMapping.bind(this),
      },
      {
        name: 'dhcp_delete_static_mapping',
        description: 'Delete a static DHCP host reservation by UUID',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: { type: 'string', description: 'UUID of the reservation to delete' },
            backend: {
              type: 'string',
              enum: ['dnsmasq', 'kea', 'isc'],
              description: 'Optional backend override',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure DHCP service (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deleteStaticMapping.bind(this),
      },
      {
        name: 'dhcp_reconfigure',
        description: 'Trigger service reload/reconfigure on the active DHCP engine',
        inputSchema: {
          type: 'object',
          properties: {
            backend: {
              type: 'string',
              enum: ['dnsmasq', 'kea', 'isc'],
              description: 'Optional backend override',
            },
          },
        },
        handler: this.reconfigure.bind(this),
      },
    ];
  }

  getResources(): MCPResource[] {
    return [
      {
        uri: 'dhcp://leases',
        name: 'DHCP Leases',
        description: 'Current active DHCP leases',
        mimeType: 'application/json',
        handler: async () => {
          const leases = await this.listLeases({});
          return { content: JSON.stringify(leases, null, 2) };
        },
      },
      {
        uri: 'dhcp://static_mappings',
        name: 'DHCP Static Mappings',
        description: 'Configured static DHCP mappings',
        mimeType: 'application/json',
        handler: async () => {
          const mappings = await this.listStaticMappings({});
          return { content: JSON.stringify(mappings, null, 2) };
        },
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'dhcp_diagnostics',
        description: 'Diagnose DHCP leases and static reservations',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Inspect DHCP leases and reservations for IP conflicts or missing hostnames.',
              },
            },
          ],
        }),
      },
    ];
  }

  // ==========================================
  // DHCP Backend Resolution & Caching
  // ==========================================

  getActiveBackend(): DhcpBackend | null {
    return this.activeBackend;
  }

  setActiveBackend(backend: DhcpBackend | null): void {
    this.activeBackend = backend;
  }

  private normalizeLease(raw: any, backend: DhcpBackend): DhcpLease {
    return {
      address: raw.address || raw.ip || raw.ipaddr || '',
      mac: (raw.hwaddr || raw.mac || raw.macaddr || '').toLowerCase(),
      hostname: raw.hostname || raw.host || raw.name || '',
      description: raw.descr || raw.description || raw.man || '',
      starts: raw.starts || raw.start || '',
      ends: raw.ends || raw.end || '',
      state: raw.state || raw.status || 'active',
      interface: raw.if || raw.interface || raw.intf || '',
      backend,
    };
  }

  // ==========================================
  // Tool Handlers
  // ==========================================

  private async listLeases(params: any = {}): Promise<{ leases: DhcpLease[]; count: number; backend: string }> {
    try {
      const candidateBackends: DhcpBackend[] = this.activeBackend
        ? [this.activeBackend, ...(['dnsmasq', 'kea', 'isc'] as DhcpBackend[]).filter(b => b !== this.activeBackend)]
        : ['dnsmasq', 'kea', 'isc'];

      for (const backend of candidateBackends) {
        try {
          let rows: any[] = [];
          if (backend === 'dnsmasq') {
            const res = await this.api.post('/api/dnsmasq/leases/search', {
              current: 1,
              rowCount: -1,
            });
            rows = res?.data?.rows || res?.rows || [];
          } else if (backend === 'kea') {
            const res = await this.api.post('/api/kea/leases4/search', {
              current: 1,
              rowCount: -1,
            });
            rows = res?.data?.rows || res?.rows || [];
          } else if (backend === 'isc') {
            const res = await this.api.post('/api/dhcpv4/leases/searchLease', {
              current: 1,
              rowCount: -1,
            });
            rows = res?.data?.rows || res?.rows || [];
          }

          // Cache active backend on first successful detection
          this.activeBackend = backend;
          const normalized = rows.map((r: any) => this.normalizeLease(r, backend));
          return { leases: normalized, count: normalized.length, backend };
        } catch {
          // Continue to next candidate backend
        }
      }

      return { leases: [], count: 0, backend: 'none' };
    } catch (error) {
      this.logger.error('Error listing DHCP leases:', error);
      throw error;
    }
  }

  private async listStaticMappings(params: { backend?: DhcpBackend } = {}): Promise<{
    mappings: DhcpStaticMapping[];
    count: number;
    backend: string;
  }> {
    try {
      const backend = params.backend || this.activeBackend || 'dnsmasq';
      let rows: any[] = [];

      try {
        if (backend === 'dnsmasq') {
          const res = await this.api.post('/api/dnsmasq/settings/searchHost', { current: 1, rowCount: -1 });
          rows = (res?.data?.rows || res?.rows || []).map((r: any) => ({
            uuid: r.uuid,
            mac: (r.mac || '').toLowerCase(),
            ipaddr: r.ip || r.ipaddr || '',
            hostname: r.host || r.hostname || '',
            description: r.descr || r.description || '',
            backend: 'dnsmasq' as DhcpBackend,
          }));
        } else if (backend === 'kea') {
          const res = await this.api.post('/api/kea/dhcp4/searchReservation', { current: 1, rowCount: -1 });
          rows = (res?.data?.rows || res?.rows || []).map((r: any) => ({
            uuid: r.uuid,
            mac: (r.hw_address || r.mac || '').toLowerCase(),
            ipaddr: r.ip_address || r.ipaddr || '',
            hostname: r.hostname || '',
            description: r.description || '',
            backend: 'kea' as DhcpBackend,
          }));
        } else if (backend === 'isc') {
          const res = await this.api.post('/api/dhcpv4/settings/searchStaticMap', { current: 1, rowCount: -1 });
          rows = (res?.data?.rows || res?.rows || []).map((r: any) => ({
            uuid: r.uuid,
            mac: (r.mac || '').toLowerCase(),
            ipaddr: r.ipaddr || '',
            hostname: r.hostname || '',
            description: r.descr || r.description || '',
            backend: 'isc' as DhcpBackend,
          }));
        }
      } catch (err) {
        this.logger.warn(`Failed to list static mappings from ${backend}:`, err);
      }

      return { mappings: rows, count: rows.length, backend };
    } catch (error) {
      this.logger.error('Error listing static mappings:', error);
      throw error;
    }
  }

  private async createStaticMapping(params: {
    mac: string;
    ipaddr: string;
    hostname?: string;
    description?: string;
    backend?: DhcpBackend;
    apply?: boolean;
  }): Promise<any> {
    try {
      const { apply = true, backend = this.activeBackend || 'dnsmasq', ...data } = params;
      let response: any;

      if (backend === 'dnsmasq') {
        response = await this.api.post('/api/dnsmasq/settings/addHost', {
          host: {
            mac: data.mac,
            ip: data.ipaddr,
            host: data.hostname || '',
            descr: data.description || '',
          },
        });
      } else if (backend === 'kea') {
        response = await this.api.post('/api/kea/dhcp4/addReservation', {
          reservation: {
            hw_address: data.mac,
            ip_address: data.ipaddr,
            hostname: data.hostname || '',
            description: data.description || '',
          },
        });
      } else if (backend === 'isc') {
        response = await this.api.post('/api/dhcpv4/settings/addStaticMap', {
          staticmap: {
            mac: data.mac,
            ipaddr: data.ipaddr,
            hostname: data.hostname || '',
            descr: data.description || '',
          },
        });
      }

      const uuid = response?.data?.uuid || response?.uuid;

      if (apply) {
        await this.reconfigure({ backend });
      }

      this.emit('dhcp.static_mapping.created', {
        uuid,
        mapping: data,
        backend,
        applied: apply,
      });

      return {
        success: true,
        uuid,
        backend,
        applied: apply,
        message: apply
          ? `Static mapping created and ${backend} reconfigured`
          : `Static mapping created (reconfigure deferred)`,
      };
    } catch (error) {
      this.logger.error('Error creating static mapping:', error);
      throw error;
    }
  }

  private async deleteStaticMapping(params: {
    uuid: string;
    backend?: DhcpBackend;
    apply?: boolean;
  }): Promise<any> {
    try {
      const { uuid, apply = true, backend = this.activeBackend || 'dnsmasq' } = params;

      if (backend === 'dnsmasq') {
        await this.api.post(`/api/dnsmasq/settings/delHost/${uuid}`);
      } else if (backend === 'kea') {
        await this.api.post(`/api/kea/dhcp4/delReservation/${uuid}`);
      } else if (backend === 'isc') {
        await this.api.post(`/api/dhcpv4/settings/delStaticMap/${uuid}`);
      }

      if (apply) {
        await this.reconfigure({ backend });
      }

      this.emit('dhcp.static_mapping.deleted', { uuid, backend, applied: apply });

      return {
        success: true,
        uuid,
        backend,
        applied: apply,
        message: apply
          ? `Static mapping deleted and ${backend} reconfigured`
          : `Static mapping deleted (reconfigure deferred)`,
      };
    } catch (error) {
      this.logger.error(`Error deleting static mapping ${params.uuid}:`, error);
      throw error;
    }
  }

  private async reconfigure(params: { backend?: DhcpBackend } = {}): Promise<any> {
    try {
      const backend = params.backend || this.activeBackend || 'dnsmasq';
      let endpoint = '/api/dnsmasq/service/reconfigure';

      if (backend === 'kea') {
        endpoint = '/api/kea/service/reconfigure';
      } else if (backend === 'isc') {
        endpoint = '/api/dhcpv4/service/reconfigure';
      }

      const response = await this.api.post(endpoint);
      return {
        success: true,
        backend,
        status: response?.status || response?.data?.status || 'ok',
        message: `${backend} service reconfigured successfully`,
      };
    } catch (error) {
      this.logger.error('Error reconfiguring DHCP service:', error);
      throw error;
    }
  }
}

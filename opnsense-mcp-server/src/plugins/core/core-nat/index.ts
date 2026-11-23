/**
 * Core NAT Plugin
 *
 * Provides safe NAT and port forwarding management via REST API endpoints.
 * Strictly adheres to security standards:
 * - NEVER rewrites /conf/config.xml directly over SSH.
 * - No destructive xml2js deserialization (ignoreAttrs: true).
 * - No personal hardcoded subnets or interfaces.
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
} from '../../../core/types/plugin.js';

export interface PortForwardRule {
  uuid?: string;
  enabled?: string;
  interface: string;
  protocol: string;
  destination_port: string;
  target: string;
  local_port: string;
  description?: string;
}

export type OutboundNATMode = 'automatic' | 'hybrid' | 'manual' | 'disabled';

export default class NatPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'core-nat',
    name: 'Core NAT Plugin',
    version: '1.0.0',
    description: 'Safe NAT rule and port forwarding management',
    category: PluginCategory.CORE,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['nat', 'port-forward', 'outbound', 'firewall'],
  };

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing NAT Plugin');
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting NAT Plugin');
    this.emit('nat.plugin.started', {});
  }

  protected async onStop(): Promise<void> {
    this.logger.info('Stopping NAT Plugin');
    this.emit('nat.plugin.stopped', {});
  }

  getDependencies(): string[] {
    return ['core-network', 'core-firewall'];
  }

  getTools(): MCPTool[] {
    return [
      {
        name: 'nat_list_outbound',
        description: 'List all outbound NAT rules and current operating mode',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listOutbound.bind(this),
      },
      {
        name: 'nat_list_port_forwards',
        description: 'List all destination NAT / port forwarding rules',
        inputSchema: {
          type: 'object',
          properties: {
            interface: {
              type: 'string',
              description: 'Optional filter by interface (e.g. wan)',
            },
          },
        },
        handler: this.listPortForwards.bind(this),
      },
      {
        name: 'nat_create_port_forward',
        description: 'Create a new port forward (DNAT) rule without destructive SSH rewrites',
        inputSchema: {
          type: 'object',
          properties: {
            interface: {
              type: 'string',
              description: 'Inbound interface (e.g. wan)',
            },
            protocol: {
              type: 'string',
              description: 'Protocol (tcp, udp, or tcp/udp)',
            },
            destination_port: {
              type: 'string',
              description: 'External destination port or range (e.g. 8080 or 8000-8080)',
            },
            target_ip: {
              type: 'string',
              description: 'Internal target host IP address',
            },
            local_port: {
              type: 'string',
              description: 'Internal target port or range (e.g. 80 or 8000-8080)',
            },
            description: {
              type: 'string',
              description: 'Description of the port forwarding rule',
            },
            enabled: {
              type: 'boolean',
              description: 'Whether rule is enabled (default: true)',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['interface', 'protocol', 'destination_port', 'target_ip', 'local_port'],
        },
        handler: this.createPortForward.bind(this),
      },
      {
        name: 'nat_delete_port_forward',
        description: 'Delete a port forward rule by UUID',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'UUID of the port forward rule to delete',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deletePortForward.bind(this),
      },
      {
        name: 'nat_get_mode',
        description: 'Get current Outbound NAT mode (automatic, hybrid, manual, disabled)',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.getMode.bind(this),
      },
      {
        name: 'nat_set_mode',
        description: 'Set Outbound NAT mode (automatic, hybrid, manual, disabled)',
        inputSchema: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: ['automatic', 'hybrid', 'manual', 'disabled'],
              description: 'Desired Outbound NAT mode',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['mode'],
        },
        handler: this.setMode.bind(this),
      },
    ];
  }

  getResources(): MCPResource[] {
    return [
      {
        uri: 'nat://port_forwards',
        name: 'Port Forwarding Rules',
        description: 'Destination NAT port forward rules',
        mimeType: 'application/json',
        handler: async () => {
          const rules = await this.listPortForwards({});
          return { content: JSON.stringify(rules, null, 2) };
        },
      },
      {
        uri: 'nat://outbound',
        name: 'Outbound NAT Rules',
        description: 'Outbound source NAT rules and mode',
        mimeType: 'application/json',
        handler: async () => {
          const rules = await this.listOutbound({});
          return { content: JSON.stringify(rules, null, 2) };
        },
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'nat_diagnostics',
        description: 'Diagnose NAT rules and port forwarding configuration',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Analyze port forwarding rules and outbound NAT settings for reachability or routing conflicts.',
              },
            },
          ],
        }),
      },
    ];
  }

  // ==========================================
  // Outbound NAT Operations
  // ==========================================

  private async listOutbound(params: any = {}): Promise<any> {
    try {
      let rules: any[] = [];
      let mode: string = 'automatic';

      try {
        const response = await this.api.post('/api/firewall/source_nat/searchRule', {
          current: 1,
          rowCount: -1,
        });
        rules = response?.data?.rows || response?.rows || [];
      } catch {
        // Fallback to nat_outbound
        try {
          const altResponse = await this.api.get('/api/firewall/nat_outbound/searchRule');
          rules = altResponse?.data?.rows || altResponse?.rows || [];
        } catch {
          // If neither exists, rules remain empty array
        }
      }

      try {
        const modeRes = await this.getMode({});
        mode = modeRes.mode;
      } catch {
        // Ignore mode fetch error
      }

      return { rules, count: rules.length, mode };
    } catch (error) {
      this.logger.error('Error listing outbound NAT rules:', error);
      throw error;
    }
  }

  private async getMode(params: any = {}): Promise<{ mode: OutboundNATMode }> {
    try {
      try {
        const response = await this.api.get('/api/firewall/source_nat/getMode');
        const mode = response?.mode || response?.data?.mode || 'automatic';
        return { mode: mode as OutboundNATMode };
      } catch {
        const altResponse = await this.api.get('/api/firewall/nat_outbound/getMode');
        const mode = altResponse?.mode || altResponse?.data?.mode || 'automatic';
        return { mode: mode as OutboundNATMode };
      }
    } catch (error) {
      this.logger.error('Error getting NAT mode:', error);
      // Safe fallback
      return { mode: 'automatic' };
    }
  }

  private async setMode(params: { mode: OutboundNATMode; apply?: boolean }): Promise<any> {
    try {
      const { mode, apply = true } = params;

      try {
        await this.api.post('/api/firewall/source_nat/setMode', { mode });
      } catch {
        await this.api.post('/api/firewall/nat_outbound/setMode', { mode });
      }

      if (apply) {
        await this.applyChanges();
      }

      this.emit('nat.mode.updated', { mode, applied: apply });

      return {
        success: true,
        mode,
        applied: apply,
        message: apply ? `NAT mode set to ${mode} and applied` : `NAT mode set to ${mode} (deferred)`,
      };
    } catch (error) {
      this.logger.error('Error setting NAT mode:', error);
      throw error;
    }
  }

  // ==========================================
  // Port Forwarding Operations
  // ==========================================

  private async listPortForwards(params: { interface?: string } = {}): Promise<any> {
    try {
      let rules: any[] = [];

      try {
        const response = await this.api.post('/api/firewall/dnat/searchRule', {
          current: 1,
          rowCount: -1,
        });
        rules = response?.data?.rows || response?.rows || [];
      } catch {
        try {
          const altResponse = await this.api.get('/api/firewall/nat/searchRule');
          rules = altResponse?.data?.rows || altResponse?.rows || [];
        } catch {
          // Empty if not supported
        }
      }

      if (params.interface) {
        const ifQuery = params.interface.toLowerCase().trim();
        rules = rules.filter((r: any) => (r.interface || '').toLowerCase() === ifQuery);
      }

      return { rules, count: rules.length };
    } catch (error) {
      this.logger.error('Error listing port forwards:', error);
      throw error;
    }
  }

  private async createPortForward(params: {
    interface: string;
    protocol: string;
    destination_port: string;
    target_ip: string;
    local_port: string;
    description?: string;
    enabled?: boolean;
    apply?: boolean;
  }): Promise<any> {
    try {
      const { apply = true, enabled = true, ...data } = params;

      // Validate IP without hardcoding personal subnets
      if (!data.target_ip || data.target_ip.trim() === '') {
        throw new Error('Target IP address is required');
      }

      const rulePayload = {
        enabled: enabled ? '1' : '0',
        interface: data.interface,
        protocol: data.protocol.toLowerCase(),
        destination_port: data.destination_port,
        target: data.target_ip,
        local_port: data.local_port,
        description: data.description || `Port forward ${data.destination_port} -> ${data.target_ip}:${data.local_port}`,
      };

      let response: any;
      try {
        response = await this.api.post('/api/firewall/dnat/addRule', { rule: rulePayload });
      } catch {
        response = await this.api.post('/api/firewall/nat/addRule', { rule: rulePayload });
      }

      const uuid = response?.data?.uuid || response?.uuid;

      if (apply) {
        await this.applyChanges();
      }

      this.emit('nat.port_forward.created', {
        uuid,
        rule: rulePayload,
        applied: apply,
      });

      return {
        success: true,
        uuid,
        applied: apply,
        message: apply
          ? 'Port forward rule created and applied successfully'
          : 'Port forward rule created (changes deferred)',
      };
    } catch (error) {
      this.logger.error('Error creating port forward rule:', error);
      throw error;
    }
  }

  private async deletePortForward(params: { uuid: string; apply?: boolean }): Promise<any> {
    try {
      const { uuid, apply = true } = params;

      try {
        await this.api.post(`/api/firewall/dnat/delRule/${uuid}`);
      } catch {
        await this.api.post(`/api/firewall/nat/delRule/${uuid}`);
      }

      if (apply) {
        await this.applyChanges();
      }

      this.emit('nat.port_forward.deleted', { uuid, applied: apply });

      return {
        success: true,
        uuid,
        applied: apply,
        message: apply
          ? 'Port forward rule deleted and applied successfully'
          : 'Port forward rule deleted (changes deferred)',
      };
    } catch (error) {
      this.logger.error(`Error deleting port forward rule ${params.uuid}:`, error);
      throw error;
    }
  }

  private async applyChanges(): Promise<any> {
    try {
      try {
        return await this.api.post('/api/firewall/dnat/apply');
      } catch {
        return await this.api.post('/api/firewall/filter/apply');
      }
    } catch (error) {
      this.logger.error('Error applying NAT changes:', error);
      throw error;
    }
  }
}

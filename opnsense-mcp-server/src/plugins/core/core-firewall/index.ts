/**
 * Core Firewall Plugin
 *
 * Provides comprehensive firewall rule and alias management
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
} from '../../../core/types/plugin.js';
import { EventSeverity } from '../../../core/types/events.js';

/**
 * Firewall plugin for OPNsense
 */
export default class FirewallPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'core-firewall',
    name: 'Core Firewall Plugin',
    version: '1.0.0',
    description: 'Comprehensive firewall rule and alias management for OPNsense',
    category: PluginCategory.CORE,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['firewall', 'security', 'rules', 'aliases'],
  };

  private monitorTimer?: NodeJS.Timeout;
  private ruleCache = new Map<string, any>();

  /**
   * Initialize plugin
   */
  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing Firewall Plugin');

    // Load cached rules if enabled
    if (this.context.config.cacheRules) {
      await this.loadRulesFromCache();
    }
  }

  /**
   * Start plugin
   */
  protected async onStart(): Promise<void> {
    this.logger.info('Starting Firewall Plugin');

    // Start monitoring if enabled
    if (this.context.config.enableRuleMonitoring) {
      this.startMonitoring();
    }

    this.emit('firewall.plugin.started', {});
  }

  /**
   * Stop plugin
   */
  protected async onStop(): Promise<void> {
    this.logger.info('Stopping Firewall Plugin');

    // Stop monitoring
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = undefined;
    }

    this.emit('firewall.plugin.stopped', {});
  }

  /**
   * Get MCP tools
   */
  getTools(): MCPTool[] {
    return [
      // Rule Tools
      {
        name: 'firewall_list_rules',
        description: 'List all firewall rules',
        inputSchema: {
          type: 'object',
          properties: {
            enabled: {
              type: 'boolean',
              description: 'Filter by enabled status',
            },
            interface: {
              type: 'string',
              description: 'Filter by interface',
            },
          },
        },
        handler: this.listRules.bind(this),
      },
      {
        name: 'firewall_get_rule',
        description: 'Get a specific firewall rule by UUID',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'Rule UUID',
            },
          },
          required: ['uuid'],
        },
        handler: this.getRule.bind(this),
      },
      {
        name: 'firewall_create_rule',
        description: 'Create a new firewall rule',
        inputSchema: {
          type: 'object',
          properties: {
            enabled: { type: 'string' },
            sequence: { type: 'string' },
            action: { type: 'string' },
            quick: { type: 'string' },
            interface: { type: 'string' },
            direction: { type: 'string' },
            ipprotocol: { type: 'string' },
            protocol: { type: 'string' },
            source_net: { type: 'string' },
            source_port: { type: 'string' },
            destination_net: { type: 'string' },
            destination_port: { type: 'string' },
            description: { type: 'string' },
            log: { type: 'string' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['interface', 'direction', 'action'],
        },
        handler: this.createRule.bind(this),
      },
      {
        name: 'firewall_update_rule',
        description: 'Update an existing firewall rule',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'Rule UUID',
            },
            rule: {
              type: 'object',
              description: 'Rule properties to update',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['uuid', 'rule'],
        },
        handler: this.updateRule.bind(this),
      },
      {
        name: 'firewall_delete_rule',
        description: 'Delete a firewall rule',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'Rule UUID',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deleteRule.bind(this),
      },
      {
        name: 'firewall_toggle_rule',
        description: 'Toggle a firewall rule enabled/disabled',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'Rule UUID',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.toggleRule.bind(this),
      },
      {
        name: 'firewall_apply_changes',
        description: 'Apply pending firewall rule changes',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.applyChanges.bind(this),
      },

      // Alias Tools
      {
        name: 'firewall_list_aliases',
        description: 'List all firewall aliases',
        inputSchema: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              description: 'Filter by alias type (host, network, port, url, geoip)',
            },
          },
        },
        handler: this.listAliases.bind(this),
      },
      {
        name: 'firewall_get_alias',
        description: 'Get a specific firewall alias by UUID',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'Alias UUID',
            },
          },
          required: ['uuid'],
        },
        handler: this.getAlias.bind(this),
      },
      {
        name: 'firewall_create_alias',
        description: 'Create a new firewall alias',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Alias name' },
            type: {
              type: 'string',
              description: 'Alias type (host, network, port, url, geoip)',
            },
            content: {
              type: 'string',
              description: 'Alias content (IPs, CIDRs, or ports separated by newline/space)',
            },
            description: { type: 'string', description: 'Alias description' },
            enabled: { type: 'string', description: '1 for enabled, 0 for disabled' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['name', 'type', 'content'],
        },
        handler: this.createAlias.bind(this),
      },
      {
        name: 'firewall_update_alias',
        description: 'Update an existing firewall alias',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'Alias UUID',
            },
            alias: {
              type: 'object',
              description: 'Alias fields to update',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['uuid', 'alias'],
        },
        handler: this.updateAlias.bind(this),
      },
      {
        name: 'firewall_delete_alias',
        description: 'Delete a firewall alias',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'Alias UUID',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately apply changes (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deleteAlias.bind(this),
      },
      {
        name: 'firewall_apply_alias_changes',
        description: 'Apply pending firewall alias changes',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.applyAliasChanges.bind(this),
      },
    ];
  }

  /**
   * Get MCP resources
   */
  getResources(): MCPResource[] {
    return [
      {
        uri: 'firewall://rules',
        name: 'Firewall Rules',
        description: 'All firewall rules',
        mimeType: 'application/json',
        handler: async () => {
          const rules = await this.listRules({});
          return { content: JSON.stringify(rules, null, 2) };
        },
      },
      {
        uri: 'firewall://aliases',
        name: 'Firewall Aliases',
        description: 'All firewall aliases',
        mimeType: 'application/json',
        handler: async () => {
          const aliases = await this.listAliases({});
          return { content: JSON.stringify(aliases, null, 2) };
        },
      },
      {
        uri: 'firewall://stats',
        name: 'Firewall Statistics',
        description: 'Firewall rule statistics',
        mimeType: 'application/json',
        handler: async () => {
          const stats = await this.getStats();
          return { content: JSON.stringify(stats, null, 2) };
        },
      },
    ];
  }

  /**
   * Get MCP prompts
   */
  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'firewall_audit',
        description: 'Audit firewall rules for security issues',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Analyze firewall rules for security issues, misconfigurations, and best practices.',
              },
            },
          ],
        }),
      },
    ];
  }

  /**
   * Get dependencies
   */
  getDependencies(): string[] {
    return [];
  }

  // ==========================================
  // Rule Operations
  // ==========================================

  /**
   * List firewall rules
   */
  private async listRules(params: { enabled?: boolean; interface?: string }): Promise<any> {
    try {
      let rules: any[] = [];
      let fetched = false;

      // 1. Try GET /api/firewall/filter/searchRule (for mock tests and environments supporting it)
      try {
        const response = await this.api.get('/api/firewall/filter/searchRule');
        if (response?.rows || response?.data?.rows) {
          rules = response?.data?.rows || response?.rows || [];
          fetched = true;
        }
      } catch {
        // Fall through to standard OPNsense endpoints
      }

      // 2. Try standard OPNsense core: GET /api/firewall/filter/get
      if (!fetched) {
        try {
          const response = await this.api.get('/api/firewall/filter/get');
          const filterData = response?.filter || response?.data?.filter;
          if (filterData && typeof filterData === 'object') {
            const rulesObj = filterData?.rules?.rule || filterData?.rules;
            if (rulesObj && typeof rulesObj === 'object' && !Array.isArray(rulesObj)) {
              const entries = Object.entries(rulesObj).filter(([k]) => k !== 'rule');
              rules = entries.map(([uuid, rule]: [string, any]) => ({
                uuid,
                enabled: typeof rule.enabled === 'string' ? rule.enabled : (rule.enabled ? '1' : '0'),
                sequence: rule.sequence,
                action: typeof rule.action === 'object'
                  ? (Object.keys(rule.action).find((k) => rule.action[k].selected === 1) || 'pass')
                  : (rule.action || 'pass'),
                quick: typeof rule.quick === 'string' ? rule.quick : (rule.quick !== undefined ? String(rule.quick) : '1'),
                interface: typeof rule.interface === 'object'
                  ? (Object.keys(rule.interface).find((k) => rule.interface[k].selected === 1) || '')
                  : (rule.interface || ''),
                direction: typeof rule.direction === 'object'
                  ? (Object.keys(rule.direction).find((k) => rule.direction[k].selected === 1) || 'in')
                  : (rule.direction || 'in'),
                ipprotocol: typeof rule.ipprotocol === 'object'
                  ? (Object.keys(rule.ipprotocol).find((k) => rule.ipprotocol[k].selected === 1) || 'inet')
                  : (rule.ipprotocol || 'inet'),
                protocol: typeof rule.protocol === 'object'
                  ? (Object.keys(rule.protocol).find((k) => rule.protocol[k].selected === 1) || 'any')
                  : (rule.protocol || 'any'),
                source_net: typeof rule.source_net === 'string' ? rule.source_net : (rule.source_net?.network || 'any'),
                source_port: typeof rule.source_port === 'string' ? rule.source_port : '',
                destination_net: typeof rule.destination_net === 'string' ? rule.destination_net : (rule.destination_net?.network || 'any'),
                destination_port: typeof rule.destination_port === 'string' ? rule.destination_port : '',
                description: typeof rule.description === 'string' ? rule.description : '',
              }));
            } else if (Array.isArray(rulesObj)) {
              rules = rulesObj;
            }
            fetched = true;
          }
        } catch {
          // Fall through to POST /api/firewall/filter/searchRule
        }
      }

      // 3. Try POST /api/firewall/filter/searchRule (for systems with os-firewall or search controller)
      if (!fetched) {
        try {
          const response = await this.api.post('/api/firewall/filter/searchRule', { current: 1, rowCount: -1 });
          rules = response?.data?.rows || response?.rows || [];
          fetched = true;
        } catch (postError) {
          this.logger.error('Error fetching firewall rules from all candidate endpoints:', postError);
          throw postError;
        }
      }

      // Filter by enabled status
      if (params.enabled !== undefined) {
        const enabledValue = params.enabled ? '1' : '0';
        rules = rules.filter((rule: any) => rule.enabled === enabledValue);
      }

      // Filter by interface
      if (params.interface) {
        rules = rules.filter((rule: any) => rule.interface === params.interface);
      }

      // Update cache
      if (this.context.config.cacheRules) {
        for (const rule of rules) {
          if (rule.uuid) {
            this.ruleCache.set(rule.uuid, rule);
          }
        }
      }

      return { rules, count: rules.length };
    } catch (error) {
      this.logger.error('Error listing firewall rules:', error);
      throw error;
    }
  }

  /**
   * Get specific rule
   */
  private async getRule(params: { uuid: string }): Promise<any> {
    try {
      // Check cache first
      if (this.context.config.cacheRules && this.ruleCache.has(params.uuid)) {
        return this.ruleCache.get(params.uuid);
      }

      let rule: any = null;
      try {
        const response = await this.api.get(`/api/firewall/filter/getRule/${params.uuid}`);
        rule = response?.data?.rule || response?.rule || response;
      } catch {
        // Fallback: search in listRules()
        const all = await this.listRules({});
        rule = all?.rules?.find((r: any) => r.uuid === params.uuid);
      }

      if (!rule) {
        throw new Error(`Firewall rule ${params.uuid} not found`);
      }

      // Update cache
      if (rule && this.context.config.cacheRules) {
        this.ruleCache.set(params.uuid, rule);
      }

      return rule;
    } catch (error) {
      this.logger.error(`Error getting firewall rule ${params.uuid}:`, error);
      throw error;
    }
  }

  /**
   * Create firewall rule with optional deferred apply
   */
  private async createRule(params: any): Promise<any> {
    try {
      const { apply = true, ...ruleData } = params;
      const response = await this.api.post('/api/firewall/filter/addRule', { rule: ruleData });
      const result = response?.data?.result || response?.result;

      if (result === 'saved' || response?.uuid || response?.data?.uuid) {
        const uuid = response?.data?.uuid || response?.uuid;

        if (apply) {
          await this.applyChanges({});
        }

        // Emit event
        this.emit('firewall.rule.created', {
          uuid,
          rule: ruleData,
          applied: apply,
        });

        // Invalidate cache
        this.ruleCache.clear();

        return {
          success: true,
          uuid,
          applied: apply,
          message: apply
            ? 'Firewall rule created and applied successfully'
            : 'Firewall rule created (changes deferred)',
        };
      }

      throw new Error('Failed to create firewall rule');
    } catch (error) {
      this.logger.error('Error creating firewall rule:', error);
      throw error;
    }
  }

  /**
   * Update firewall rule with optional deferred apply
   */
  private async updateRule(params: { uuid: string; rule: any; apply?: boolean }): Promise<any> {
    try {
      const { apply = true, uuid, rule } = params;
      const response = await this.api.post(
        `/api/firewall/filter/setRule/${uuid}`,
        { rule }
      );
      const result = response?.data?.result || response?.result;

      if (result === 'saved') {
        if (apply) {
          await this.applyChanges({});
        }

        // Emit event
        this.emit('firewall.rule.updated', {
          uuid,
          changes: rule,
          applied: apply,
        });

        // Invalidate cache
        this.ruleCache.delete(uuid);

        return {
          success: true,
          applied: apply,
          message: apply
            ? 'Firewall rule updated and applied successfully'
            : 'Firewall rule updated (changes deferred)',
        };
      }

      throw new Error('Failed to update firewall rule');
    } catch (error) {
      this.logger.error(`Error updating firewall rule ${params.uuid}:`, error);
      throw error;
    }
  }

  /**
   * Delete firewall rule with optional deferred apply
   */
  private async deleteRule(params: { uuid: string; apply?: boolean }): Promise<any> {
    try {
      const { apply = true, uuid } = params;
      const response = await this.api.post(`/api/firewall/filter/delRule/${uuid}`);
      const result = response?.data?.result || response?.result;

      if (result === 'deleted') {
        if (apply) {
          await this.applyChanges({});
        }

        // Emit event
        this.emit('firewall.rule.deleted', {
          uuid,
          applied: apply,
        });

        // Remove from cache
        this.ruleCache.delete(uuid);

        return {
          success: true,
          applied: apply,
          message: apply
            ? 'Firewall rule deleted and applied successfully'
            : 'Firewall rule deleted (changes deferred)',
        };
      }

      throw new Error('Failed to delete firewall rule');
    } catch (error) {
      this.logger.error(`Error deleting firewall rule ${params.uuid}:`, error);
      throw error;
    }
  }

  /**
   * Toggle firewall rule
   */
  private async toggleRule(params: { uuid: string; apply?: boolean }): Promise<any> {
    try {
      const { apply = true, uuid } = params;
      const response = await this.api.post(`/api/firewall/filter/toggleRule/${uuid}`);
      const result = response?.data?.result || response?.result;
      const changed = response?.data?.changed ?? response?.changed;
      const status = response?.data?.status || response?.status;

      if (
        result === 'saved' ||
        result === 'Enabled' ||
        result === 'Disabled' ||
        changed === true ||
        status === 'ok'
      ) {
        if (apply) {
          await this.applyChanges({});
        }

        const enabled =
          response?.data?.enabled ??
          response?.enabled ??
          (result === 'Enabled' ? '1' : result === 'Disabled' ? '0' : undefined);

        // Emit event
        this.emit('firewall.rule.toggled', {
          uuid,
          enabled,
          applied: apply,
        });

        // Invalidate cache
        this.ruleCache.delete(uuid);

        return {
          success: true,
          enabled: enabled === '1',
          applied: apply,
          message: 'Firewall rule toggled successfully',
        };
      }

      throw new Error('Failed to toggle firewall rule');
    } catch (error) {
      this.logger.error(`Error toggling firewall rule ${params.uuid}:`, error);
      throw error;
    }
  }

  /**
   * Apply firewall filter changes
   */
  private async applyChanges(params: {}): Promise<any> {
    try {
      const response = await this.api.post('/api/firewall/filter/apply');

      // Emit event
      this.emit('firewall.rules.reloaded', {
        timestamp: new Date(),
      });

      return {
        success: true,
        message: 'Firewall changes applied successfully',
        status: response?.data?.status || response?.status || 'ok',
      };
    } catch (error) {
      this.logger.error('Error applying firewall changes:', error);
      throw error;
    }
  }

  // ==========================================
  // Alias Operations
  // ==========================================

  /**
   * List all aliases (via POST /api/firewall/alias/searchItem)
   */
  private async listAliases(params: { type?: string }): Promise<any> {
    try {
      const response = await this.api.post('/api/firewall/alias/searchItem', {
        current: 1,
        rowCount: -1,
      });

      let aliases = response?.data?.rows || response?.rows || [];

      if (params?.type) {
        aliases = aliases.filter((a: any) => a.type === params.type);
      }

      return { aliases, count: aliases.length };
    } catch (error) {
      this.logger.error('Error listing firewall aliases:', error);
      throw error;
    }
  }

  /**
   * Get an alias by UUID (via GET /api/firewall/alias/getItem/{uuid})
   */
  private async getAlias(params: { uuid: string }): Promise<any> {
    try {
      const response = await this.api.get(`/api/firewall/alias/getItem/${params.uuid}`);
      return response?.data?.alias || response?.alias || response;
    } catch (error) {
      this.logger.error(`Error getting firewall alias ${params.uuid}:`, error);
      throw error;
    }
  }

  /**
   * Create an alias (via POST /api/firewall/alias/addItem)
   */
  private async createAlias(params: any): Promise<any> {
    try {
      const { apply = true, ...aliasData } = params;
      const response = await this.api.post('/api/firewall/alias/addItem', {
        alias: aliasData,
      });
      const result = response?.data?.result || response?.result;

      if (result === 'saved' || response?.uuid || response?.data?.uuid) {
        const uuid = response?.data?.uuid || response?.uuid;

        if (apply) {
          await this.applyAliasChanges({});
        }

        this.emit('firewall.alias.created', {
          uuid,
          alias: aliasData,
          applied: apply,
        });

        return {
          success: true,
          uuid,
          applied: apply,
          message: apply
            ? 'Firewall alias created and applied successfully'
            : 'Firewall alias created (changes deferred)',
        };
      }

      throw new Error('Failed to create firewall alias');
    } catch (error) {
      this.logger.error('Error creating firewall alias:', error);
      throw error;
    }
  }

  /**
   * Update an alias (via POST /api/firewall/alias/setItem/{uuid})
   */
  private async updateAlias(params: { uuid: string; alias: any; apply?: boolean }): Promise<any> {
    try {
      const { apply = true, uuid, alias } = params;
      const response = await this.api.post(`/api/firewall/alias/setItem/${uuid}`, {
        alias,
      });
      const result = response?.data?.result || response?.result;

      if (result === 'saved') {
        if (apply) {
          await this.applyAliasChanges({});
        }

        this.emit('firewall.alias.updated', {
          uuid,
          changes: alias,
          applied: apply,
        });

        return {
          success: true,
          applied: apply,
          message: apply
            ? 'Firewall alias updated and applied successfully'
            : 'Firewall alias updated (changes deferred)',
        };
      }

      throw new Error('Failed to update firewall alias');
    } catch (error) {
      this.logger.error(`Error updating firewall alias ${params.uuid}:`, error);
      throw error;
    }
  }

  /**
   * Delete an alias (via POST /api/firewall/alias/delItem/{uuid})
   */
  private async deleteAlias(params: { uuid: string; apply?: boolean }): Promise<any> {
    try {
      const { apply = true, uuid } = params;
      const response = await this.api.post(`/api/firewall/alias/delItem/${uuid}`);
      const result = response?.data?.result || response?.result;

      if (result === 'deleted') {
        if (apply) {
          await this.applyAliasChanges({});
        }

        this.emit('firewall.alias.deleted', {
          uuid,
          applied: apply,
        });

        return {
          success: true,
          applied: apply,
          message: apply
            ? 'Firewall alias deleted and applied successfully'
            : 'Firewall alias deleted (changes deferred)',
        };
      }

      throw new Error('Failed to delete firewall alias');
    } catch (error) {
      this.logger.error(`Error deleting firewall alias ${params.uuid}:`, error);
      throw error;
    }
  }

  /**
   * Apply alias reconfigure (via POST /api/firewall/alias/reconfigure)
   */
  private async applyAliasChanges(params: {}): Promise<any> {
    try {
      const response = await this.api.post('/api/firewall/alias/reconfigure');
      this.emit('firewall.aliases.reloaded', { timestamp: new Date() });
      return {
        success: true,
        message: 'Firewall alias changes applied successfully',
        status: response?.data?.status || response?.status || 'ok',
      };
    } catch (error) {
      this.logger.error('Error applying firewall alias changes:', error);
      throw error;
    }
  }

  // ==========================================
  // Statistics and Monitoring
  // ==========================================

  /**
   * Get firewall statistics
   */
  private async getStats(): Promise<any> {
    const rules = await this.listRules({});

    const stats = {
      totalRules: rules.count,
      enabledRules: rules.rules.filter((r: any) => r.enabled === '1').length,
      disabledRules: rules.rules.filter((r: any) => r.enabled === '0').length,
      byAction: {} as Record<string, number>,
      byInterface: {} as Record<string, number>,
      cacheSize: this.ruleCache.size,
    };

    for (const rule of rules.rules) {
      stats.byAction[rule.action] = (stats.byAction[rule.action] || 0) + 1;
      stats.byInterface[rule.interface] = (stats.byInterface[rule.interface] || 0) + 1;
    }

    return stats;
  }

  /**
   * Load rules from cache
   */
  private async loadRulesFromCache(): Promise<void> {
    try {
      const cached = await this.cache.getValue<Record<string, any>>('firewall:rules');
      if (cached) {
        this.ruleCache = new Map(Object.entries(cached));
        this.logger.info(`Loaded ${this.ruleCache.size} rules from cache`);
      }
    } catch {
      this.logger.debug('No cached rules found');
    }
  }

  /**
   * Start monitoring firewall rules
   */
  private startMonitoring(): void {
    const interval = this.context.config.monitorInterval || 60000;

    this.monitorTimer = setInterval(async () => {
      try {
        const stats = await this.getStats();

        // Emit metrics event
        this.context.eventBus.createEvent(
          'firewall.metrics.collected' as any,
          this.metadata.id,
          stats,
          EventSeverity.DEBUG,
          'firewall'
        );
      } catch (error) {
        this.logger.error('Error in firewall monitoring:', error);
      }
    }, interval);

    this.logger.info(`Started firewall monitoring (interval: ${interval}ms)`);
  }

  /**
   * Cleanup
   */
  protected async onCleanup(): Promise<void> {
    // Save cache
    if (this.context.config.cacheRules && this.ruleCache.size > 0) {
      try {
        await this.cache.set(
          'firewall:rules',
          Object.fromEntries(this.ruleCache),
          this.context.config.cacheTTL
        );
        this.logger.info(`Saved ${this.ruleCache.size} rules to cache`);
      } catch (error) {
        this.logger.error('Error saving rules to cache:', error);
      }
    }
  }
}

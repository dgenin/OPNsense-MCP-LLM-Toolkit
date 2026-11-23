/**
 * DNS Services Plugin
 *
 * Provides Host & Domain overrides, blocklist management, and engine-targeted
 * reconfigure for Unbound DNS and Dnsmasq.
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
} from '../../../core/types/plugin.js';

export type DnsEngine = 'unbound' | 'dnsmasq';

export interface DnsHostOverrideRecord {
  uuid?: string;
  hostname: string;
  domain: string;
  ip: string;
  description?: string;
  aliases?: string;
  engine: DnsEngine;
}

export interface DnsDomainOverrideRecord {
  uuid?: string;
  domain: string;
  server: string;
  port?: string;
  description?: string;
  engine: DnsEngine;
}

export interface DnsBlocklistEntry {
  uuid?: string;
  domain: string;
  enabled: boolean;
  description?: string;
}

const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'me.uk', 'net.uk', 'ltd.uk', 'plc.uk', 'sch.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'asn.au', 'id.au',
  'co.nz', 'net.nz', 'org.nz', 'govt.nz', 'ac.nz', 'geek.nz', 'school.nz',
  'co.za', 'org.za', 'net.za', 'web.za', 'gov.za',
  'co.jp', 'ne.jp', 'or.jp', 'go.jp', 'ac.jp', 'ed.jp', 'lg.jp',
  'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br',
  'com.sg', 'edu.sg', 'gov.sg', 'net.sg', 'org.sg',
  'co.in', 'net.in', 'org.in', 'gen.in', 'firm.in', 'ind.in', 'nic.in', 'ac.in', 'edu.in', 'res.in', 'gov.in',
  'com.mx', 'org.mx', 'edu.mx', 'gob.mx', 'net.mx',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'com.hk', 'org.hk', 'gov.hk', 'edu.hk', 'net.hk',
  'com.tw', 'org.tw', 'gov.tw', 'edu.tw', 'net.tw',
  'co.il', 'org.il', 'net.il', 'ac.il', 'gov.il',
  'com.tr', 'org.tr', 'net.tr', 'gov.tr', 'edu.tr',
]);

/**
 * Robust domain tokenizer that properly identifies root domains vs subdomains
 * taking multi-part TLDs (e.g. .co.uk, .com.au) into account.
 */
export function parseDomain(rawDomain: string): { host: string; domain: string } {
  const clean = rawDomain.trim().toLowerCase().replace(/\.+$/, '');
  const labels = clean.split('.');

  if (labels.length < 2) {
    throw new Error(`Invalid domain format: ${rawDomain}`);
  }

  // Check if the last two labels form a known multi-part TLD
  if (labels.length >= 3) {
    const candidate2Tld = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
    if (MULTI_PART_TLDS.has(candidate2Tld)) {
      if (labels.length === 3) {
        // e.g. example.co.uk -> root domain
        return { host: '@', domain: clean };
      } else {
        // e.g. ads.example.co.uk
        const rootDomain = labels.slice(-3).join('.');
        const host = labels.slice(0, -3).join('.');
        return { host, domain: rootDomain };
      }
    }
  }

  // Standard single-part TLD
  if (labels.length === 2) {
    return { host: '@', domain: clean };
  } else {
    const rootDomain = labels.slice(-2).join('.');
    const host = labels.slice(0, -2).join('.');
    return { host, domain: rootDomain };
  }
}

export default class DnsPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'services-dns',
    name: 'DNS Services Plugin',
    version: '1.0.0',
    description: 'DNS overrides, blocklists, and engine control for Unbound and Dnsmasq',
    category: PluginCategory.SERVICES,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['dns', 'unbound', 'dnsmasq', 'overrides', 'blocklist'],
  };

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing DNS Plugin');
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting DNS Plugin');
    this.emit('dns.plugin.started', {});
  }

  protected async onStop(): Promise<void> {
    this.logger.info('Stopping DNS Plugin');
    this.emit('dns.plugin.stopped', {});
  }

  getDependencies(): string[] {
    return [];
  }

  getTools(): MCPTool[] {
    return [
      {
        name: 'dns_list_overrides',
        description: 'List DNS host and domain overrides from Unbound and/or Dnsmasq',
        inputSchema: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              enum: ['all', 'host', 'domain'],
              description: 'Type of override to list (default: "all")',
            },
            engine: {
              type: 'string',
              enum: ['all', 'unbound', 'dnsmasq'],
              description: 'DNS engine to query (default: "all")',
            },
          },
        },
        handler: this.listOverrides.bind(this),
      },
      {
        name: 'dns_create_override',
        description: 'Create a DNS host or domain override on Unbound or Dnsmasq with engine-targeted reload',
        inputSchema: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              enum: ['host', 'domain'],
              description: 'Override type: "host" (A/AAAA record) or "domain" (forwarding)',
            },
            engine: {
              type: 'string',
              enum: ['unbound', 'dnsmasq'],
              description: 'Target DNS engine (default: "unbound")',
            },
            hostname: {
              type: 'string',
              description: 'Hostname (for host override, e.g. "myhost" or "@" for domain apex)',
            },
            domain: {
              type: 'string',
              description: 'Domain name (e.g. "example.com")',
            },
            ip: {
              type: 'string',
              description: 'IP address for host override, or forwarding server IP for domain override',
            },
            port: {
              type: 'string',
              description: 'Optional port for domain override server',
            },
            description: {
              type: 'string',
              description: 'Description/comment for the override',
            },
            aliases: {
              type: 'string',
              description: 'Optional comma-separated aliases (Dnsmasq)',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure the targeted DNS engine (default: true)',
            },
          },
          required: ['type', 'domain', 'ip'],
        },
        handler: this.createOverride.bind(this),
      },
      {
        name: 'dns_delete_override',
        description: 'Delete a DNS host or domain override by UUID from Unbound or Dnsmasq',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: {
              type: 'string',
              description: 'UUID of the override to delete',
            },
            type: {
              type: 'string',
              enum: ['host', 'domain'],
              description: 'Override type: "host" or "domain" (default: "host")',
            },
            engine: {
              type: 'string',
              enum: ['unbound', 'dnsmasq'],
              description: 'Target DNS engine (default: checks unbound then dnsmasq)',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure the targeted DNS engine (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deleteOverride.bind(this),
      },
      {
        name: 'dns_list_blocklists',
        description: 'List blocked domains from Unbound DNS blocklist overrides',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listBlocklists.bind(this),
      },
      {
        name: 'dns_block_domains',
        description: 'Batch add domains to the DNS blocklist with a single service reload (prevents N+1 reloads)',
        inputSchema: {
          type: 'object',
          properties: {
            domains: {
              type: 'array',
              items: { type: 'string' },
              description: 'Array of domain names to block (e.g. ["adserver.com", "telemetry.example.co.uk"])',
            },
            description: {
              type: 'string',
              description: 'Optional description for blocklist entries',
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure Unbound once all entries are created (default: true)',
            },
          },
          required: ['domains'],
        },
        handler: this.blockDomains.bind(this),
      },
      {
        name: 'dns_reconfigure',
        description: 'Trigger service reload/reconfigure for Unbound and/or Dnsmasq without starving either engine',
        inputSchema: {
          type: 'object',
          properties: {
            engine: {
              type: 'string',
              enum: ['all', 'unbound', 'dnsmasq'],
              description: 'DNS engine to reload (default: "all")',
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
        uri: 'dns://overrides',
        name: 'DNS Overrides',
        description: 'All configured host and domain overrides',
        mimeType: 'application/json',
        handler: async () => {
          const overrides = await this.listOverrides({ type: 'all', engine: 'all' });
          return { content: JSON.stringify(overrides, null, 2) };
        },
      },
      {
        uri: 'dns://blocklist',
        name: 'DNS Blocklist',
        description: 'Currently blocked domains',
        mimeType: 'application/json',
        handler: async () => {
          const blocklist = await this.listBlocklists({});
          return { content: JSON.stringify(blocklist, null, 2) };
        },
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'dns_troubleshoot',
        description: 'Troubleshoot DNS resolution, override conflicts, and blocklists',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Examine DNS host overrides and blocklists for conflicts or invalid entries.',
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

  private async listOverrides(params: {
    type?: 'all' | 'host' | 'domain';
    engine?: 'all' | 'unbound' | 'dnsmasq';
  }): Promise<{
    hostOverrides: DnsHostOverrideRecord[];
    domainOverrides: DnsDomainOverrideRecord[];
    total: number;
  }> {
    const type = params.type || 'all';
    const engine = params.engine || 'all';
    const hostOverrides: DnsHostOverrideRecord[] = [];
    const domainOverrides: DnsDomainOverrideRecord[] = [];

    // Query Unbound
    if (engine === 'all' || engine === 'unbound') {
      if (type === 'all' || type === 'host') {
        try {
          const res = await this.api.post('/api/unbound/settings/searchHostOverride', {
            current: 1,
            rowCount: -1,
          });
          const rows = res?.data?.rows || res?.rows || [];
          for (const r of rows) {
            hostOverrides.push({
              uuid: r.uuid,
              hostname: r.host || '',
              domain: r.domain || '',
              ip: r.server || '',
              description: r.description || '',
              engine: 'unbound',
            });
          }
        } catch {
          // Unbound not configured or unavailable
        }
      }

      if (type === 'all' || type === 'domain') {
        try {
          const res = await this.api.post('/api/unbound/settings/searchDomainOverride', {
            current: 1,
            rowCount: -1,
          });
          const rows = res?.data?.rows || res?.rows || [];
          for (const r of rows) {
            domainOverrides.push({
              uuid: r.uuid,
              domain: r.domain || '',
              server: r.server || '',
              port: r.port || '',
              description: r.description || '',
              engine: 'unbound',
            });
          }
        } catch {
          // Unbound not configured or unavailable
        }
      }
    }

    // Query Dnsmasq
    if (engine === 'all' || engine === 'dnsmasq') {
      if (type === 'all' || type === 'host') {
        try {
          const res = await this.api.post('/api/dnsmasq/settings/searchHost', {
            current: 1,
            rowCount: -1,
          });
          const rows = res?.data?.rows || res?.rows || [];
          for (const r of rows) {
            hostOverrides.push({
              uuid: r.uuid,
              hostname: r.host || '',
              domain: r.domain || '',
              ip: r.ip || '',
              description: r.descr || '',
              aliases: r.aliases || '',
              engine: 'dnsmasq',
            });
          }
        } catch {
          // Dnsmasq not configured or unavailable
        }
      }

      if (type === 'all' || type === 'domain') {
        try {
          const res = await this.api.post('/api/dnsmasq/settings/searchDomain', {
            current: 1,
            rowCount: -1,
          });
          const rows = res?.data?.rows || res?.rows || [];
          for (const r of rows) {
            domainOverrides.push({
              uuid: r.uuid,
              domain: r.domain || '',
              server: r.ip || '',
              port: r.port || '',
              description: r.descr || '',
              engine: 'dnsmasq',
            });
          }
        } catch {
          // Dnsmasq not configured or unavailable
        }
      }
    }

    return {
      hostOverrides,
      domainOverrides,
      total: hostOverrides.length + domainOverrides.length,
    };
  }

  private async createOverride(params: {
    type: 'host' | 'domain';
    engine?: DnsEngine;
    hostname?: string;
    domain: string;
    ip: string;
    port?: string;
    description?: string;
    aliases?: string;
    apply?: boolean;
  }): Promise<any> {
    const {
      type,
      engine = 'unbound',
      hostname = '',
      domain,
      ip,
      port = '',
      description = '',
      aliases = '',
      apply = true,
    } = params;

    let uuid: string | undefined;

    if (type === 'host') {
      if (engine === 'unbound') {
        const res = await this.api.post('/api/unbound/settings/addHostOverride', {
          host: {
            host: hostname,
            domain,
            server: ip,
            description,
          },
        });
        uuid = res?.data?.uuid || res?.uuid;
      } else {
        const res = await this.api.post('/api/dnsmasq/settings/addHost', {
          host: {
            host: hostname,
            domain,
            ip,
            descr: description,
            aliases,
          },
        });
        uuid = res?.data?.uuid || res?.uuid;
      }
    } else {
      // type === 'domain'
      if (engine === 'unbound') {
        const res = await this.api.post('/api/unbound/settings/addDomainOverride', {
          domain: {
            domain,
            server: ip,
            port,
            description,
          },
        });
        uuid = res?.data?.uuid || res?.uuid;
      } else {
        const res = await this.api.post('/api/dnsmasq/settings/addDomain', {
          domainoverride: {
            domain,
            ip,
            port,
            descr: description,
          },
        });
        uuid = res?.data?.uuid || res?.uuid;
      }
    }

    // Engine-targeted reload: reconfigure ONLY the target engine
    if (apply) {
      await this.reconfigure({ engine });
    }

    this.emit('dns.override.created', {
      uuid,
      type,
      engine,
      applied: apply,
    });

    return {
      success: true,
      uuid,
      type,
      engine,
      applied: apply,
      message: apply
        ? `DNS ${type} override created and ${engine} reconfigured`
        : `DNS ${type} override created (reconfigure deferred)`,
    };
  }

  private async deleteOverride(params: {
    uuid: string;
    type?: 'host' | 'domain';
    engine?: DnsEngine;
    apply?: boolean;
  }): Promise<any> {
    const { uuid, type = 'host', apply = true } = params;
    let targetEngine = params.engine;

    // If engine is not provided, try unbound first then dnsmasq
    if (!targetEngine) {
      targetEngine = 'unbound';
    }

    try {
      if (type === 'host') {
        if (targetEngine === 'unbound') {
          await this.api.post(`/api/unbound/settings/delHostOverride/${uuid}`);
        } else {
          await this.api.post(`/api/dnsmasq/settings/delHost/${uuid}`);
        }
      } else {
        if (targetEngine === 'unbound') {
          await this.api.post(`/api/unbound/settings/delDomainOverride/${uuid}`);
        } else {
          await this.api.post(`/api/dnsmasq/settings/delDomain/${uuid}`);
        }
      }
    } catch (err) {
      // If initial target failed and user didn't specify engine, try the other engine
      if (!params.engine) {
        targetEngine = 'dnsmasq';
        if (type === 'host') {
          await this.api.post(`/api/dnsmasq/settings/delHost/${uuid}`);
        } else {
          await this.api.post(`/api/dnsmasq/settings/delDomain/${uuid}`);
        }
      } else {
        throw err;
      }
    }

    if (apply) {
      await this.reconfigure({ engine: targetEngine });
    }

    this.emit('dns.override.deleted', {
      uuid,
      type,
      engine: targetEngine,
      applied: apply,
    });

    return {
      success: true,
      uuid,
      type,
      engine: targetEngine,
      applied: apply,
      message: apply
        ? `DNS ${type} override deleted and ${targetEngine} reconfigured`
        : `DNS ${type} override deleted (reconfigure deferred)`,
    };
  }

  private async listBlocklists(params: any = {}): Promise<{
    blocklist: DnsBlocklistEntry[];
    count: number;
  }> {
    try {
      // Search Unbound host overrides pointing to 0.0.0.0 or 127.0.0.1
      const res = await this.api.post('/api/unbound/settings/searchHostOverride', {
        current: 1,
        rowCount: -1,
      });

      const rows = res?.data?.rows || res?.rows || [];
      const blocked: DnsBlocklistEntry[] = [];

      for (const r of rows) {
        const ip = r.server || '';
        if (ip === '0.0.0.0' || ip === '127.0.0.1') {
          const host = r.host || '';
          const domain = r.domain || '';
          const fqdn = host === '@' || !host ? domain : `${host}.${domain}`;
          blocked.push({
            uuid: r.uuid,
            domain: fqdn,
            enabled: r.enabled === '1' || r.enabled === true,
            description: r.description || '',
          });
        }
      }

      return {
        blocklist: blocked,
        count: blocked.length,
      };
    } catch (error) {
      this.logger.error('Error listing DNS blocklist:', error);
      throw error;
    }
  }

  private async blockDomains(params: {
    domains: string[];
    description?: string;
    apply?: boolean;
  }): Promise<{
    success: boolean;
    blocked: Array<{ domain: string; uuid?: string }>;
    failed: Array<{ domain: string; error: string }>;
    applied: boolean;
  }> {
    const { domains, description = 'Blocked via MCP', apply = true } = params;
    const blocked: Array<{ domain: string; uuid?: string }> = [];
    const failed: Array<{ domain: string; error: string }> = [];

    // Batch creation: add each domain without reloading inside the loop
    for (const rawDomain of domains) {
      try {
        const { host, domain } = parseDomain(rawDomain);
        const res = await this.api.post('/api/unbound/settings/addHostOverride', {
          host: {
            host,
            domain,
            server: '0.0.0.0',
            description,
            enabled: '1',
          },
        });
        const uuid = res?.data?.uuid || res?.uuid;
        blocked.push({ domain: rawDomain, uuid });
      } catch (err: any) {
        this.logger.warn(`Failed to block domain ${rawDomain}:`, err);
        failed.push({ domain: rawDomain, error: err.message || String(err) });
      }
    }

    // Trigger ONE single reload after batch completion
    if (apply && blocked.length > 0) {
      await this.reconfigure({ engine: 'unbound' });
    }

    this.emit('dns.domains.blocked', {
      blockedCount: blocked.length,
      failedCount: failed.length,
      applied: apply,
    });

    return {
      success: failed.length === 0,
      blocked,
      failed,
      applied: apply && blocked.length > 0,
    };
  }

  private async reconfigure(params: { engine?: 'all' | DnsEngine } = {}): Promise<{
    success: boolean;
    reloaded: string[];
    errors: Record<string, string>;
  }> {
    const engine = params.engine || 'all';
    const reloaded: string[] = [];
    const errors: Record<string, string> = {};

    if (engine === 'all' || engine === 'unbound') {
      try {
        await this.api.post('/api/unbound/service/reconfigure');
        reloaded.push('unbound');
      } catch (err: any) {
        errors.unbound = err.message || String(err);
      }
    }

    if (engine === 'all' || engine === 'dnsmasq') {
      try {
        await this.api.post('/api/dnsmasq/service/reconfigure');
        reloaded.push('dnsmasq');
      } catch (err: any) {
        errors.dnsmasq = err.message || String(err);
      }
    }

    return {
      success: reloaded.length > 0,
      reloaded,
      errors,
    };
  }
}

import { OPNSenseAPIClient } from '../../../api/client.js';

export interface DnsHostOverride {
  uuid?: string;
  hostname: string;
  domain?: string;
  ip: string;
  description?: string;
  aliases?: string;
}

export interface DnsDomainOverride {
  uuid?: string;
  domain: string;
  server: string;
  port?: string;
  description?: string;
}

export class DnsOverrideResource {
  private client: OPNSenseAPIClient;
  private debugMode: boolean;

  constructor(client: OPNSenseAPIClient, debugMode: boolean = false) {
    this.client = client;
    this.debugMode = debugMode;
  }

  setDebugMode(enabled: boolean): void {
    this.debugMode = enabled;
  }

  // ==========================================
  // DNS Host Overrides (A/AAAA Records)
  // ==========================================

  /**
   * List all DNS host overrides
   */
  async listHostOverrides(): Promise<DnsHostOverride[]> {
    // 1. Try Dnsmasq
    try {
      const response = await this.client.post('/dnsmasq/settings/searchHost', {
        current: 1,
        rowCount: 1000,
        sort: {},
        searchPhrase: ''
      });
      if (response && response.rows && Array.isArray(response.rows)) {
        return response.rows.map((r: any) => ({
          uuid: r.uuid,
          hostname: r.host || '',
          domain: r.domain || '',
          ip: r.ip || '',
          description: r.descr || r.comments || '',
          aliases: r.aliases || ''
        }));
      }
    } catch (e: any) {
      if (this.debugMode) {
        console.error('[DNS] Dnsmasq searchHost failed, trying Unbound:', e);
      }
    }

    // 2. Fallback to Unbound
    try {
      const response = await this.client.post('/unbound/settings/searchHostOverride', {
        current: 1,
        rowCount: 1000,
        sort: {},
        searchPhrase: ''
      });
      if (response && response.rows && Array.isArray(response.rows)) {
        return response.rows.map((r: any) => ({
          uuid: r.uuid,
          hostname: r.host || '',
          domain: r.domain || '',
          ip: r.server || '',
          description: r.description || ''
        }));
      }
    } catch (e: any) {
      if (this.debugMode) {
        console.error('[DNS] Unbound searchHostOverride failed:', e);
      }
    }

    return [];
  }

  /**
   * Get a DNS host override by UUID, hostname, or IP
   */
  async getHostOverride(query: string): Promise<DnsHostOverride | null> {
    const all = await this.listHostOverrides();
    const cleanQuery = query.toLowerCase().trim();

    const found = all.find(item =>
      item.uuid === query ||
      item.hostname.toLowerCase() === cleanQuery ||
      `${item.hostname}.${item.domain}`.toLowerCase() === cleanQuery ||
      item.ip === query
    );

    return found || null;
  }

  /**
   * Create a DNS host override
   */
  async createHostOverride(params: {
    hostname: string;
    ip: string;
    domain?: string;
    description?: string;
    aliases?: string;
  }): Promise<{ success: boolean; uuid?: string; message?: string }> {
    // 1. Try Dnsmasq
    try {
      const payload = {
        host: {
          host: params.hostname,
          domain: params.domain || '',
          ip: params.ip,
          descr: params.description || '',
          aliases: params.aliases || ''
        }
      };
      const res = await this.client.post('/dnsmasq/settings/addHost', payload);
      if (res && res.result === 'saved') {
        await this.reconfigureDns();
        return { success: true, uuid: res.uuid, message: 'DNS host override created successfully' };
      }
      if (res && res.validations) {
        const errors = Object.values(res.validations).join(', ');
        return { success: false, message: `Validation failed: ${errors}` };
      }
    } catch (dnsmasqError: any) {
      if (this.debugMode) {
        console.error('[DNS] Dnsmasq addHost failed, trying Unbound:', dnsmasqError);
      }
      // 2. Fallback to Unbound
      try {
        const payload = {
          host: {
            host: params.hostname,
            domain: params.domain || '',
            server: params.ip,
            description: params.description || ''
          }
        };
        const res = await this.client.post('/unbound/settings/addHostOverride', payload);
        if (res && (res.result === 'saved' || res.uuid)) {
          await this.reconfigureDns();
          return { success: true, uuid: res.uuid, message: 'DNS host override created successfully' };
        }
      } catch (unboundError: any) {
        throw new Error(`Failed to create DNS host override: ${dnsmasqError.message || unboundError.message}`);
      }
    }

    return { success: false, message: 'Failed to create DNS host override' };
  }

  /**
   * Update an existing DNS host override
   */
  async updateHostOverride(
    uuid: string,
    params: {
      hostname?: string;
      ip?: string;
      domain?: string;
      description?: string;
      aliases?: string;
    }
  ): Promise<{ success: boolean; message?: string }> {
    const existing = await this.getHostOverride(uuid);
    if (!existing) {
      throw new Error(`DNS host override with UUID ${uuid} not found`);
    }

    // 1. Try Dnsmasq
    try {
      const payload = {
        host: {
          host: params.hostname !== undefined ? params.hostname : existing.hostname,
          domain: params.domain !== undefined ? params.domain : existing.domain || '',
          ip: params.ip !== undefined ? params.ip : existing.ip,
          descr: params.description !== undefined ? params.description : existing.description || '',
          aliases: params.aliases !== undefined ? params.aliases : existing.aliases || ''
        }
      };
      const res = await this.client.post(`/dnsmasq/settings/setHost/${uuid}`, payload);
      if (res && res.result === 'saved') {
        await this.reconfigureDns();
        return { success: true, message: 'DNS host override updated successfully' };
      }
      if (res && res.validations) {
        const errors = Object.values(res.validations).join(', ');
        return { success: false, message: `Validation failed: ${errors}` };
      }
    } catch (dnsmasqError: any) {
      // 2. Fallback to Unbound
      try {
        const payload = {
          host: {
            host: params.hostname !== undefined ? params.hostname : existing.hostname,
            domain: params.domain !== undefined ? params.domain : existing.domain || '',
            server: params.ip !== undefined ? params.ip : existing.ip,
            description: params.description !== undefined ? params.description : existing.description || ''
          }
        };
        const res = await this.client.post(`/unbound/settings/setHostOverride/${uuid}`, payload);
        if (res && res.result === 'saved') {
          await this.reconfigureDns();
          return { success: true, message: 'DNS host override updated successfully' };
        }
      } catch (unboundError: any) {
        throw new Error(`Failed to update DNS host override: ${dnsmasqError.message || unboundError.message}`);
      }
    }

    return { success: false, message: 'Failed to update DNS host override' };
  }

  /**
   * Delete a DNS host override by UUID, hostname, or IP
   */
  async deleteHostOverride(uuidOrHostOrIp: string): Promise<{ success: boolean; message?: string }> {
    let targetUuid = uuidOrHostOrIp;

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUuid)) {
      const found = await this.getHostOverride(uuidOrHostOrIp);
      if (!found || !found.uuid) {
        throw new Error(`DNS host override matching "${uuidOrHostOrIp}" not found`);
      }
      targetUuid = found.uuid;
    }

    // 1. Try Dnsmasq
    try {
      const res = await this.client.post(`/dnsmasq/settings/delHost/${targetUuid}`);
      if (res && (res.result === 'deleted' || res.status === 'ok')) {
        await this.reconfigureDns();
        return { success: true, message: 'DNS host override deleted successfully' };
      }
    } catch (dnsmasqError: any) {
      // 2. Fallback to Unbound
      try {
        const res = await this.client.post(`/unbound/settings/delHostOverride/${targetUuid}`);
        if (res && (res.result === 'deleted' || res.status === 'ok')) {
          await this.reconfigureDns();
          return { success: true, message: 'DNS host override deleted successfully' };
        }
      } catch (unboundError: any) {
        throw new Error(`Failed to delete DNS host override: ${dnsmasqError.message || unboundError.message}`);
      }
    }

    return { success: false, message: 'Failed to delete DNS host override' };
  }

  // ==========================================
  // DNS Domain Overrides (Conditional Forwarding)
  // ==========================================

  /**
   * List all DNS domain overrides
   */
  async listDomainOverrides(): Promise<DnsDomainOverride[]> {
    // 1. Try Dnsmasq
    try {
      const response = await this.client.post('/dnsmasq/settings/searchDomain', {
        current: 1,
        rowCount: 1000,
        sort: {},
        searchPhrase: ''
      });
      if (response && response.rows && Array.isArray(response.rows)) {
        return response.rows.map((r: any) => ({
          uuid: r.uuid,
          domain: r.domain || '',
          server: r.ip || '',
          port: r.port || '53',
          description: r.descr || ''
        }));
      }
    } catch (e: any) {
      if (this.debugMode) {
        console.error('[DNS] Dnsmasq searchDomain failed, trying Unbound:', e);
      }
    }

    // 2. Fallback to Unbound
    try {
      const response = await this.client.post('/unbound/settings/searchDomainOverride', {
        current: 1,
        rowCount: 1000,
        sort: {},
        searchPhrase: ''
      });
      if (response && response.rows && Array.isArray(response.rows)) {
        return response.rows.map((r: any) => ({
          uuid: r.uuid,
          domain: r.domain || '',
          server: r.server || '',
          port: r.port || '53',
          description: r.description || ''
        }));
      }
    } catch (e: any) {
      if (this.debugMode) {
        console.error('[DNS] Unbound searchDomainOverride failed:', e);
      }
    }

    return [];
  }

  /**
   * Get a DNS domain override by UUID or domain name
   */
  async getDomainOverride(query: string): Promise<DnsDomainOverride | null> {
    const all = await this.listDomainOverrides();
    const cleanQuery = query.toLowerCase().trim();

    const found = all.find(item =>
      item.uuid === query ||
      item.domain.toLowerCase() === cleanQuery
    );

    return found || null;
  }

  /**
   * Create a DNS domain override
   */
  async createDomainOverride(params: {
    domain: string;
    server: string;
    port?: string;
    description?: string;
  }): Promise<{ success: boolean; uuid?: string; message?: string }> {
    // 1. Try Dnsmasq
    try {
      const payload = {
        domainoverride: {
          domain: params.domain,
          ip: params.server,
          port: params.port || '',
          descr: params.description || ''
        }
      };
      const res = await this.client.post('/dnsmasq/settings/addDomain', payload);
      if (res && res.result === 'saved') {
        await this.reconfigureDns();
        return { success: true, uuid: res.uuid, message: 'DNS domain override created successfully' };
      }
      if (res && res.validations) {
        const errors = Object.values(res.validations).join(', ');
        return { success: false, message: `Validation failed: ${errors}` };
      }
    } catch (dnsmasqError: any) {
      if (this.debugMode) {
        console.error('[DNS] Dnsmasq addDomain failed, trying Unbound:', dnsmasqError);
      }
      // 2. Fallback to Unbound
      try {
        const payload = {
          domain: {
            domain: params.domain,
            server: params.server,
            port: params.port || '',
            description: params.description || ''
          }
        };
        const res = await this.client.post('/unbound/settings/addDomainOverride', payload);
        if (res && (res.result === 'saved' || res.uuid)) {
          await this.reconfigureDns();
          return { success: true, uuid: res.uuid, message: 'DNS domain override created successfully' };
        }
      } catch (unboundError: any) {
        throw new Error(`Failed to create DNS domain override: ${dnsmasqError.message || unboundError.message}`);
      }
    }

    return { success: false, message: 'Failed to create DNS domain override' };
  }

  /**
   * Update an existing DNS domain override
   */
  async updateDomainOverride(
    uuid: string,
    params: {
      domain?: string;
      server?: string;
      port?: string;
      description?: string;
    }
  ): Promise<{ success: boolean; message?: string }> {
    const existing = await this.getDomainOverride(uuid);
    if (!existing) {
      throw new Error(`DNS domain override with UUID ${uuid} not found`);
    }

    // 1. Try Dnsmasq
    try {
      const payload = {
        domainoverride: {
          domain: params.domain !== undefined ? params.domain : existing.domain,
          ip: params.server !== undefined ? params.server : existing.server,
          port: params.port !== undefined ? params.port : existing.port || '',
          descr: params.description !== undefined ? params.description : existing.description || ''
        }
      };
      const res = await this.client.post(`/dnsmasq/settings/setDomain/${uuid}`, payload);
      if (res && res.result === 'saved') {
        await this.reconfigureDns();
        return { success: true, message: 'DNS domain override updated successfully' };
      }
      if (res && res.validations) {
        const errors = Object.values(res.validations).join(', ');
        return { success: false, message: `Validation failed: ${errors}` };
      }
    } catch (dnsmasqError: any) {
      // 2. Fallback to Unbound
      try {
        const payload = {
          domain: {
            domain: params.domain !== undefined ? params.domain : existing.domain,
            server: params.server !== undefined ? params.server : existing.server,
            port: params.port !== undefined ? params.port : existing.port || '',
            description: params.description !== undefined ? params.description : existing.description || ''
          }
        };
        const res = await this.client.post(`/unbound/settings/setDomainOverride/${uuid}`, payload);
        if (res && res.result === 'saved') {
          await this.reconfigureDns();
          return { success: true, message: 'DNS domain override updated successfully' };
        }
      } catch (unboundError: any) {
        throw new Error(`Failed to update DNS domain override: ${dnsmasqError.message || unboundError.message}`);
      }
    }

    return { success: false, message: 'Failed to update DNS domain override' };
  }

  /**
   * Delete a DNS domain override by UUID or domain name
   */
  async deleteDomainOverride(uuidOrDomain: string): Promise<{ success: boolean; message?: string }> {
    let targetUuid = uuidOrDomain;

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUuid)) {
      const found = await this.getDomainOverride(uuidOrDomain);
      if (!found || !found.uuid) {
        throw new Error(`DNS domain override matching "${uuidOrDomain}" not found`);
      }
      targetUuid = found.uuid;
    }

    // 1. Try Dnsmasq
    try {
      const res = await this.client.post(`/dnsmasq/settings/delDomain/${targetUuid}`);
      if (res && (res.result === 'deleted' || res.status === 'ok')) {
        await this.reconfigureDns();
        return { success: true, message: 'DNS domain override deleted successfully' };
      }
    } catch (dnsmasqError: any) {
      // 2. Fallback to Unbound
      try {
        const res = await this.client.post(`/unbound/settings/delDomainOverride/${targetUuid}`);
        if (res && (res.result === 'deleted' || res.status === 'ok')) {
          await this.reconfigureDns();
          return { success: true, message: 'DNS domain override deleted successfully' };
        }
      } catch (unboundError: any) {
        throw new Error(`Failed to delete DNS domain override: ${dnsmasqError.message || unboundError.message}`);
      }
    }

    return { success: false, message: 'Failed to delete DNS domain override' };
  }

  /**
   * Trigger DNS service reconfigure
   */
  async reconfigureDns(): Promise<void> {
    try {
      await this.client.post('/dnsmasq/service/reconfigure');
    } catch {
      try {
        await this.client.post('/unbound/service/reconfigure');
      } catch {
        // Ignore
      }
    }
  }
}

export default DnsOverrideResource;

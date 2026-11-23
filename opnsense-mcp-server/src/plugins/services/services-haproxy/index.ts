/**
 * HAProxy Service Plugin
 *
 * Provides load balancing, SSL termination, and traffic routing
 * by wrapping the robust HAProxyResource implementation.
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
} from '../../../core/types/plugin.js';
import {
  HAProxyResource,
  HAProxyBackend,
  HAProxyFrontend,
  HAProxyACL,
  HAProxyAction,
  HAProxyCertificate,
  ACLExpressionType,
  ActionType,
} from '../../../resources/services/haproxy/index.js';

export default class HAProxyPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'services-haproxy',
    name: 'HAProxy Service Plugin',
    version: '1.0.0',
    description: 'Load balancing, SSL termination, and traffic routing with HAProxy',
    category: PluginCategory.SERVICES,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['haproxy', 'load-balancer', 'reverse-proxy', 'ssl', 'frontend', 'backend'],
  };

  private haproxy!: HAProxyResource;

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing HAProxy Plugin');
    this.haproxy = new HAProxyResource(this.api);
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting HAProxy Plugin');
    this.emit('haproxy.plugin.started', {});
  }

  protected async onStop(): Promise<void> {
    this.logger.info('Stopping HAProxy Plugin');
    this.emit('haproxy.plugin.stopped', {});
  }

  getDependencies(): string[] {
    return [];
  }

  getTools(): MCPTool[] {
    return [
      {
        name: 'haproxy_service_control',
        description: 'Control the HAProxy service daemon or inspect its running status',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['status', 'start', 'stop', 'restart', 'reload', 'reconfigure'],
              description: 'Service action to perform',
            },
          },
          required: ['action'],
        },
        handler: this.serviceControl.bind(this),
      },
      {
        name: 'haproxy_stats',
        description: 'Fetch live operational statistics for HAProxy frontends, backends, and servers',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.getStats.bind(this),
      },
      {
        name: 'haproxy_backend_health',
        description: 'Check health check status for servers in a specific backend pool',
        inputSchema: {
          type: 'object',
          properties: {
            backend_name: {
              type: 'string',
              description: 'Name of the backend pool to inspect',
            },
          },
          required: ['backend_name'],
        },
        handler: this.getBackendHealth.bind(this),
      },
      {
        name: 'haproxy_backend_list',
        description: 'List all configured HAProxy backend server pools',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listBackends.bind(this),
      },
      {
        name: 'haproxy_backend_create',
        description: 'Create a new HAProxy backend pool with optional servers and health checks',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Name of the backend pool' },
            mode: {
              type: 'string',
              enum: ['http', 'tcp'],
              description: 'Proxy mode (default: "http")',
            },
            balance: {
              type: 'string',
              enum: ['roundrobin', 'leastconn', 'source', 'uri', 'hdr', 'random', 'first', 'static-rr'],
              description: 'Load balancing algorithm (default: "roundrobin")',
            },
            description: { type: 'string', description: 'Optional description' },
            enabled: { type: 'boolean', description: 'Whether the backend is enabled (default: true)' },
            servers: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  address: { type: 'string' },
                  port: { type: 'number' },
                  ssl: { type: 'boolean' },
                  checkEnabled: { type: 'boolean' },
                  weight: { type: 'number' },
                },
                required: ['name', 'address', 'port'],
              },
              description: 'Optional initial list of backend member servers',
            },
            healthCheck: {
              type: 'object',
              properties: {
                type: { type: 'string' },
                interval: { type: 'number' },
                timeout: { type: 'number' },
              },
            },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure HAProxy (default: true)',
            },
          },
          required: ['name'],
        },
        handler: this.createBackend.bind(this),
      },
      {
        name: 'haproxy_backend_delete',
        description: 'Delete an HAProxy backend pool by UUID',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: { type: 'string', description: 'UUID of the backend pool to delete' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure HAProxy (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deleteBackend.bind(this),
      },
      {
        name: 'haproxy_frontend_list',
        description: 'List all configured HAProxy frontend listeners',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listFrontends.bind(this),
      },
      {
        name: 'haproxy_frontend_create',
        description: 'Create a new HAProxy frontend listener with optional SSL/TLS',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Name of the frontend listener' },
            bind: { type: 'string', description: 'Listening IP and port (e.g., "0.0.0.0:443" or "192.168.1.1:80")' },
            mode: {
              type: 'string',
              enum: ['http', 'tcp'],
              description: 'Proxy mode (default: "http")',
            },
            defaultBackend: {
              type: 'string',
              description: 'UUID or name of default backend pool to route traffic to',
            },
            backend: {
              type: 'string',
              description: 'Alias for defaultBackend',
            },
            sslEnabled: { type: 'boolean', description: 'Enable SSL/TLS termination on this frontend' },
            certificate: { type: 'string', description: 'UUID of SSL/TLS certificate to bind' },
            description: { type: 'string', description: 'Optional description' },
            enabled: { type: 'boolean', description: 'Whether the frontend is enabled (default: true)' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure HAProxy (default: true)',
            },
          },
          required: ['name', 'bind'],
        },
        handler: this.createFrontend.bind(this),
      },
      {
        name: 'haproxy_frontend_delete',
        description: 'Delete an HAProxy frontend listener by UUID',
        inputSchema: {
          type: 'object',
          properties: {
            uuid: { type: 'string', description: 'UUID of the frontend listener to delete' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure HAProxy (default: true)',
            },
          },
          required: ['uuid'],
        },
        handler: this.deleteFrontend.bind(this),
      },
      {
        name: 'haproxy_acl_create',
        description: 'Create an Access Control List (ACL) condition on an HAProxy frontend (e.g. SNI or Host matching)',
        inputSchema: {
          type: 'object',
          properties: {
            frontend: { type: 'string', description: 'Frontend UUID or name' },
            name: { type: 'string', description: 'Name of the ACL' },
            expression: {
              type: 'string',
              description: 'ACL expression type (e.g. "hdr_host", "path_beg", "ssl_sni", "src")',
            },
            value: { type: 'string', description: 'Value to match against (e.g. "api.example.com")' },
            negate: { type: 'boolean', description: 'Whether to negate condition (default: false)' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure HAProxy (default: true)',
            },
          },
          required: ['frontend', 'name', 'expression', 'value'],
        },
        handler: this.createACL.bind(this),
      },
      {
        name: 'haproxy_action_create',
        description: 'Create a routing action on an HAProxy frontend (e.g. use_backend when ACL matches)',
        inputSchema: {
          type: 'object',
          properties: {
            frontend: { type: 'string', description: 'Frontend UUID or name' },
            type: {
              type: 'string',
              description: 'Action type (e.g. "use_backend", "redirect", "http-request_deny")',
            },
            backend: { type: 'string', description: 'Backend UUID or name (for use_backend)' },
            aclNames: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of ACL names to trigger this action',
            },
            condition: { type: 'string', description: 'Optional raw ACL condition' },
            operator: {
              type: 'string',
              enum: ['if', 'unless'],
              description: 'Operator to evaluate condition (default: "if")',
            },
            value: { type: 'string', description: 'Optional value for action' },
            apply: {
              type: 'boolean',
              description: 'Whether to immediately reconfigure HAProxy (default: true)',
            },
          },
          required: ['frontend', 'type'],
        },
        handler: this.createAction.bind(this),
      },
      {
        name: 'haproxy_certificate_list',
        description: 'List SSL/TLS certificates available on OPNsense for HAProxy frontend binding',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listCertificates.bind(this),
      },
      {
        name: 'haproxy_certificate_create',
        description: 'Create or import an SSL/TLS certificate for HAProxy use',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Descriptive name for the certificate' },
            type: {
              type: 'string',
              enum: ['selfsigned', 'import'],
              description: 'Certificate type: "selfsigned" or "import"',
            },
            cn: { type: 'string', description: 'Common Name (FQDN) for self-signed certificate' },
            san: {
              type: 'array',
              items: { type: 'string' },
              description: 'Subject Alternative Names (SAN)',
            },
            certificate: { type: 'string', description: 'PEM-encoded certificate body (for import)' },
            key: { type: 'string', description: 'PEM-encoded private key (for import)' },
            ca: { type: 'string', description: 'Optional CA certificate (for import)' },
          },
          required: ['name', 'type'],
        },
        handler: this.createCertificate.bind(this),
      },
    ];
  }

  getResources(): MCPResource[] {
    return [
      {
        uri: 'haproxy://status',
        name: 'HAProxy Service Status',
        description: 'Current HAProxy daemon running status',
        mimeType: 'application/json',
        handler: async () => {
          const status = await this.haproxy.getServiceStatus();
          return { content: JSON.stringify(status, null, 2) };
        },
      },
      {
        uri: 'haproxy://stats',
        name: 'HAProxy Statistics',
        description: 'Live operational traffic statistics',
        mimeType: 'application/json',
        handler: async () => {
          const stats = await this.haproxy.getStats();
          return { content: JSON.stringify(stats, null, 2) };
        },
      },
      {
        uri: 'haproxy://backends',
        name: 'HAProxy Backends',
        description: 'Configured backend server pools',
        mimeType: 'application/json',
        handler: async () => {
          const backends = await this.haproxy.listBackends();
          return { content: JSON.stringify(backends, null, 2) };
        },
      },
      {
        uri: 'haproxy://frontends',
        name: 'HAProxy Frontends',
        description: 'Configured frontend listeners',
        mimeType: 'application/json',
        handler: async () => {
          const frontends = await this.haproxy.listFrontends();
          return { content: JSON.stringify(frontends, null, 2) };
        },
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'haproxy_diagnostics',
        description: 'Diagnose HAProxy service health, backend connectivity, and frontend listener errors',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Inspect HAProxy service status, statistics, and backend health for server degradation.',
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

  private async serviceControl(params: {
    action: 'status' | 'start' | 'stop' | 'restart' | 'reload' | 'reconfigure';
  }): Promise<any> {
    const { action } = params;

    if (action === 'status') {
      const status = await this.haproxy.getServiceStatus();
      return { success: true, status };
    }

    if (action === 'reconfigure') {
      const success = await this.haproxy.reconfigure();
      return { success, action, message: 'HAProxy reconfigured successfully' };
    }

    const success = await this.haproxy.controlService(action);
    return { success, action, message: `HAProxy service ${action} executed` };
  }

  private async getStats(): Promise<any> {
    const stats = await this.haproxy.getStats();
    return { success: true, stats };
  }

  private async getBackendHealth(params: { backend_name: string }): Promise<any> {
    const health = await this.haproxy.getBackendHealth(params.backend_name);
    return { success: true, backend: params.backend_name, health };
  }

  private async listBackends(): Promise<any> {
    const backends = await this.haproxy.listBackends();
    return { backends, count: backends.length };
  }

  private async createBackend(params: {
    name: string;
    mode?: 'http' | 'tcp';
    balance?: any;
    description?: string;
    enabled?: boolean;
    servers?: any[];
    healthCheck?: any;
    apply?: boolean;
  }): Promise<any> {
    const { apply = true, servers = [], ...backendData } = params;

    const backendPayload: Omit<HAProxyBackend, 'uuid'> = {
      name: backendData.name,
      mode: backendData.mode || 'http',
      balance: backendData.balance || 'roundrobin',
      description: backendData.description,
      enabled: backendData.enabled !== false,
      servers: [],
      healthCheck: backendData.healthCheck,
    };

    const result = await this.haproxy.createBackend(backendPayload);

    // Add optional servers if provided
    const createdServers: string[] = [];
    for (const server of servers) {
      const sResult = await this.haproxy.addServerToBackend(result.uuid, {
        name: server.name,
        address: server.address,
        port: server.port,
        ssl: server.ssl,
        checkEnabled: server.checkEnabled,
        weight: server.weight,
        enabled: true,
      });
      createdServers.push(sResult.uuid);
    }

    if (apply) {
      await this.haproxy.reconfigure();
    }

    this.emit('haproxy.backend.created', {
      uuid: result.uuid,
      name: backendPayload.name,
      servers: createdServers,
      applied: apply,
    });

    return {
      success: true,
      uuid: result.uuid,
      servers: createdServers,
      applied: apply,
      message: apply
        ? 'HAProxy backend created and service reconfigured'
        : 'HAProxy backend created (reconfigure deferred)',
    };
  }

  private async deleteBackend(params: { uuid: string; apply?: boolean }): Promise<any> {
    const { uuid, apply = true } = params;
    const success = await this.haproxy.deleteBackend(uuid);

    if (apply) {
      await this.haproxy.reconfigure();
    }

    this.emit('haproxy.backend.deleted', { uuid, applied: apply });

    return {
      success,
      uuid,
      applied: apply,
      message: apply
        ? 'HAProxy backend deleted and service reconfigured'
        : 'HAProxy backend deleted (reconfigure deferred)',
    };
  }

  private async listFrontends(): Promise<any> {
    const frontends = await this.haproxy.listFrontends();
    return { frontends, count: frontends.length };
  }

  private async createFrontend(params: {
    name: string;
    bind: string;
    mode?: 'http' | 'tcp';
    defaultBackend?: string;
    backend?: string;
    sslEnabled?: boolean;
    certificate?: string;
    description?: string;
    enabled?: boolean;
    apply?: boolean;
  }): Promise<any> {
    const { apply = true, defaultBackend, backend, sslEnabled, certificate, ...frontendData } = params;
    const targetBackend = defaultBackend || backend || '';

    const frontendPayload: Omit<HAProxyFrontend, 'uuid'> = {
      name: frontendData.name,
      bind: frontendData.bind,
      mode: frontendData.mode || 'http',
      backend: targetBackend,
      description: frontendData.description,
      enabled: frontendData.enabled !== false,
      bindOptions: sslEnabled
        ? {
            ssl: true,
            certificates: certificate ? [certificate] : undefined,
          }
        : undefined,
    };

    const result = await this.haproxy.createFrontend(frontendPayload);

    if (apply) {
      await this.haproxy.reconfigure();
    }

    this.emit('haproxy.frontend.created', {
      uuid: result.uuid,
      name: frontendPayload.name,
      applied: apply,
    });

    return {
      success: true,
      uuid: result.uuid,
      applied: apply,
      message: apply
        ? 'HAProxy frontend created and service reconfigured'
        : 'HAProxy frontend created (reconfigure deferred)',
    };
  }

  private async deleteFrontend(params: { uuid: string; apply?: boolean }): Promise<any> {
    const { uuid, apply = true } = params;
    const success = await this.haproxy.deleteFrontend(uuid);

    if (apply) {
      await this.haproxy.reconfigure();
    }

    this.emit('haproxy.frontend.deleted', { uuid, applied: apply });

    return {
      success,
      uuid,
      applied: apply,
      message: apply
        ? 'HAProxy frontend deleted and service reconfigured'
        : 'HAProxy frontend deleted (reconfigure deferred)',
    };
  }

  private async createACL(params: {
    frontend: string;
    name: string;
    expression: ACLExpressionType;
    value: string;
    negate?: boolean;
    apply?: boolean;
  }): Promise<any> {
    const { frontend, apply = true, ...aclData } = params;

    const result = await this.haproxy.addACLToFrontend(frontend, {
      name: aclData.name,
      expression: aclData.expression,
      value: aclData.value,
      negate: aclData.negate || false,
      enabled: true,
    });

    if (apply) {
      await this.haproxy.reconfigure();
    }

    this.emit('haproxy.acl.created', {
      uuid: result.uuid,
      frontend,
      name: aclData.name,
      applied: apply,
    });

    return {
      success: true,
      uuid: result.uuid,
      frontend,
      applied: apply,
      message: apply
        ? 'HAProxy ACL created and service reconfigured'
        : 'HAProxy ACL created (reconfigure deferred)',
    };
  }

  private async createAction(params: {
    frontend: string;
    type: ActionType;
    backend?: string;
    aclNames?: string[];
    condition?: string;
    operator?: 'if' | 'unless';
    value?: string;
    apply?: boolean;
  }): Promise<any> {
    const { frontend, apply = true, ...actionData } = params;

    const result = await this.haproxy.addActionToFrontend(frontend, {
      type: actionData.type,
      backend: actionData.backend,
      aclNames: actionData.aclNames,
      condition: actionData.condition,
      operator: actionData.operator || 'if',
      value: actionData.value,
      enabled: true,
    });

    if (apply) {
      await this.haproxy.reconfigure();
    }

    this.emit('haproxy.action.created', {
      uuid: result.uuid,
      frontend,
      type: actionData.type,
      applied: apply,
    });

    return {
      success: true,
      uuid: result.uuid,
      frontend,
      applied: apply,
      message: apply
        ? 'HAProxy action created and service reconfigured'
        : 'HAProxy action created (reconfigure deferred)',
    };
  }

  private async listCertificates(): Promise<any> {
    const certs = await this.haproxy.listCertificates();
    return { certificates: certs, count: certs.length };
  }

  private async createCertificate(params: {
    name: string;
    type: 'selfsigned' | 'import';
    cn?: string;
    san?: string[];
    certificate?: string;
    key?: string;
    ca?: string;
  }): Promise<any> {
    const certPayload: Omit<HAProxyCertificate, 'uuid'> = {
      name: params.name,
      type: params.type,
      cn: params.cn,
      san: params.san,
      certificate: params.certificate,
      key: params.key,
      ca: params.ca,
    };

    const result = await this.haproxy.createCertificate(certPayload);

    this.emit('haproxy.certificate.created', {
      uuid: result.uuid,
      name: params.name,
      type: params.type,
    });

    return {
      success: true,
      uuid: result.uuid,
      message: `Certificate ${params.name} created successfully`,
    };
  }
}

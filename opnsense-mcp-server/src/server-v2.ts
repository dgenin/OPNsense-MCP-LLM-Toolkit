#!/usr/bin/env node
/**
 * OPNsense MCP Server v2.0
 *
 * Modular plugin-based architecture with dual transport (stdio & SSE) support
 * and real-time SSE event streaming
 */

import { readFile, access } from 'fs/promises';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { EventBus } from './core/event-bus/bus.js';
import { PluginRegistry } from './core/plugin-system/registry.js';
import { PluginLoader } from './core/plugin-system/loader.js';
import { MCPServerCore } from './core/mcp/server.js';
import { SSETransportServer } from './transports/SSETransportServer.js';
import { SSEServer } from './core/sse/server.js';
import { OPNSenseAPIClient } from './api/client.js';
import { SSHExecutor } from './resources/ssh/executor.js';
import { MCPCacheManager } from './cache/manager.js';
import { ResourceStateStore } from './state/store.js';
import { Logger, LogLevel } from './utils/logger.js';
import type { PluginContext } from './core/types/plugin.js';

/**
 * Server configuration
 */
export interface ServerConfig {
  server: {
    host: string;
    port: number;
    transport: 'sse' | 'stdio';
  };
  opnsense: {
    host: string;
    apiKey: string;
    apiSecret: string;
    verifySsl: boolean;
    timeout?: number;
  };
  ssh?: {
    enabled: boolean;
    host: string;
    port: number;
    username: string;
    password?: string;
    privateKey?: string;
    maxConnections?: number;
    connectionTimeout?: number;
  };
  plugins: {
    autoLoad: boolean;
    directory: string;
    enabled?: string[];
    disabled?: string[];
    configs?: Record<string, any>;
  };
  events?: {
    enabled: boolean;
    retention: number | string;
    maxEvents?: number;
    maxListeners?: number;
    batchSize?: number;
    batchTimeout?: number;
  };
  sse?: {
    enabled: boolean;
    cors?: any;
    heartbeatInterval?: number;
  };
  cache?: {
    enabled?: boolean;
    ttl?: number;
    type?: string;
    redis?: Record<string, any>;
  };
  logging?: {
    level?: string;
  };
}

/**
 * Recursively expand environment variable references in config objects.
 * Handles ${VAR} and ${VAR:-default} patterns.
 */
export function expandEnvVars(value: any): any {
  if (typeof value === 'string') {
    return value.replace(/\${([^}]+)}/g, (_, expr) => {
      const separatorIdx = expr.indexOf(':-');
      if (separatorIdx !== -1) {
        const varName = expr.slice(0, separatorIdx);
        const defaultValue = expr.slice(separatorIdx + 2);
        return process.env[varName] !== undefined ? process.env[varName]! : defaultValue;
      }
      return process.env[expr] !== undefined ? process.env[expr]! : '';
    });
  } else if (Array.isArray(value)) {
    return value.map(expandEnvVars);
  } else if (value !== null && typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      result[k] = expandEnvVars(v);
    }
    return result;
  }
  return value;
}

/**
 * Load server configuration from file or environment variables
 */
export async function loadConfiguration(configPath?: string): Promise<ServerConfig> {
  let loadedConfig: any = null;

  let defaultPluginsDir: string;
  try {
    defaultPluginsDir = fileURLToPath(new URL('./plugins', import.meta.url));
  } catch {
    defaultPluginsDir = import.meta.url.endsWith('.js') ? './dist/plugins' : './src/plugins';
  }

  const candidatePaths: string[] = [];
  if (configPath) {
    candidatePaths.push(resolve(configPath));
  }
  if (process.env.MCP_CONFIG_PATH) {
    candidatePaths.push(resolve(process.env.MCP_CONFIG_PATH));
  }
  candidatePaths.push(resolve(process.cwd(), 'config/opnsense-mcp.json'));
  candidatePaths.push(resolve(process.cwd(), 'opnsense-mcp.json'));
  try {
    candidatePaths.push(fileURLToPath(new URL('../config/opnsense-mcp.json', import.meta.url)));
  } catch {
    // Ignore URL resolution error
  }

  for (const p of candidatePaths) {
    try {
      await access(p);
      const raw = await readFile(p, 'utf-8');
      loadedConfig = JSON.parse(raw);
      break;
    } catch {
      // Continue to next candidate
    }
  }

  let config: ServerConfig;
  if (loadedConfig) {
    config = expandEnvVars(loadedConfig) as ServerConfig;
    if (process.env.PLUGINS_DISABLED) {
      const envDisabled = process.env.PLUGINS_DISABLED.split(',').map((s) => s.trim());
      config.plugins.disabled = [...(config.plugins.disabled || []), ...envDisabled];
    }
    if (process.env.PLUGINS_ENABLED) {
      const envEnabled = process.env.PLUGINS_ENABLED.split(',').map((s) => s.trim());
      config.plugins.enabled = envEnabled;
    }
    if (config.plugins?.directory) {
      try {
        await access(resolve(config.plugins.directory));
      } catch {
        // If configured directory is not found, fallback to package plugins dir if it exists
        try {
          await access(defaultPluginsDir);
          config.plugins.directory = defaultPluginsDir;
        } catch {
          // Keep configured
        }
      }
    }
  } else {
    // Default fallback constructed from process.env
    config = {
      server: {
        host: process.env.SERVER_HOST || process.env.MCP_SSE_HOST || '0.0.0.0',
        port: parseInt(process.env.SERVER_PORT || process.env.MCP_SSE_PORT || '3000', 10),
        transport: ((process.env.TRANSPORT || process.env.MCP_TRANSPORT || 'stdio').toLowerCase() as 'sse' | 'stdio'),
      },
      opnsense: {
        host: process.env.OPNSENSE_HOST || '',
        apiKey: process.env.OPNSENSE_API_KEY || '',
        apiSecret: process.env.OPNSENSE_API_SECRET || '',
        verifySsl: process.env.OPNSENSE_VERIFY_SSL === 'true',
        timeout: parseInt(process.env.OPNSENSE_TIMEOUT || '30000', 10),
      },
      ssh: {
        enabled: process.env.SSH_ENABLED === 'true',
        host: process.env.SSH_HOST || process.env.OPNSENSE_HOST || '',
        port: parseInt(process.env.SSH_PORT || '22', 10),
        username: process.env.SSH_USER || process.env.OPNSENSE_SSH_USER || '',
        password: process.env.SSH_PASSWORD || process.env.OPNSENSE_SSH_PASSWORD,
        privateKey: process.env.SSH_PRIVATE_KEY || process.env.OPNSENSE_SSH_KEY_PATH,
      },
      plugins: {
        autoLoad: true,
        directory: process.env.PLUGINS_DIRECTORY || defaultPluginsDir,
        enabled: process.env.PLUGINS_ENABLED
          ? process.env.PLUGINS_ENABLED.split(',').map((s) => s.trim())
          : undefined,
        disabled: process.env.PLUGINS_DISABLED
          ? process.env.PLUGINS_DISABLED.split(',').map((s) => s.trim())
          : undefined,
      },
      events: {
        enabled: true,
        retention: 24 * 60 * 60 * 1000,
      },
      sse: {
        enabled: true,
        heartbeatInterval: 30000,
      },
      logging: {
        level: process.env.LOG_LEVEL || 'info',
      },
    };
  }

  // CLI argument overrides
  const args = process.argv.slice(2);
  const transportIdx = args.indexOf('--transport');
  if (transportIdx !== -1 && args[transportIdx + 1]) {
    const t = args[transportIdx + 1].toLowerCase();
    if (t === 'stdio' || t === 'sse') {
      config.server.transport = t;
    }
  } else if (process.env.TRANSPORT || process.env.MCP_TRANSPORT) {
    const t = (process.env.TRANSPORT || process.env.MCP_TRANSPORT)!.toLowerCase();
    if (t === 'stdio' || t === 'sse') {
      config.server.transport = t;
    }
  }

  const portIdx = args.indexOf('--port');
  if (portIdx !== -1 && args[portIdx + 1]) {
    config.server.port = parseInt(args[portIdx + 1], 10);
  }

  const hostIdx = args.indexOf('--host');
  if (hostIdx !== -1 && args[hostIdx + 1]) {
    config.server.host = args[hostIdx + 1];
  }

  return config;
}

/**
 * Main server class
 */
export class OPNsenseMCPServerV2 {
  private config: ServerConfig;
  private logger: Logger;
  private eventBus: EventBus;
  private registry: PluginRegistry;
  private loader: PluginLoader;
  private mcpCore!: MCPServerCore;
  private stdioTransport?: StdioServerTransport;
  private sseTransportServer?: SSETransportServer;
  private sseServer?: SSEServer;
  private apiClient!: OPNSenseAPIClient;
  private sshExecutor?: SSHExecutor;
  private cache!: MCPCacheManager;
  private state!: ResourceStateStore;
  private healthCheckTimer?: NodeJS.Timeout;
  private isStopped: boolean = false;
  private lastUnhealthyCount: number = -1;

  constructor(config: ServerConfig) {
    this.config = config;
    const logLevel =
      config.logging?.level === 'debug'
        ? LogLevel.DEBUG
        : config.logging?.level === 'warn'
        ? LogLevel.WARN
        : config.logging?.level === 'error'
        ? LogLevel.ERROR
        : LogLevel.INFO;

    // Use stderr for logging to prevent stdout JSON-RPC corruption in stdio transport mode
    this.logger = new Logger({ level: logLevel, output: 'stderr' });

    // Normalize events retention if given as string (e.g. '24h')
    const retentionMs =
      typeof config.events?.retention === 'string'
        ? 24 * 60 * 60 * 1000
        : config.events?.retention || 24 * 60 * 60 * 1000;

    this.eventBus = new EventBus({
      ...config.events,
      retention: retentionMs,
    });

    this.registry = new PluginRegistry(this.logger);
    this.loader = new PluginLoader(this.registry, this.logger, {
      pluginsDirectory: config.plugins.directory,
      autoLoad: config.plugins.autoLoad,
      enabled: config.plugins.enabled,
      disabled: config.plugins.disabled,
      configs: config.plugins.configs,
    });
  }

  /**
   * Initialize server, core services, plugins, and MCP bridge
   */
  async initialize(): Promise<void> {
    this.logger.info('Initializing OPNsense MCP Server v2.0');

    // Initialize core services
    await this.initializeServices();

    // Load plugins
    if (this.config.plugins.autoLoad) {
      await this.loadPlugins();
    }

    // Initialize MCP Server Core bridge
    this.mcpCore = new MCPServerCore(this.registry, {
      name: 'opnsense-mcp',
      version: '2.0.0',
      eventBus: this.eventBus,
    });

    // Initialize SSE Server & transport if transport === 'sse'
    if (this.config.server.transport === 'sse') {
      this.initializeSSE();
    }

    this.logger.info('Server initialization complete');
  }

  /**
   * Initialize core services
   */
  private async initializeServices(): Promise<void> {
    this.logger.info('Initializing core services');

    // Initialize API client
    this.apiClient = new OPNSenseAPIClient({
      host: this.config.opnsense.host || 'http://localhost',
      apiKey: this.config.opnsense.apiKey || '',
      apiSecret: this.config.opnsense.apiSecret || '',
      verifySsl: this.config.opnsense.verifySsl,
      timeout: this.config.opnsense.timeout,
    });

    // Initialize SSH executor if enabled
    if (this.config.ssh?.enabled) {
      this.sshExecutor = new SSHExecutor({
        host: this.config.ssh.host,
        port: this.config.ssh.port,
        username: this.config.ssh.username,
        password: this.config.ssh.password,
        privateKey: this.config.ssh.privateKey,
      });
    }

    // Initialize cache
    this.cache = new MCPCacheManager(this.apiClient);

    // Initialize state store
    this.state = new ResourceStateStore();

    this.logger.info('Core services initialized');
  }

  /**
   * Load plugins from disk
   */
  private async loadPlugins(): Promise<void> {
    this.logger.info('Loading plugins');

    const plugins = await this.loader.loadAll();
    this.logger.info(`Loaded ${plugins.length} plugins`);

    // Create plugin context
    const context: PluginContext = {
      apiClient: this.apiClient,
      sshExecutor: this.sshExecutor!,
      eventBus: this.eventBus,
      cache: this.cache,
      state: this.state,
      logger: this.logger,
      config: {},
      getPlugin: (id: string) => this.registry.get(id),
    };

    // Initialize all plugins
    await this.registry.initializeAll(context);
    this.logger.info('All plugins initialized');
  }

  /**
   * Initialize SSE transport server and optional event streaming dashboard
   */
  private initializeSSE(): void {
    this.logger.info('Initializing SSE transport and services');

    // Initialize optional SSEServer for event streaming dashboard / API
    if (this.config.sse?.enabled) {
      this.sseServer = new SSEServer(
        {
          host: this.config.server.host,
          port: this.config.server.port,
          cors: this.config.sse?.cors,
          heartbeatInterval: this.config.sse?.heartbeatInterval,
        },
        this.eventBus,
        this.registry,
        this.logger
      );
    }

    // Initialize SSETransportServer for MCP protocol connections
    const fallbackHandler = this.sseServer
      ? (req: any, res: any) => this.sseServer!.getApp()(req, res)
      : undefined;

    this.sseTransportServer = new SSETransportServer(
      {
        host: this.config.server.host,
        port: this.config.server.port,
        corsOrigin: this.config.sse?.cors?.origin
          ? (Array.isArray(this.config.sse.cors.origin)
              ? this.config.sse.cors.origin.join(',')
              : this.config.sse.cors.origin)
          : '*',
      },
      fallbackHandler
    );

    // Set up multi-session connection handling
    this.sseTransportServer.onConnection(async (transport) => {
      this.logger.info('New MCP SSE client connection initiated');
      const sessionServer = this.mcpCore.createServer();
      await sessionServer.connect(transport);
      this.logger.info('MCP SSE client connected and bound to isolated Server instance');
      return sessionServer;
    });
  }

  /**
   * Start server and connect transports
   */
  async start(): Promise<void> {
    this.logger.info('Starting OPNsense MCP Server v2.0');

    // Start all initialized plugins
    await this.registry.startAll();

    // Connect transport
    if (this.config.server.transport === 'stdio') {
      this.stdioTransport = new StdioServerTransport();
      this.stdioTransport.onclose = () => {
        this.stdioTransport = undefined;
        this.stop().finally(() => process.exit(0));
      };
      process.stdin.on('close', () => {
        this.stdioTransport = undefined;
        this.stop().finally(() => process.exit(0));
      });
      await this.mcpCore.connect(this.stdioTransport);
      this.logger.info('OPNsense MCP server connected via stdio transport');
    } else if (this.config.server.transport === 'sse') {
      if (this.sseTransportServer) {
        await this.sseTransportServer.start();
        if (this.sseServer) {
          this.sseServer.getStreamManager().start();
        }
      }
    }

    // Start health check timer
    this.startHealthCheck();

    this.logger.info('Server started successfully');
    this.logServerInfo();
  }

  /**
   * Stop server gracefully
   */
  async stop(): Promise<void> {
    if (this.isStopped) return;
    this.isStopped = true;
    this.logger.info('Stopping OPNsense MCP Server v2.0');

    // Stop health check timer
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = undefined;
    }

    // Stop SSE transport server
    if (this.sseTransportServer) {
      await this.sseTransportServer.stop();
      this.sseTransportServer = undefined;
    }

    // Stop SSEServer stream manager
    if (this.sseServer) {
      this.sseServer.getStreamManager().stop();
    }

    // Close primary MCP Server Core
    if (this.mcpCore) {
      try {
        await this.mcpCore.close();
      } catch {
        // Ignore transport closure errors if already closing
      }
    }

    // Stop all plugins
    await this.registry.stopAll();

    // Shutdown event bus
    await this.eventBus.shutdown();

    this.logger.info('Server stopped');
  }

  /**
   * Start periodic health check timer
   */
  private startHealthCheck(): void {
    this.healthCheckTimer = setInterval(async () => {
      const health = await this.registry.healthCheckAll();
      const unhealthy = Array.from(health.entries()).filter(
        ([, status]) => !status.healthy
      );
      if (unhealthy.length > 0) {
        if (unhealthy.length !== this.lastUnhealthyCount) {
          this.lastUnhealthyCount = unhealthy.length;
          const names = unhealthy.map(([id]) => id).join(', ');
          this.logger.warn(
            `${unhealthy.length} optional/unhealthy plugin(s): [${names}]. Set PLUGINS_DISABLED to disable uninstalled services.`
          );
        } else {
          this.logger.debug(`${unhealthy.length} unhealthy plugins:`, unhealthy);
        }
      } else {
        this.lastUnhealthyCount = 0;
      }
    }, 60000);
    this.healthCheckTimer.unref();
  }

  /**
   * Log server runtime details
   */
  private logServerInfo(): void {
    const stats = this.registry.getStats();

    this.logger.info(
      '\n' +
        [
          '='.repeat(60),
          '  OPNsense MCP Server v2.0 - Ready',
          '='.repeat(60),
          `  Transport:         ${this.config.server.transport}`,
          `  Plugins Loaded:    ${stats.total}`,
          `  Running Plugins:   ${stats.byState.running || 0}`,
          `  Categories:        ${Object.keys(stats.byCategory).length}`,
          '',
          this.sseTransportServer
            ? `  SSE MCP Server:    http://${this.config.server.host}:${this.config.server.port}`
            : '',
          this.sseTransportServer
            ? `  SSE Endpoint:      http://${this.config.server.host}:${this.config.server.port}/sse`
            : '',
          this.sseTransportServer
            ? `  Messages Endpoint: http://${this.config.server.host}:${this.config.server.port}/messages`
            : '',
          this.sseServer
            ? `  Event Stream:      http://${this.config.server.host}:${this.config.server.port}/sse/events`
            : '',
          this.sseServer
            ? `  API Docs:          http://${this.config.server.host}:${this.config.server.port}/api/plugins`
            : '',
          '='.repeat(60),
        ]
          .filter(Boolean)
          .join('\n')
    );
  }

  /**
   * Get server statistics
   */
  getStats(): any {
    return {
      plugins: this.registry.getStats(),
      events: this.eventBus.getStats(),
      uptime: process.uptime(),
    };
  }

  getRegistry(): PluginRegistry {
    return this.registry;
  }

  getMCPCore(): MCPServerCore {
    return this.mcpCore;
  }

  getSSETransportServer(): SSETransportServer | undefined {
    return this.sseTransportServer;
  }
}

/**
 * Factory to create and initialize an OPNsenseMCPServerV2 instance
 */
export async function createServer(configPath?: string): Promise<OPNsenseMCPServerV2> {
  const config = await loadConfiguration(configPath);
  const server = new OPNsenseMCPServerV2(config);
  await server.initialize();
  return server;
}

/**
 * Check if current module is the entry point
 */
const isDirectExecution = (): boolean => {
  if (typeof process === 'undefined' || !process.argv[1]) return false;
  const scriptPath = process.argv[1];
  try {
    const thisFile = fileURLToPath(import.meta.url);
    if (scriptPath === thisFile) return true;
  } catch {
    // Ignore resolution error
  }
  return (
    scriptPath.endsWith('/server-v2.ts') ||
    scriptPath.endsWith('/server-v2.js') ||
    scriptPath.endsWith('/opnsense-mcp-server') ||
    scriptPath.endsWith('/index.ts') ||
    scriptPath.endsWith('/index.js')
  );
};

/**
 * Main execution entry point
 */
if (isDirectExecution()) {
  (async () => {
    try {
      const server = await createServer();
      await server.start();

      let isShuttingDown = false;
      const shutdown = async (signal: string) => {
        if (isShuttingDown) return;
        isShuttingDown = true;
        console.error(`\nReceived ${signal}, shutting down gracefully...`);
        await server.stop();
        process.exit(0);
      };

      process.on('SIGINT', () => shutdown('SIGINT'));
      process.on('SIGTERM', () => shutdown('SIGTERM'));
    } catch (error) {
      console.error('Failed to start server:', error);
      process.exit(1);
    }
  })();
}

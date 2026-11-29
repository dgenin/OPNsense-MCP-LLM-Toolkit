/**
 * MCP Server Core
 *
 * Integrates @modelcontextprotocol/sdk with the modular PluginRegistry.
 * Bridges tools, resources, and prompts from loaded plugins to MCP clients
 * across stdio and sse transports.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js';
import type { PluginRegistry } from '../plugin-system/registry.js';
import type { EventBus } from '../event-bus/bus.js';
import { EventSeverity } from '../types/events.js';

/**
 * Options for configuring MCPServerCore
 */
export interface MCPServerCoreOptions {
  name?: string;
  version?: string;
  eventBus?: EventBus;
  capabilities?: {
    tools?: Record<string, any>;
    resources?: Record<string, any>;
    prompts?: Record<string, any>;
    [key: string]: any;
  };
}

/**
 * Known client-induced prefix namespaces that must be stripped
 * when looking up canonical tool names in the registry.
 * Ordered by length descending so longer prefixes match first.
 */
const TOOL_PREFIXES: string[] = [
  'mcp__opnsense_mcp_server__',
  'mcp__opnsense_mcp_server_',
  'opnsense_mcp_server_',
  'opnsense_',
  'mcp__',
];

/**
 * Normalizes tool name by stripping client-induced prefixes.
 */
export function normalizeToolName(name: string): string {
  for (const prefix of TOOL_PREFIXES) {
    if (name.startsWith(prefix)) {
      return name.slice(prefix.length);
    }
  }
  return name;
}

/**
 * Unwraps nested positional dictionary wrapping from LLM client tool arguments.
 * Handles patterns such as:
 * - args['0']
 * - args.args[0]
 * - args.input
 * - args.params
 */
export function unwrapToolArguments(rawArgs: any): Record<string, any> {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return rawArgs || {};
  }
  let args = { ...rawArgs };

  if (args['0'] && typeof args['0'] === 'object' && !Array.isArray(args['0'])) {
    const { '0': pos0, ...rest } = args;
    args = { ...pos0, ...rest };
  }
  if (
    Array.isArray(args.args) &&
    args.args.length > 0 &&
    typeof args.args[0] === 'object' &&
    !Array.isArray(args.args[0])
  ) {
    const { args: innerArgs, ...rest } = args;
    args = { ...innerArgs[0], ...rest };
  }
  if (args.input && typeof args.input === 'object' && !Array.isArray(args.input)) {
    const { input, ...rest } = args;
    args = { ...input, ...rest };
  }
  if (args.params && typeof args.params === 'object' && !Array.isArray(args.params)) {
    const { params, ...rest } = args;
    args = { ...params, ...rest };
  }

  return args;
}

/**
 * Core MCP Server class wrapping @modelcontextprotocol/sdk Server
 */
export class MCPServerCore {
  private registry: PluginRegistry;
  private options: MCPServerCoreOptions;
  private server: Server;

  constructor(registry: PluginRegistry, options: MCPServerCoreOptions = {}) {
    this.registry = registry;
    this.options = {
      name: options.name || 'opnsense-mcp',
      version: options.version || '2.0.0',
      eventBus: options.eventBus,
      capabilities: options.capabilities || {
        tools: {},
        resources: {},
        prompts: {},
      },
    };

    this.server = this.createServer();
  }

  /**
   * Instantiates and configures a new Server instance with capabilities
   * and request handlers bound to the registry.
   */
  createServer(): Server {
    const server = new Server(
      {
        name: this.options.name || 'opnsense-mcp',
        version: this.options.version || '2.0.0',
      },
      {
        capabilities: this.options.capabilities || {
          tools: {},
          resources: {},
          prompts: {},
        },
      }
    );

    this.setupHandlers(server);
    return server;
  }

  /**
   * Configures MCP request handlers for tools, resources, and prompts
   */
  private setupHandlers(server: Server): void {
    // 1. ListTools Request Handler
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const pluginTools = this.registry.getAllTools();
      return {
        tools: pluginTools.map(t => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      };
    });

    // 2. CallTool Request Handler
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const rawName = request.params.name;
      const normalizedName = normalizeToolName(rawName);
      const args = unwrapToolArguments(request.params.arguments);

      const toolEntry = this.registry.getTool(normalizedName);
      if (!toolEntry) {
        throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${rawName}`);
      }

      const startTime = Date.now();
      try {
        const result = await toolEntry.tool.handler(args);
        this.options.eventBus?.createEvent(
          'mcp.tool.called' as any,
          toolEntry.plugin.metadata.id,
          { tool: normalizedName, durationMs: Date.now() - startTime },
          EventSeverity.INFO,
          'mcp'
        );
        if (result && typeof result === 'object' && Array.isArray(result.content)) {
          return result;
        }
        return {
          content: [
            {
              type: 'text',
              text:
                typeof result === 'string'
                  ? result
                  : JSON.stringify(result, null, 2) ?? String(result),
            },
          ],
        };
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        this.options.eventBus?.createEvent(
          'mcp.tool.failed' as any,
          toolEntry.plugin.metadata.id,
          { tool: normalizedName, error: errMsg, durationMs: Date.now() - startTime },
          EventSeverity.ERROR,
          'mcp'
        );
        if (error instanceof McpError) {
          throw error;
        }
        throw new McpError(ErrorCode.InternalError, errMsg);
      }
    });

    // 3. ListResources Request Handler
    server.setRequestHandler(ListResourcesRequestSchema, async () => {
      const pluginResources = this.registry.getAllResources();
      return {
        resources: pluginResources.map(r => ({
          uri: r.uri,
          name: r.name,
          description: r.description,
          mimeType: r.mimeType || 'application/json',
        })),
      };
    });

    // 4. ReadResource Request Handler
    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const uri = request.params.uri;
      const resourceEntry = this.registry.getResource(uri);
      if (!resourceEntry) {
        throw new McpError(ErrorCode.InvalidRequest, `Unknown resource: ${uri}`);
      }

      try {
        const content = await resourceEntry.resource.handler();
        return {
          contents: [
            {
              uri,
              mimeType: resourceEntry.resource.mimeType || 'application/json',
              text:
                typeof content === 'string'
                  ? content
                  : JSON.stringify(content, null, 2) ?? String(content),
            },
          ],
        };
      } catch (error) {
        if (error instanceof McpError) {
          throw error;
        }
        throw new McpError(
          ErrorCode.InternalError,
          error instanceof Error ? error.message : String(error)
        );
      }
    });

    // 5. ListPrompts Request Handler
    server.setRequestHandler(ListPromptsRequestSchema, async () => {
      const pluginPrompts = this.registry.getAllPrompts();
      return {
        prompts: pluginPrompts.map(p => ({
          name: p.name,
          description: p.description,
          arguments: p.arguments,
        })),
      };
    });

    // 6. GetPrompt Request Handler
    server.setRequestHandler(GetPromptRequestSchema, async (request) => {
      const name = request.params.name;
      const args = (request.params.arguments as Record<string, string>) || {};
      const promptEntry = this.registry.getPrompt(name);
      if (!promptEntry) {
        throw new McpError(ErrorCode.MethodNotFound, `Unknown prompt: ${name}`);
      }

      try {
        const result = await promptEntry.prompt.handler(args);
        return result;
      } catch (error) {
        if (error instanceof McpError) {
          throw error;
        }
        throw new McpError(
          ErrorCode.InternalError,
          error instanceof Error ? error.message : String(error)
        );
      }
    });
  }

  /**
   * Connect primary server to an MCP transport
   */
  async connect(transport: Transport): Promise<void> {
    await this.server.connect(transport);
  }

  /**
   * Get the primary Server instance
   */
  getServer(): Server {
    return this.server;
  }

  /**
   * Close the primary Server
   */
  async close(): Promise<void> {
    await this.server.close();
  }
}

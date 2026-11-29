import { describe, it, expect, beforeEach } from 'vitest';
import { PluginRegistry } from '../../src/core/plugin-system/registry.js';
import { BasePlugin } from '../../src/core/plugin-system/base-plugin.js';
import {
  MCPServerCore,
  normalizeToolName,
  unwrapToolArguments,
} from '../../src/core/mcp/server.js';
import {
  PluginCategory,
  PluginState,
  type MCPTool,
  type MCPResource,
  type MCPPrompt,
  type PluginMetadata,
} from '../../src/core/types/plugin.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js';

class MockTestPlugin extends BasePlugin {
  readonly metadata: PluginMetadata;
  private tools: MCPTool[];
  private resources: MCPResource[];
  private prompts: MCPPrompt[];

  constructor(
    id: string,
    options: {
      tools?: MCPTool[];
      resources?: MCPResource[];
      prompts?: MCPPrompt[];
    } = {}
  ) {
    super();
    this.metadata = {
      id,
      name: `Mock Test Plugin ${id}`,
      version: '1.0.0',
      description: 'Test plugin',
      category: PluginCategory.CORE,
      author: 'Test',
      enabled: true,
    };
    this.tools = options.tools || [];
    this.resources = options.resources || [];
    this.prompts = options.prompts || [];
    (this as any)._state = PluginState.RUNNING;
  }

  getTools(): MCPTool[] {
    return this.tools;
  }

  getResources(): MCPResource[] {
    return this.resources;
  }

  getPrompts(): MCPPrompt[] {
    return this.prompts;
  }

  getDependencies(): string[] {
    return [];
  }
}

describe('MCPServerCore Protocol Bridge', () => {
  let registry: PluginRegistry;
  let logger: Logger;
  let mcpCore: MCPServerCore;

  beforeEach(() => {
    logger = new Logger({ level: LogLevel.ERROR, output: 'stderr' });
    registry = new PluginRegistry(logger);
  });

  describe('Utility Functions', () => {
    it('normalizes tool names by stripping client prefixes in correct priority order', () => {
      expect(normalizeToolName('mcp__opnsense_mcp_server__firewall_list_rules')).toBe(
        'firewall_list_rules'
      );
      expect(normalizeToolName('mcp__opnsense_mcp_server_firewall_list_rules')).toBe(
        'firewall_list_rules'
      );
      expect(normalizeToolName('opnsense_mcp_server_firewall_list_rules')).toBe(
        'firewall_list_rules'
      );
      expect(normalizeToolName('opnsense_firewall_list_rules')).toBe(
        'firewall_list_rules'
      );
      expect(normalizeToolName('mcp__firewall_list_rules')).toBe(
        'firewall_list_rules'
      );
      // Canonical name remains unchanged
      expect(normalizeToolName('firewall_list_rules')).toBe('firewall_list_rules');
    });

    it('unwraps various LLM positional dict wrapping styles', () => {
      // 1. Positional dictionary '0'
      const wrapped0 = { '0': { interface: 'wan', enabled: true } };
      expect(unwrapToolArguments(wrapped0)).toEqual({ interface: 'wan', enabled: true });

      // 2. Positional array args.args[0]
      const wrappedArgs = { args: [{ interface: 'lan', enabled: false }] };
      expect(unwrapToolArguments(wrappedArgs)).toEqual({ interface: 'lan', enabled: false });

      // 3. args.input
      const wrappedInput = { input: { target: '10.0.0.1' } };
      expect(unwrapToolArguments(wrappedInput)).toEqual({ target: '10.0.0.1' });

      // 4. args.params
      const wrappedParams = { params: { uuid: 'abc-123' } };
      expect(unwrapToolArguments(wrappedParams)).toEqual({ uuid: 'abc-123' });

      // 5. Standard unwrapped arguments
      const cleanArgs = { name: 'DMZ_VIP', address: '10.0.6.1' };
      expect(unwrapToolArguments(cleanArgs)).toEqual({ name: 'DMZ_VIP', address: '10.0.6.1' });

      // 6. Null or undefined
      expect(unwrapToolArguments(null)).toEqual({});
      expect(unwrapToolArguments(undefined)).toEqual({});
    });
  });

  describe('Tool Registration & Dispatching', () => {
    it('lists only canonical tool names without 4 prefix aliases', async () => {
      const tool1: MCPTool = {
        name: 'firewall_list_rules',
        description: 'List firewall rules',
        inputSchema: { type: 'object', properties: { interface: { type: 'string' } } },
        handler: async () => [],
      };
      const tool2: MCPTool = {
        name: 'network_get_interfaces',
        description: 'Get network interfaces',
        inputSchema: { type: 'object' },
        handler: async () => [],
      };

      const plugin = new MockTestPlugin('core-net', { tools: [tool1, tool2] });
      registry.register(plugin, {});
      registry.getEntry('core-net')!.state = PluginState.RUNNING;

      mcpCore = new MCPServerCore(registry);
      const server = mcpCore.getServer();

      // Retrieve registered handler for ListToolsRequestSchema
      const handler = (server as any)._requestHandlers.get(
        ListToolsRequestSchema.shape.method.value
      );
      expect(handler).toBeDefined();

      const result = await handler({
        method: 'tools/list',
        params: {},
      });

      expect(result.tools.length).toBe(2);
      expect(result.tools.map((t: any) => t.name)).toEqual([
        'firewall_list_rules',
        'network_get_interfaces',
      ]);

      // Anti-pattern check: NO duplicate aliases
      const allNames = result.tools.map((t: any) => t.name);
      expect(allNames.some((n: string) => n.startsWith('opnsense_'))).toBe(false);
      expect(allNames.some((n: string) => n.startsWith('mcp__'))).toBe(false);
    });

    it('dispatches tool calls with prefix stripping and unwraps arguments', async () => {
      let receivedArgs: any = null;
      const tool: MCPTool = {
        name: 'firewall_add_rule',
        description: 'Add firewall rule',
        inputSchema: { type: 'object', properties: { interface: { type: 'string' } } },
        handler: async (args) => {
          receivedArgs = args;
          return { uuid: 'new-rule-uuid', result: 'saved' };
        },
      };

      const plugin = new MockTestPlugin('fw-plugin', { tools: [tool] });
      registry.register(plugin, {});
      registry.getEntry('fw-plugin')!.state = PluginState.RUNNING;

      mcpCore = new MCPServerCore(registry);
      const server = mcpCore.getServer();
      const handler = (server as any)._requestHandlers.get(
        CallToolRequestSchema.shape.method.value
      );

      // Call tool using client prefix namespace and nested positional dict
      const response = await handler({
        method: 'tools/call',
        params: {
          name: 'mcp__opnsense_mcp_server__firewall_add_rule',
          arguments: {
            '0': {
              interface: 'lan',
              action: 'pass',
            },
          },
        },
      });

      expect(receivedArgs).toEqual({ interface: 'lan', action: 'pass' });
      expect(response.content).toBeDefined();
      expect(response.content[0].type).toBe('text');
      const parsed = JSON.parse(response.content[0].text);
      expect(parsed).toEqual({ uuid: 'new-rule-uuid', result: 'saved' });
    });

    it('throws MethodNotFound error when calling an unregistered tool', async () => {
      mcpCore = new MCPServerCore(registry);
      const server = mcpCore.getServer();
      const handler = (server as any)._requestHandlers.get(
        CallToolRequestSchema.shape.method.value
      );

      await expect(
        handler({
          method: 'tools/call',
          params: {
            name: 'unknown_tool',
            arguments: {},
          },
        })
      ).rejects.toThrow(McpError);
    });

    it('wraps string responses properly in standard MCP content block', async () => {
      const tool: MCPTool = {
        name: 'simple_ping',
        description: 'Ping',
        inputSchema: { type: 'object' },
        handler: async () => 'pong',
      };

      const plugin = new MockTestPlugin('ping-plugin', { tools: [tool] });
      registry.register(plugin, {});
      registry.getEntry('ping-plugin')!.state = PluginState.RUNNING;

      mcpCore = new MCPServerCore(registry);
      const server = mcpCore.getServer();
      const handler = (server as any)._requestHandlers.get(
        CallToolRequestSchema.shape.method.value
      );

      const response = await handler({
        method: 'tools/call',
        params: {
          name: 'simple_ping',
          arguments: {},
        },
      });

      expect(response).toEqual({
        content: [{ type: 'text', text: 'pong' }],
      });
    });

    it('handles tool handler errors gracefully as McpError', async () => {
      const tool: MCPTool = {
        name: 'failing_tool',
        description: 'Fails',
        inputSchema: { type: 'object' },
        handler: async () => {
          throw new Error('Firewall backend offline');
        },
      };

      const plugin = new MockTestPlugin('failing-plugin', { tools: [tool] });
      registry.register(plugin, {});
      registry.getEntry('failing-plugin')!.state = PluginState.RUNNING;

      mcpCore = new MCPServerCore(registry);
      const server = mcpCore.getServer();
      const handler = (server as any)._requestHandlers.get(
        CallToolRequestSchema.shape.method.value
      );

      await expect(
        handler({
          method: 'tools/call',
          params: {
            name: 'failing_tool',
            arguments: {},
          },
        })
      ).rejects.toSatisfy((err: any) => {
        return (
          err instanceof McpError &&
          err.code === ErrorCode.InternalError &&
          err.message.includes('Firewall backend offline')
        );
      });
    });
  });

  describe('Resources & Prompts Protocol Handlers', () => {
    it('handles list and read resources correctly', async () => {
      const resource: MCPResource = {
        uri: 'opnsense://interfaces/status',
        name: 'Interfaces Status',
        description: 'Live interface statuses',
        mimeType: 'application/json',
        handler: async () => ({ lan: 'up', wan: 'up' }),
      };

      const plugin = new MockTestPlugin('res-plugin', { resources: [resource] });
      registry.register(plugin, {});
      registry.getEntry('res-plugin')!.state = PluginState.RUNNING;

      mcpCore = new MCPServerCore(registry);
      const server = mcpCore.getServer();

      // List resources
      const listHandler = (server as any)._requestHandlers.get(
        ListResourcesRequestSchema.shape.method.value
      );
      const listRes = await listHandler({ method: 'resources/list', params: {} });
      expect(listRes.resources.length).toBe(1);
      expect(listRes.resources[0].uri).toBe('opnsense://interfaces/status');

      // Read resource
      const readHandler = (server as any)._requestHandlers.get(
        ReadResourceRequestSchema.shape.method.value
      );
      const readRes = await readHandler({
        method: 'resources/read',
        params: { uri: 'opnsense://interfaces/status' },
      });
      expect(readRes.contents.length).toBe(1);
      expect(readRes.contents[0].uri).toBe('opnsense://interfaces/status');
      expect(JSON.parse(readRes.contents[0].text)).toEqual({ lan: 'up', wan: 'up' });

      // Unknown resource
      await expect(
        readHandler({
          method: 'resources/read',
          params: { uri: 'opnsense://unknown' },
        })
      ).rejects.toThrow(McpError);
    });

    it('handles list and get prompts correctly', async () => {
      const prompt: MCPPrompt = {
        name: 'audit_firewall',
        description: 'Audit firewall rules',
        arguments: [{ name: 'severity', description: 'Minimum severity' }],
        handler: async (args) => ({
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Audit firewall rules with severity: ${args.severity || 'all'}`,
              },
            },
          ],
        }),
      };

      const plugin = new MockTestPlugin('prompt-plugin', { prompts: [prompt] });
      registry.register(plugin, {});
      registry.getEntry('prompt-plugin')!.state = PluginState.RUNNING;

      mcpCore = new MCPServerCore(registry);
      const server = mcpCore.getServer();

      // List prompts
      const listHandler = (server as any)._requestHandlers.get(
        ListPromptsRequestSchema.shape.method.value
      );
      const listRes = await listHandler({ method: 'prompts/list', params: {} });
      expect(listRes.prompts.length).toBe(1);
      expect(listRes.prompts[0].name).toBe('audit_firewall');

      // Get prompt
      const getHandler = (server as any)._requestHandlers.get(
        GetPromptRequestSchema.shape.method.value
      );
      const getRes = await getHandler({
        method: 'prompts/get',
        params: { name: 'audit_firewall', arguments: { severity: 'high' } },
      });
      expect(getRes.messages[0].content.text).toBe(
        'Audit firewall rules with severity: high'
      );

      // Unknown prompt
      await expect(
        getHandler({
          method: 'prompts/get',
          params: { name: 'unknown_prompt', arguments: {} },
        })
      ).rejects.toThrow(McpError);
    });

    it('creates isolated Server instances for multiple client sessions via createServer()', () => {
      mcpCore = new MCPServerCore(registry);
      const server1 = mcpCore.createServer();
      const server2 = mcpCore.createServer();

      expect(server1).not.toBe(server2);
      expect(server1).toBeInstanceOf(Object);
      expect(server2).toBeInstanceOf(Object);

      // Both instances must have their own distinct handler maps
      const handler1 = (server1 as any)._requestHandlers.get(
        ListToolsRequestSchema.shape.method.value
      );
      const handler2 = (server2 as any)._requestHandlers.get(
        ListToolsRequestSchema.shape.method.value
      );
      expect(handler1).toBeDefined();
      expect(handler2).toBeDefined();
    });

    it('emits mcp.tool.called and mcp.tool.failed events to eventBus', async () => {
      const eventBus = new EventBus();
      const okTool: MCPTool = {
        name: 'dhcp_list_leases',
        description: 'List leases',
        inputSchema: { type: 'object', properties: {} },
        handler: async () => ({ leases: [] }),
      };
      const failTool: MCPTool = {
        name: 'network_fail_test',
        description: 'Failing tool',
        inputSchema: { type: 'object', properties: {} },
        handler: async () => {
          throw new Error('boom');
        },
      };

      const plugin = new MockTestPlugin('events-plugin', { tools: [okTool, failTool] });
      registry.register(plugin, {});
      registry.getEntry('events-plugin')!.state = PluginState.RUNNING;

      mcpCore = new MCPServerCore(registry, { eventBus });
      const isolatedServer = mcpCore.createServer();
      const callHandler = (isolatedServer as any)._requestHandlers.get(
        CallToolRequestSchema.shape.method.value
      );

      await callHandler({
        method: 'tools/call',
        params: { name: 'dhcp_list_leases', arguments: {} },
      });

      await expect(
        callHandler({
          method: 'tools/call',
          params: { name: 'network_fail_test', arguments: {} },
        })
      ).rejects.toThrow('boom');

      const history = eventBus.getHistory();
      expect(history.some((e) => e.type === 'mcp.tool.called' && e.data?.tool === 'dhcp_list_leases')).toBe(true);
      expect(history.some((e) => e.type === 'mcp.tool.failed' && e.data?.tool === 'network_fail_test')).toBe(true);

      await eventBus.shutdown();
    });
  });
});

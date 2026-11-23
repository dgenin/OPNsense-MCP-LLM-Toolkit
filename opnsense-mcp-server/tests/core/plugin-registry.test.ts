import { describe, it, expect, beforeEach } from 'vitest';
import { PluginRegistry } from '../../src/core/plugin-system/registry.js';
import { BasePlugin } from '../../src/core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginState,
  type MCPTool,
  type MCPResource,
  type MCPPrompt,
  type PluginMetadata,
} from '../../src/core/types/plugin.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';

class MockPlugin extends BasePlugin {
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
      name: `Mock Plugin ${id}`,
      version: '1.0.0',
      description: 'Mock Plugin for testing',
      category: PluginCategory.CORE,
      author: 'Test',
      enabled: true,
    };
    this.tools = options.tools || [];
    this.resources = options.resources || [];
    this.prompts = options.prompts || [];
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

  // Public helper to change state in tests
  setTestState(state: PluginState): void {
    (this as any)._state = state;
  }
}

describe('PluginRegistry MCP Aggregation', () => {
  let registry: PluginRegistry;
  let logger: Logger;

  beforeEach(() => {
    logger = new Logger({ level: LogLevel.ERROR, output: 'stderr' });
    registry = new PluginRegistry(logger);
  });

  it('aggregates tools from initialized and running plugins only', () => {
    const plugin1 = new MockPlugin('plugin-1', {
      tools: [
        {
          name: 'tool_1',
          description: 'Tool 1',
          inputSchema: { type: 'object' },
          handler: async () => 'result_1',
        },
      ],
    });
    plugin1.setTestState(PluginState.RUNNING);

    const plugin2 = new MockPlugin('plugin-2', {
      tools: [
        {
          name: 'tool_2',
          description: 'Tool 2',
          inputSchema: { type: 'object' },
          handler: async () => 'result_2',
        },
      ],
    });
    plugin2.setTestState(PluginState.INITIALIZED);

    const plugin3 = new MockPlugin('plugin-3', {
      tools: [
        {
          name: 'tool_3',
          description: 'Tool 3',
          inputSchema: { type: 'object' },
          handler: async () => 'result_3',
        },
      ],
    });
    plugin3.setTestState(PluginState.STOPPED);

    registry.register(plugin1, {});
    registry.register(plugin2, {});
    registry.register(plugin3, {});

    // Set entries state matching plugin state
    registry.getEntry('plugin-1')!.state = PluginState.RUNNING;
    registry.getEntry('plugin-2')!.state = PluginState.INITIALIZED;
    registry.getEntry('plugin-3')!.state = PluginState.STOPPED;

    const allTools = registry.getAllTools();
    expect(allTools.length).toBe(2);
    expect(allTools.map(t => t.name)).toEqual(['tool_1', 'tool_2']);
  });

  it('retrieves tool by name with plugin association', () => {
    const sampleTool: MCPTool = {
      name: 'network_ping',
      description: 'Ping target',
      inputSchema: { type: 'object', properties: { host: { type: 'string' } } },
      handler: async () => ({ status: 'ok' }),
    };

    const plugin = new MockPlugin('net-plugin', { tools: [sampleTool] });
    plugin.setTestState(PluginState.RUNNING);
    registry.register(plugin, {});
    registry.getEntry('net-plugin')!.state = PluginState.RUNNING;

    const result = registry.getTool('network_ping');
    expect(result).toBeDefined();
    expect(result?.tool.name).toBe('network_ping');
    expect(result?.plugin.metadata.id).toBe('net-plugin');

    const notFound = registry.getTool('non_existent');
    expect(notFound).toBeUndefined();
  });

  it('aggregates resources from active plugins and looks up by URI', () => {
    const resource1: MCPResource = {
      uri: 'opnsense://interfaces/list',
      name: 'Interface List',
      mimeType: 'application/json',
      handler: async () => ({ interfaces: ['wan', 'lan'] }),
    };
    const resource2: MCPResource = {
      uri: 'opnsense://firewall/aliases',
      name: 'Aliases',
      handler: async () => ({ aliases: [] }),
    };

    const pluginActive = new MockPlugin('active-res', { resources: [resource1] });
    pluginActive.setTestState(PluginState.RUNNING);
    registry.register(pluginActive, {});
    registry.getEntry('active-res')!.state = PluginState.RUNNING;

    const pluginInactive = new MockPlugin('inactive-res', { resources: [resource2] });
    pluginInactive.setTestState(PluginState.STOPPED);
    registry.register(pluginInactive, {});
    registry.getEntry('inactive-res')!.state = PluginState.STOPPED;

    const allResources = registry.getAllResources();
    expect(allResources.length).toBe(1);
    expect(allResources[0].uri).toBe('opnsense://interfaces/list');

    const found = registry.getResource('opnsense://interfaces/list');
    expect(found).toBeDefined();
    expect(found?.resource.name).toBe('Interface List');
    expect(found?.plugin.metadata.id).toBe('active-res');

    const notFound = registry.getResource('opnsense://firewall/aliases');
    expect(notFound).toBeUndefined();
  });

  it('aggregates prompts from active plugins and looks up by name', () => {
    const prompt1: MCPPrompt = {
      name: 'troubleshoot_connectivity',
      description: 'Troubleshoot connection issues',
      arguments: [{ name: 'target', required: true }],
      handler: async (args) => ({
        messages: [{ role: 'user', content: { type: 'text', text: `Check ${args.target}` } }],
      }),
    };

    const plugin = new MockPlugin('prompt-plugin', { prompts: [prompt1] });
    plugin.setTestState(PluginState.RUNNING);
    registry.register(plugin, {});
    registry.getEntry('prompt-plugin')!.state = PluginState.RUNNING;

    const allPrompts = registry.getAllPrompts();
    expect(allPrompts.length).toBe(1);
    expect(allPrompts[0].name).toBe('troubleshoot_connectivity');

    const found = registry.getPrompt('troubleshoot_connectivity');
    expect(found).toBeDefined();
    expect(found?.prompt.name).toBe('troubleshoot_connectivity');

    const missing = registry.getPrompt('unknown_prompt');
    expect(missing).toBeUndefined();
  });

  it('dynamically reflects state changes when a plugin stops', () => {
    const tool: MCPTool = {
      name: 'test_tool',
      description: 'Test',
      inputSchema: { type: 'object' },
      handler: async () => 'ok',
    };
    const plugin = new MockPlugin('dynamic-plugin', { tools: [tool] });
    plugin.setTestState(PluginState.RUNNING);
    registry.register(plugin, {});
    registry.getEntry('dynamic-plugin')!.state = PluginState.RUNNING;

    expect(registry.getAllTools().length).toBe(1);
    expect(registry.getTool('test_tool')).toBeDefined();

    // Transition plugin to stopped
    plugin.setTestState(PluginState.STOPPED);
    registry.getEntry('dynamic-plugin')!.state = PluginState.STOPPED;

    expect(registry.getAllTools().length).toBe(0);
    expect(registry.getTool('test_tool')).toBeUndefined();
  });
});

import { describe, it, expect, afterEach } from 'vitest';
import {
  expandEnvVars,
  loadConfiguration,
  createServer,
  OPNsenseMCPServerV2,
} from '../../src/server-v2.js';

describe('Server v2 Configuration and Integration', () => {
  let server: OPNsenseMCPServerV2 | null = null;

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
  });

  describe('expandEnvVars', () => {
    it('expands environment variables and fallback defaults', () => {
      process.env.TEST_HOST_VAR = 'https://my-firewall.local';
      delete process.env.TEST_UNSET_VAR;

      const input = {
        host: '${TEST_HOST_VAR}',
        port: '${TEST_UNSET_VAR:-8443}',
        missing: '${TEST_UNSET_VAR}',
        nested: {
          tags: ['${TEST_HOST_VAR}', 'static'],
        },
      };

      const output = expandEnvVars(input);
      expect(output.host).toBe('https://my-firewall.local');
      expect(output.port).toBe('8443');
      expect(output.missing).toBe('');
      expect(output.nested.tags).toEqual(['https://my-firewall.local', 'static']);
    });
  });

  describe('loadConfiguration', () => {
    it('loads configuration from process.env with default values', async () => {
      process.env.SERVER_PORT = '3500';
      process.env.TRANSPORT = 'stdio';

      const config = await loadConfiguration();
      expect(config.server.port).toBe(3500);
      expect(config.server.transport).toBe('stdio');
      expect(config.plugins.autoLoad).toBe(true);
    });
  });

  describe('createServer lifecycle', () => {
    it('initializes server with registry, MCPServerCore, and event bus', async () => {
      process.env.TRANSPORT = 'stdio';
      server = await createServer();

      expect(server).toBeDefined();
      expect(server.getRegistry()).toBeDefined();
      expect(server.getMCPCore()).toBeDefined();

      const stats = server.getStats();
      expect(stats.plugins).toBeDefined();
      expect(stats.events).toBeDefined();
    });

    it('initializes in SSE transport mode with SSETransportServer', async () => {
      process.env.TRANSPORT = 'sse';
      process.env.SERVER_PORT = '39872';

      server = await createServer();
      expect(server.getSSETransportServer()).toBeDefined();
      expect(server.getSSETransportServer()?.getConnectionCount()).toBe(0);
    });

    it('delegates legacy index.ts to server-v2.ts', async () => {
      const legacy = await import('../../src/index.js');
      expect(legacy.createServer).toBeDefined();
      expect(legacy.OPNsenseMCPServerV2).toBeDefined();
      expect(legacy.loadConfiguration).toBeDefined();
    });
  });
});

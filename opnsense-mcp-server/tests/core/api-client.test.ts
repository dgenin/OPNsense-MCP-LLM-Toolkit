import { describe, it, expect } from 'vitest';
import { OPNSenseAPIClient } from '../../src/api/client.js';

describe('OPNSenseAPIClient Path & URL Normalization', () => {
  const createClient = (host: string = 'https://opnsense.local') => {
    return new OPNSenseAPIClient({
      host,
      apiKey: 'test-key',
      apiSecret: 'test-secret',
      verifySsl: false,
    });
  };

  describe('normalizePath', () => {
    const client = createClient();

    it('strips leading /api/ prefix from endpoints', () => {
      expect(client.normalizePath('/api/firewall/filter/get')).toBe('/firewall/filter/get');
      expect(client.normalizePath('/api/firewall/filter/searchRule')).toBe('/firewall/filter/searchRule');
      expect(client.normalizePath('/api/diagnostics/interface/getRoutes')).toBe('/diagnostics/interface/getRoutes');
      expect(client.normalizePath('/api/trafficshaper/settings/searchPipes')).toBe('/trafficshaper/settings/searchPipes');
    });

    it('strips leading api/ prefix without leading slash', () => {
      expect(client.normalizePath('api/firewall/filter/get')).toBe('/firewall/filter/get');
      expect(client.normalizePath('api/core/system/status')).toBe('/core/system/status');
    });

    it('preserves paths that already omit /api', () => {
      expect(client.normalizePath('/firewall/filter/get')).toBe('/firewall/filter/get');
      expect(client.normalizePath('/diagnostics/interface/getArp')).toBe('/diagnostics/interface/getArp');
    });

    it('ensures leading slash on relative paths', () => {
      expect(client.normalizePath('firewall/filter/get')).toBe('/firewall/filter/get');
      expect(client.normalizePath('core/backup/download/this')).toBe('/core/backup/download/this');
    });

    it('handles root /api and api correctly', () => {
      expect(client.normalizePath('/api')).toBe('');
      expect(client.normalizePath('api')).toBe('');
    });

    it('handles empty path gracefully', () => {
      expect(client.normalizePath('')).toBe('');
    });

    it('preserves absolute URLs', () => {
      expect(client.normalizePath('https://external.service/api/v1')).toBe('https://external.service/api/v1');
      expect(client.normalizePath('http://external.service/api/v1')).toBe('http://external.service/api/v1');
    });
  });

  describe('baseURL construction', () => {
    it('sets baseURL properly from clean host', () => {
      const client = createClient('https://192.168.1.1');
      expect(client.getBaseURL()).toBe('https://192.168.1.1/api');
    });

    it('strips trailing slashes from host to avoid double slashes', () => {
      const client = createClient('https://192.168.1.1/');
      expect(client.getBaseURL()).toBe('https://192.168.1.1/api');
    });

    it('strips existing /api suffix from host to prevent /api/api', () => {
      const client1 = createClient('https://192.168.1.1/api');
      expect(client1.getBaseURL()).toBe('https://192.168.1.1/api');

      const client2 = createClient('https://192.168.1.1/api/');
      expect(client2.getBaseURL()).toBe('https://192.168.1.1/api');
    });
  });
});

/**
 * In-Memory Mock API Client for Vitest Unit Testing
 *
 * Simulates OPNsense REST API calls without connecting to live router hardware.
 */

import { OPNSenseAPIClient, OPNSenseAPIError } from '../../src/api/client.js';

interface RouteHandler {
  path: string | RegExp;
  response: any;
  status: number;
}

export class MockAPIClient extends OPNSenseAPIClient {
  private getRoutes: RouteHandler[] = [];
  private postRoutes: RouteHandler[] = [];
  private deleteRoutes: RouteHandler[] = [];
  public recordedCalls: Array<{ method: string; path: string; data?: any; params?: any }> = [];

  constructor() {
    super({
      host: 'http://mock-opnsense.local',
      apiKey: 'mock-key',
      apiSecret: 'mock-secret',
      verifySsl: false,
    });
  }

  mockGet(path: string | RegExp, response: any, status: number = 200): this {
    this.getRoutes.push({ path, response, status });
    return this;
  }

  mockPost(path: string | RegExp, response: any, status: number = 200): this {
    this.postRoutes.push({ path, response, status });
    return this;
  }

  mockDelete(path: string | RegExp, response: any, status: number = 200): this {
    this.deleteRoutes.push({ path, response, status });
    return this;
  }

  clearMocks(): void {
    this.getRoutes = [];
    this.postRoutes = [];
    this.deleteRoutes = [];
    this.recordedCalls = [];
  }

  private matchRoute(routes: RouteHandler[], path: string): RouteHandler | undefined {
    return routes.find(r =>
      typeof r.path === 'string' ? r.path === path : r.path.test(path)
    );
  }

  override async get<T = any>(path: string): Promise<T> {
    this.recordedCalls.push({ method: 'GET', path });
    const match = this.matchRoute(this.getRoutes, path);
    if (!match) {
      throw new OPNSenseAPIError(`Mock endpoint not found: ${path}`, 404);
    }
    if (match.status >= 400) {
      throw new OPNSenseAPIError(`Mock HTTP error: ${match.status}`, match.status, match.response);
    }
    if (match.response && match.response.result === 'failed') {
      throw new OPNSenseAPIError(
        match.response.message || 'API operation failed',
        match.status,
        match.response
      );
    }
    return match.response as T;
  }

  override async post<T = any>(path: string, data: any = {}): Promise<T> {
    this.recordedCalls.push({ method: 'POST', path, data });
    const match = this.matchRoute(this.postRoutes, path);
    if (!match) {
      throw new OPNSenseAPIError(`Mock endpoint not found: ${path}`, 404);
    }
    if (match.status >= 400) {
      throw new OPNSenseAPIError(`Mock HTTP error: ${match.status}`, match.status, match.response);
    }
    if (match.response && match.response.result === 'failed') {
      throw new OPNSenseAPIError(
        match.response.message || 'API operation failed',
        match.status,
        match.response
      );
    }
    return match.response as T;
  }

  override async delete<T = any>(path: string, params: any = {}): Promise<T> {
    this.recordedCalls.push({ method: 'DELETE', path, params });
    const match = this.matchRoute(this.deleteRoutes, path);
    if (!match) {
      throw new OPNSenseAPIError(`Mock endpoint not found: ${path}`, 404);
    }
    if (match.status >= 400) {
      throw new OPNSenseAPIError(`Mock HTTP error: ${match.status}`, match.status, match.response);
    }
    return match.response as T;
  }
}

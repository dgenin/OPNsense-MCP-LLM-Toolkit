#!/usr/bin/env node
/**
 * OPNsense MCP Server - Legacy Entry Point (Deprecated)
 *
 * @deprecated The legacy monolithic server implementation has been archived
 * to `index.monolith.legacy.ts`. Please use `server-v2.ts` and the v2.0
 * modular plugin architecture.
 *
 * This file delegates to `server-v2.ts` for backward compatibility.
 */

console.error('[OPNSense MCP] [WARN] Invoking legacy entry point (src/index.ts). Forwarding to v2.0 modular server (src/server-v2.ts)...');

export * from './server-v2.js';
import './server-v2.js';

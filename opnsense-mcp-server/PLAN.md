# Implementation Plan: OPNsense MCP Server v2.0 Modular Architecture

## Executive Overview & Architectural Target

This document provides a comprehensive, milestone-by-milestone implementation plan to transition the **OPNsense MCP LLM Toolkit** from its monolithic legacy server (`src/index.ts`, 6,800+ lines) to the **v2.0 Modular Plugin Architecture** defined in [ARCHITECTURE_V2.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/opnsense-mcp-server/ARCHITECTURE_V2.md).

### Target Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                 MCP Clients (Claude, OpenCode)               │
└─────────────────────────────────────────────────────────────┘
                              │
              ┌───────────────┴───────────────┐
              ▼                               ▼
    ┌────────────────────┐          ┌────────────────────┐
    │  Stdio Transport   │          │   SSE Transport    │
    │ (CLI / Local Agent)│          │ (Multi-Client MCP) │
    └────────────────────┘          └────────────────────┘
              │                               │
              └───────────────┬───────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                    MCP Server Core                          │
│  - Dynamic Tool/Resource/Prompt Routing                     │
│  - Runtime Argument Validation & Safe Sanitization          │
│  - Prefix Normalization (Single canonical tool names)       │
└─────────────────────────────────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                   Plugin System Core                        │
│  - Plugin Registry & Dependency Toposort                    │
│  - Event Bus (Pub/Sub with EventStream Server)              │
│  - Health Checking & Lifecycle State Machine                │
└─────────────────────────────────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                 Modular Domain Plugins                      │
│                                                             │
│  [Core]        core-firewall, core-network, core-nat        │
│  [Services]    services-dhcp, services-dns, services-haproxy│
│  [Security]    security-ids, security-cert                  │
│  [VPN]         vpn-openvpn, vpn-wireguard                   │
│  [Monitoring]  monitoring-system                            │
│  [Management]  backup-system, traffic-shaper, routing-frr   │
└─────────────────────────────────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────┐
│             Service & Hardware Interface Layer              │
│  - OPNsense REST API Client (Batched reconfigures)          │
│  - SSH / Configctl Executor (Safe tokenized execution)      │
│  - In-Memory & Redis/Postgres Cache                         │
└─────────────────────────────────────────────────────────────┘
```

---

## Roadmap Summary

| Phase | Title | Status / Primary Objectives | Deliverables |
| :--- | :--- | :--- | :--- |
| **Phase 1** | **Core MCP Bridge & Infrastructure** | `[x] Completed` (Merge: `c44e63a`, 2026-11-23, Cycle 1/3 ACCEPT) - Bridged `@modelcontextprotocol/sdk` to `PluginRegistry`, multi-session SSE transport, stdio stream integrity, 24 unit tests. | `src/core/mcp/server.ts`, `src/core/plugin-system/registry.ts`, `src/server-v2.ts` |
| **Phase 2** | **Core & Service Plugins Migration** | `[x] Completed` (Merge: `0b5132a`, 2026-11-23, Cycle 1/3 ACCEPT) - Migrated firewall, networking, NAT, DHCP, DNS, and HAProxy to modular plugins with batched reconfigures, 76 unit tests. | `src/plugins/core/*`, `src/plugins/services/*` |
| **Phase 3** | **Security, VPN & System Plugins** | `[x] Completed` (Merge: `95cb9f8`, 2026-11-23, Cycle 1/3 ACCEPT) - Wired Suricata IDS alerts, ACME certs, WireGuard CRUD & keypair generation, OpenVPN diffs, backup restore, 102 unit tests. | `src/plugins/security/*`, `src/plugins/vpn/*`, `src/plugins/monitoring/*`, `src/plugins/backup/*` |
| **Phase 4** | **Routing, Traffic & Dashboard Integration** | `[x] Completed` (Merge: `e275662`, 2026-11-23, Cycle 1/3 ACCEPT) - Implemented FRR routing, traffic shaper, real-time SSE event streaming, React dashboard build, 135 unit tests. | `src/plugins/routing/*`, `src/plugins/traffic/*`, `dashboard/` |
| **Phase 5** | **Test Suite, Cutover & Legacy Deprecation** | `[x] Completed` (Merge: `ec3634e`, 2026-11-23, Cycle 1/3 ACCEPT) - Package.json entry point cutover to server-v2.js, ghost script cleanup, archived monolithic index.ts, docs updated, 136 unit tests. | `vitest.config.ts`, `package.json`, `README.md` |

---

## Phase 1: Core MCP Bridge & Dual Transport Infrastructure

### 1.1 Objective & Scope
The existing `src/server-v2.ts` loads plugins and sets up an Express HTTP server, but it **does not initialize or connect to `@modelcontextprotocol/sdk` `Server`**. This phase builds the core bridge between the MCP protocol and the modular plugin registry, enabling tools, resources, and prompts from all loaded plugins to be automatically exposed to MCP clients over both `stdio` and `sse` transports.

### 1.2 Current State vs. Target State
- **Current**: `src/server-v2.ts` is completely detached from the MCP SDK. `src/core/plugin-system/registry.ts` lacks helper methods to query and dispatch tools, resources, or prompts.
- **Target**: An `MCPServerCore` class integrates `@modelcontextprotocol/sdk` `Server`, listens for `ListTools`, `CallTool`, `ListResources`, `ReadResource`, `ListPrompts`, and `GetPrompt` requests, delegating execution dynamically to loaded plugins via `PluginRegistry`.

### 1.3 Key File Paths
- `opnsense-mcp-server/src/core/plugin-system/registry.ts` (Modify: Add tool/resource/prompt aggregation & dispatch)
- `opnsense-mcp-server/src/core/mcp/server.ts` (Create: MCP protocol integration)
- `opnsense-mcp-server/src/transports/SSETransportServer.ts` (Refactor: Multi-client session isolation)
- `opnsense-mcp-server/src/server-v2.ts` (Modify: Integrate MCP core, dual transports, and configuration loader)
- `opnsense-mcp-server/config/opnsense-mcp.example.json` (Verify / Update)

### 1.4 Step-by-Step Implementation Instructions

#### Step 1.4.1: Extend `PluginRegistry` for MCP Tool & Resource Querying
In `src/core/plugin-system/registry.ts`, add methods to aggregate tools, resources, and prompts from all active plugins in state `running` or `initialized`:
```typescript
// Add to src/core/plugin-system/registry.ts:
getAllTools(): MCPTool[] {
  const tools: MCPTool[] = [];
  for (const entry of this.plugins.values()) {
    if (entry.state === PluginState.RUNNING || entry.state === PluginState.INITIALIZED) {
      tools.push(...entry.plugin.getTools());
    }
  }
  return tools;
}

getTool(name: string): { tool: MCPTool; plugin: MCPPlugin } | undefined {
  for (const entry of this.plugins.values()) {
    if (entry.state === PluginState.RUNNING || entry.state === PluginState.INITIALIZED) {
      const tool = entry.plugin.getTools().find(t => t.name === name);
      if (tool) return { tool, plugin: entry.plugin };
    }
  }
  return undefined;
}

getAllResources(): MCPResource[] {
  const resources: MCPResource[] = [];
  for (const entry of this.plugins.values()) {
    if (entry.state === PluginState.RUNNING || entry.state === PluginState.INITIALIZED) {
      resources.push(...entry.plugin.getResources());
    }
  }
  return resources;
}

getResource(uri: string): { resource: MCPResource; plugin: MCPPlugin } | undefined {
  for (const entry of this.plugins.values()) {
    if (entry.state === PluginState.RUNNING || entry.state === PluginState.INITIALIZED) {
      const resource = entry.plugin.getResources().find(r => r.uri === uri);
      if (resource) return { resource, plugin: entry.plugin };
    }
  }
  return undefined;
}

getAllPrompts(): MCPPrompt[] {
  const prompts: MCPPrompt[] = [];
  for (const entry of this.plugins.values()) {
    if (entry.state === PluginState.RUNNING || entry.state === PluginState.INITIALIZED) {
      prompts.push(...entry.plugin.getPrompts());
    }
  }
  return prompts;
}

getPrompt(name: string): { prompt: MCPPrompt; plugin: MCPPlugin } | undefined {
  for (const entry of this.plugins.values()) {
    if (entry.state === PluginState.RUNNING || entry.state === PluginState.INITIALIZED) {
      const prompt = entry.plugin.getPrompts().find(p => p.name === name);
      if (prompt) return { prompt, plugin: entry.plugin };
    }
  }
  return undefined;
}
```

#### Step 1.4.2: Create `MCPServerCore`
Create `src/core/mcp/server.ts`. This class wraps `@modelcontextprotocol/sdk/server/index.js` `Server`:
1. Initialize `Server` with capabilities: `{ tools: {}, resources: {}, prompts: {} }`.
2. Implement `ListToolsRequestSchema`:
   - Query `this.registry.getAllTools()`.
   - Map each `MCPTool` to MCP protocol format `{ name, description, inputSchema }`.
   - **CRITICAL ANTI-PATTERN FIX**: Do **NOT** duplicate tools with 4 synthetic prefix aliases. Return only canonical tool names.
3. Implement `CallToolRequestSchema`:
   - Strip client-induced prefix namespaces (`mcp__opnsense_mcp_server__`, `opnsense_mcp_server_`, `opnsense_`).
   - Unwrap nested positional dictionary wrapping (`args['0']`, `args.args[0]`, `args.input`).
   - Look up tool via `this.registry.getTool(normalizedName)`.
   - If not found, throw `McpError(ErrorCode.MethodNotFound, "Unknown tool: " + name)`.
   - Invoke `tool.handler(args)`.
   - Format response into standard MCP content block:
     ```typescript
     return {
       content: [{
         type: 'text',
         text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
       }]
     };
     ```
4. Implement `ListResourcesRequestSchema` & `ReadResourceRequestSchema`:
   - Query `this.registry.getAllResources()`.
   - Dispatch matching URI handler and return resource contents with appropriate `mimeType`.
5. Implement `ListPromptsRequestSchema` & `GetPromptRequestSchema`:
   - Query `this.registry.getAllPrompts()`.
   - Dispatch prompt handler and return prompt messages.

#### Step 1.4.3: Multi-Session SSE Transport Refactoring
Refactor `src/transports/SSETransportServer.ts`:
- Replace single shared transport storage with a connection pool.
- Each incoming SSE connection (`GET /sse`) initializes an isolated MCP `Server` instance (or attaches an isolated transport handler) so multiple concurrent MCP clients do not overwrite each other's connection state.

#### Step 1.4.4: Wire `server-v2.ts` and Configuration
In `src/server-v2.ts`:
1. Support loading configuration from `config/opnsense-mcp.json` with fallback to `process.env`.
2. Connect `MCPServerCore` to `StdioServerTransport` if `config.server.transport === 'stdio'`, or to `SSETransportServer` if `config.server.transport === 'sse'`.
3. Provide graceful shutdown handlers (`SIGINT`, `SIGTERM`) that gracefully stop all plugins, flush caches, and close transports.

### 1.5 Acceptance Criteria & Verification
- Compile code: `npm run build` succeeds with zero errors.
- Test stdio startup: `TRANSPORT=stdio tsx src/server-v2.ts` initializes plugins and responds to MCP `initialize` request via stdin.
- Test SSE startup: `TRANSPORT=sse tsx src/server-v2.ts` listens on port 3000, responds `200` to `GET /health`, and accepts SSE connections at `/sse`.

---

## Phase 2: Core & Service Plugins Migration

### 2.1 Objective & Scope
Deconstruct the monolithic resource implementations from `src/resources/` into self-contained, modular plugins under `src/plugins/core/` and `src/plugins/services/`. Resolve all security vulnerabilities (destructive XML parsing, command injection) and performance bottlenecks (N+1 reconfigure calls) identified in the architectural review.

### 2.2 Key Components & File Paths
- `opnsense-mcp-server/src/plugins/core/core-firewall/` (Complete existing implementation)
- `opnsense-mcp-server/src/plugins/core/core-network/` (Create: Interfaces, VLANs, ARP)
- `opnsense-mcp-server/src/plugins/core/core-nat/` (Create: Safe NAT management)
- `opnsense-mcp-server/src/plugins/services/services-dhcp/` (Implement: Leases & Kea/ISC/Dnsmasq reservations)
- `opnsense-mcp-server/src/plugins/services/services-dns/` (Create: Host/Domain overrides & Blocklists)
- `opnsense-mcp-server/src/plugins/services/services-haproxy/` (Create: HAProxy integration)

### 2.3 Step-by-Step Implementation Instructions

#### Step 2.3.1: Enhance `core-firewall` Plugin
File: `src/plugins/core/core-firewall/index.ts`
1. Review existing implementation (currently 551 lines).
2. Integrate full CRUD for **Firewall Aliases**:
   - `firewall_list_aliases`: Calls `POST /api/firewall/alias/searchItem` with `{ current: 1, rowCount: -1 }` (fix: do NOT use GET).
   - `firewall_get_alias`: Calls `GET /api/firewall/alias/getItem/{uuid}`.
   - `firewall_create_alias`: Calls `POST /api/firewall/alias/addItem` with `{ alias: data }`.
   - `firewall_update_alias`: Calls `POST /api/firewall/alias/setItem/{uuid}` with `{ alias: data }`.
   - `firewall_delete_alias`: Calls `POST /api/firewall/alias/delItem/{uuid}`.
   - `firewall_apply_alias_changes`: Calls `POST /api/firewall/alias/reconfigure`.
3. Support batch rule operations with deferred apply: Add optional `apply?: boolean` parameter (default `true`) to rule creation/deletion tools so multiple rules can be modified and applied in a single filter reload.

#### Step 2.3.2: Implement `core-network` Plugin
Directory: `src/plugins/core/core-network/`
1. Create `config.json`:
   ```json
   {
     "metadata": {
       "id": "core-network",
       "name": "Core Network Plugin",
       "version": "1.0.0",
       "description": "Network interfaces, VLANs, and ARP table management",
       "category": "core",
       "author": "OPNsense MCP Team",
       "enabled": true
     },
     "dependencies": []
   }
   ```
2. Create `index.ts` extending `BasePlugin`:
   - Port VLAN management from `src/resources/vlan.ts`:
     - `network_list_vlans`, `network_get_vlan`, `network_create_vlan`, `network_delete_vlan`, `network_apply_vlans`.
   - Port Interface configuration from `src/resources/network/interfaces.ts`:
     - `network_list_interfaces`, `network_get_interface_config`.
     - **CRITICAL FIX**: Clean up `InterfaceMapper`. Remove hardcoded fallbacks that silently map any query containing `"dmz"` or `"vlan6"` to `opt1`.
   - Port ARP management from `src/resources/network/arp.ts`:
     - `network_list_arp`, `network_find_arp_by_ip`, `network_find_arp_by_mac`, `network_flush_arp`.

#### Step 2.3.3: Implement `core-nat` Plugin (Safe Architecture)
Directory: `src/plugins/core/core-nat/`
1. Create `config.json` registering `core-nat` with dependencies `["core-network", "core-firewall"]`.
2. Create `index.ts` extending `BasePlugin`:
   - Expose tools: `nat_list_outbound`, `nat_list_port_forwards`, `nat_create_port_forward`, `nat_delete_port_forward`, `nat_get_mode`, `nat_set_mode`.
   - **CRITICAL SECURITY FIX**:
     - **ELIMINATE** the destructive `xml2js` SSH overwrite mechanism that used `ignoreAttrs: true` and corrupted `config.xml`.
     - For NAT operations supported by modern OPNsense API (or plugins like `os-firewall`), interact via REST API.
     - For legacy configctl NAT updates, generate specific partial XML fragments or invoke validated `configctl filter ...` commands without rewriting the whole `/conf/config.xml`.
     - **REMOVE** the personal hardcoded subnets (`10.0.6.0/24`, `10.0.0.0/24`, `10.0.2.0/24`) and remove personal tools (`nat_quick_fix_dmz`). Require explicit network CIDRs as parameters.

#### Step 2.3.4: Implement `services-dhcp` Plugin
Directory: `src/plugins/services/services-dhcp/`
1. Create `index.ts` implementing `DhcpPlugin`:
   - Port lease inspection logic from `src/resources/services/dhcp/leases.ts`.
   - **PERFORMANCE FIX**: Cache the detected active DHCP backend (`dnsmasq`, `kea`, or `isc`) after the first successful lookup so subsequent queries avoid blind sequential probing across 6 candidate endpoints.
   - Implement static reservation CRUD:
     - Dnsmasq reservations: `/api/dnsmasq/settings/addHost`, `setHost`, `delHost`.
     - Kea DHCP reservations: `/api/kea/dhcp4/addReservation`, `setReservation`, `delReservation`.
     - ISC DHCP fallback: `/api/dhcpv4/settings/addStaticMap`, `setStaticMap`, `delStaticMap`.
   - Add tool: `dhcp_reconfigure` calling the active backend service reconfigure endpoint.

#### Step 2.3.5: Implement `services-dns` Plugin
Directory: `src/plugins/services/services-dns/`
1. Create `config.json` and `index.ts`:
   - Port host override and domain override tools from `src/resources/services/dns/overrides.ts`.
   - **RECONFIGURE BUG FIX**: In `reconfigureDns()`, check which DNS engine (Unbound or Dnsmasq) owns the affected override and reload that specific engine, rather than unconditionally bailing on Dnsmasq and starving Unbound.
   - Port blocklist management from `src/resources/services/dns/blocklist.ts`.
   - **N+1 BATCHING FIX**: In `block_multiple_domains`, batch all domain entries into the configuration before triggering a single `applyChanges()` reload, preventing resolver downtime.
   - **DOMAIN PARSER FIX**: Replace naive `domain.split('.')` with proper domain tokenization handling multi-part TLDs (e.g. `.co.uk`, `.com.au`).

#### Step 2.3.6: Implement `services-haproxy` Plugin
Directory: `src/plugins/services/services-haproxy/`
1. Create `config.json` and `index.ts`:
   - Wrap the 1,200+ line `HAProxyResource` from `src/resources/services/haproxy/index.ts`.
   - Expose:
     - `haproxy_service_control`, `haproxy_stats`, `haproxy_backend_health`.
     - Backend CRUD: `haproxy_backend_create`, `haproxy_backend_list`, `haproxy_backend_delete`.
     - Frontend CRUD: `haproxy_frontend_create`, `haproxy_frontend_list`, `haproxy_frontend_delete`.
     - Actions & ACLs: `haproxy_acl_create`, `haproxy_action_create`.
     - Certificate linking: `haproxy_certificate_list`, `haproxy_certificate_create`.

### 2.4 Acceptance Criteria & Verification
- Compile check: `npm run build` succeeds without type errors.
- Tool discovery check: Start server and invoke MCP `tools/list`; verify `firewall_*`, `network_*`, `nat_*`, `dhcp_*`, `dns_*`, and `haproxy_*` tools are properly listed with correct JSON schemas.
- Parameter check: Ensure no tool names contain redundant `opnsense_` prefix duplicates in `tools/list`.

---

## Phase 3: Security, VPN, and System Administration Plugins

### 3.1 Objective & Scope
Activate the previously disconnected security and VPN modules. Implement modern WireGuard management (both client and server CRUD, keypair generation), wire Suricata IDS/IPS, certificate management, OpenVPN, real-time system monitoring, and configuration backup into first-class MCP plugins.

### 3.2 Key Components & File Paths
- `opnsense-mcp-server/src/plugins/security/security-ids/` (Review & connect existing)
- `opnsense-mcp-server/src/plugins/security/security-cert/` (Review & connect existing)
- `opnsense-mcp-server/src/plugins/vpn/vpn-openvpn/` (Review & connect existing)
- `opnsense-mcp-server/src/plugins/vpn/vpn-wireguard/` (Create: Full WireGuard management)
- `opnsense-mcp-server/src/plugins/monitoring/monitoring-system/` (Review & connect existing)
- `opnsense-mcp-server/src/plugins/backup/backup-system/` (Create: Configuration backup plugin)

### 3.3 Step-by-Step Implementation Instructions

#### Step 3.3.1: Wire `security-ids` (Suricata IDS/IPS)
File: `src/plugins/security/security-ids/index.ts` (already implemented, 473 lines)
1. Verify tool registration:
   - `ids_get_status`, `ids_start`, `ids_stop`, `ids_restart`.
   - `ids_list_alerts`, `ids_get_alert`, `ids_update_rules`.
2. Connect background alert polling:
   - When `config.enableAlertMonitoring` is enabled, poll `/api/ids/service/getAlertLogs`.
   - On new alerts, emit `security.ids.alert` on the `eventBus` with severity derived from Suricata alert level.

#### Step 3.3.2: Wire `security-cert` (Certificate & ACME Management)
File: `src/plugins/security/security-cert/index.ts` (already implemented, 391 lines)
1. Verify tool registration:
   - `cert_list`, `cert_get`, `cert_create`, `cert_revoke`, `cert_check_expiring`.
   - ACME tools: `acme_list_certificates`, `acme_issue_certificate`, `acme_renew_certificate`.
2. Connect certificate expiry monitor:
   - Periodically inspect certificates and emit `security.cert.expiring` when any certificate has `< 30` days remaining.

#### Step 3.3.3: Wire `vpn-openvpn`
File: `src/plugins/vpn/vpn-openvpn/index.ts` (already implemented, 229 lines)
1. Verify tools:
   - `openvpn_list_servers`, `openvpn_get_server_status`, `openvpn_list_clients`, `openvpn_kill_client_session`.
2. Connect connection monitor to emit `vpn.client.connected` and `vpn.client.disconnected` events.

#### Step 3.3.4: Implement `vpn-wireguard` Plugin
Directory: `src/plugins/vpn/vpn-wireguard/`
1. Create `config.json`:
   ```json
   {
     "metadata": {
       "id": "vpn-wireguard",
       "name": "WireGuard VPN Plugin",
       "version": "1.0.0",
       "description": "WireGuard server, client, and peer management with keypair generation",
       "category": "vpn",
       "author": "OPNsense MCP Team",
       "enabled": true
     },
     "dependencies": ["core-network", "core-firewall"]
   }
   ```
2. Create `index.ts`:
   - Implement read tools:
     - `wireguard_status`: Calls `GET /api/wireguard/service/status`.
     - `wireguard_show`: Calls `GET /api/wireguard/service/show` (active handshake/transfer diagnostics).
     - `wireguard_list_servers`: Calls `POST /api/wireguard/server/searchServer`.
     - `wireguard_list_clients`: Calls `POST /api/wireguard/client/searchClient`.
   - **IMPLEMENT MISSING CRUD & KEYPAIR FEATURES**:
     - `wireguard_generate_keypair`: Calls `POST /api/wireguard/general/generateKeyPair`. Returns `{ pubkey, privkey }`.
     - `wireguard_create_server`: Calls `POST /api/wireguard/server/addServer` with tunnel config (interface, port, subnets, pubkey, privkey).
     - `wireguard_create_client`: Calls `POST /api/wireguard/client/addClient` with peer config (pubkey, allowed IPs, endpoint).
     - `wireguard_delete_server`: Calls `POST /api/wireguard/server/delServer/{uuid}`.
     - `wireguard_delete_client`: Calls `POST /api/wireguard/client/delClient/{uuid}`.
     - `wireguard_apply`: Calls `POST /api/wireguard/service/reconfigure`.

#### Step 3.3.5: Wire `monitoring-system`
File: `src/plugins/monitoring/monitoring-system/index.ts` (already implemented, 212 lines)
1. Verify tools:
   - `monitoring_get_metrics`, `monitoring_get_cpu_usage`, `monitoring_get_memory_usage`, `monitoring_get_disk_usage`, `monitoring_get_system_status`.
2. Add gateway status tool:
   - Port `gateway_status` from `src/index.ts` calling `/api/routes/gateway/status`.
3. Connect threshold alerts:
   - Emit `monitor.cpu.high` if CPU > 85%, `monitor.memory.high` if memory > 90%.

#### Step 3.3.6: Implement `backup-system` Plugin
Directory: `src/plugins/backup/backup-system/`
1. Create `config.json` and `index.ts`:
   - Port functionality from `src/resources/backup/manager.ts`.
   - Tools:
     - `backup_create`: Downloads configuration from `/api/core/backup/download/this`, stores local backup with metadata (ID, timestamp, description).
     - `backup_list`: Lists available local backup archives with size and description.
     - `backup_restore`: Validates backup JSON/XML structure and uploads to `/api/core/backup/restore`.

### 3.4 Acceptance Criteria & Verification
- Compile check: `npm run build` succeeds without type errors.
- WireGuard tool check: Query `wireguard_generate_keypair` and confirm key generation.
- Alert event check: Verify `security-ids` and `monitoring-system` emit events onto the internal event bus.

---

## Phase 4: Routing, Traffic Management, and Real-time Dashboard

### 4.1 Objective & Scope
Implement dynamic routing (FRR / Static routes), QoS traffic shaping, and connect the internal `EventBus` to the Server-Sent Events (SSE) streaming server and the React/Vite dashboard in `dashboard/`.

### 4.2 Key Components & File Paths
- `opnsense-mcp-server/src/plugins/routing/routing-frr/index.ts` (Create)
- `opnsense-mcp-server/src/plugins/traffic/traffic-shaper/index.ts` (Review & connect existing)
- `opnsense-mcp-server/src/core/sse/server.ts` (Connect SSE streams to EventBus)
- `opnsense-mcp-server/dashboard/` (Vite / React monitoring frontend)

### 4.3 Step-by-Step Implementation Instructions

#### Step 4.3.1: Implement `routing-frr` Plugin
Directory: `src/plugins/routing/routing-frr/`
1. Update `config.json`:
   ```json
   {
     "metadata": {
       "id": "routing-frr",
       "name": "FRRouting Plugin",
       "version": "1.0.0",
       "description": "Dynamic routing protocols (BGP, OSPF) using FRR",
       "category": "routing",
       "author": "OPNsense MCP Team",
       "enabled": true
     },
     "dependencies": ["core-network"]
   }
   ```
2. Create `index.ts`:
   - Implement BGP tools:
     - `routing_get_bgp_status`: Calls `/api/quagga/bgp/status`.
     - `routing_list_bgp_neighbors`: Calls `/api/quagga/bgp/neighbors`.
   - Implement OSPF tools:
     - `routing_get_ospf_status`: Calls `/api/quagga/ospf/status`.
     - `routing_list_ospf_neighbors`: Calls `/api/quagga/ospf/neighbors`.
   - Implement Diagnostic routing tools:
     - `routing_get_routing_table`: Calls `/api/diagnostics/interface/getRoutes`.

#### Step 4.3.2: Complete `traffic-shaper` Plugin
File: `src/plugins/traffic/traffic-shaper/index.ts` (already implemented, 379 lines)
1. Verify pipe, queue, and rule management:
   - `traffic_list_pipes`, `traffic_create_pipe`, `traffic_update_pipe`, `traffic_delete_pipe`.
   - `traffic_list_queues`, `traffic_create_queue`, `traffic_delete_queue`.
   - `traffic_list_rules`, `traffic_create_rule`, `traffic_delete_rule`.
   - `traffic_apply`: Calls `/api/trafficshaper/service/reconfigure`.

#### Step 4.3.3: Real-Time SSE Event Streaming
File: `src/core/sse/server.ts`
1. Ensure the Express SSE server binds to `GET /sse/events` and streams structured SSE messages whenever an event is dispatched on `EventBus`:
   ```
   event: firewall.rule.created
   data: {"uuid": "...", "description": "Allow HTTPS", "timestamp": "..."}
   ```
2. Support category-specific event filtering:
   - `GET /sse/events/firewall`
   - `GET /sse/events/vpn`
   - `GET /sse/events/security`
3. Connect heartbeat mechanism (`: keep-alive\n\n` every 30s) to prevent client timeouts across proxies.

#### Step 4.3.4: Verify Dashboard Integration
Directory: `dashboard/`
1. Test connecting `dashboard/src/hooks/useSSE.ts` to `http://localhost:3000/sse/events`.
2. Confirm the dashboard displays live plugin health status (`GET /api/plugins`), system metrics, and real-time firewall/IDS event feeds.

### 4.4 Acceptance Criteria & Verification
- Compile check: `npm run build` succeeds without type errors.
- Streaming check: Run `curl -N http://localhost:3000/sse/events`, trigger a rule creation via tool or event emitter, and verify SSE formatted message arrives in real-time.
- Dashboard check: `cd dashboard && npm run build` compiles without Vite errors.

---

## Phase 5: Test Suite, Cutover & Legacy Deprecation

### 5.1 Objective & Scope
Establish a robust, offline-capable unit testing suite using Vitest with mock API clients. Migrate entry points in `package.json` to `server-v2.ts`. Deprecate and archive the monolithic `src/index.ts` and eliminate dead code.

### 5.2 Key Components & File Paths
- `opnsense-mcp-server/package.json` (Update scripts, main, and bin)
- `opnsense-mcp-server/vitest.config.ts` (Configure test runner & coverage)
- `opnsense-mcp-server/tests/` (Create unit test suites)
- `opnsense-mcp-server/tests/mocks/` (Create mock OPNsense API client)
- `opnsense-mcp-server/src/index.ts` (Archive / Deprecate)
- `opnsense-mcp-server/src/fix-phase1.ts` (Delete dead file)

### 5.3 Step-by-Step Implementation Instructions

#### Step 5.3.1: Configure Vitest and Mock Infrastructure
1. Install `vitest` in `devDependencies` if not present:
   ```bash
   npm install --save-dev vitest @vitest/coverage-v8
   ```
2. Update `vitest.config.ts` to target `tests/**/*.test.ts`:
   ```typescript
   import { defineConfig } from 'vitest/config';

   export default defineConfig({
     test: {
       globals: true,
       environment: 'node',
       include: ['tests/**/*.test.ts'],
       coverage: {
         provider: 'v8',
         reporter: ['text', 'json', 'html'],
         exclude: ['node_modules/', 'tests/', 'dist/', '*.config.ts']
       }
     }
   });
   ```
3. Create `tests/mocks/mock-api-client.ts`:
   - Implement an in-memory mock for `OPNSenseAPIClient` simulating `get`, `post`, `put`, `delete` without network dependencies.
   - Pre-seed mock responses for `/api/core/firmware/info`, `/api/firewall/filter/get`, `/api/interfaces/vlan_settings/searchItem`, etc.

#### Step 5.3.2: Implement Comprehensive Unit Tests
Create unit tests under `tests/`:
1. `tests/core/plugin-registry.test.ts`:
   - Test plugin registration, dependency topological sorting, lifecycle (`init`, `start`, `stop`), and circular dependency rejection.
2. `tests/core/mcp-server.test.ts`:
   - Test tool aggregation, tool call normalization (prefix stripping and arg unwrapping), and invalid tool error responses.
3. `tests/plugins/core-firewall.test.ts`:
   - Test firewall rule listing, creation, and alias CRUD against `MockOPNSenseAPIClient`.
4. `tests/plugins/services-dhcp.test.ts`:
   - Test DHCP backend capability detection and static lease reservation logic.
5. `tests/plugins/vpn-wireguard.test.ts`:
   - Test WireGuard server/client generation and keypair creation.

#### Step 5.3.3: Package.json Cutover & Script Cleanup
Update `opnsense-mcp-server/package.json`:
1. Update entry points:
   ```json
   {
     "main": "dist/server-v2.js",
     "bin": {
       "opnsense-mcp-server": "dist/server-v2.js"
     }
   }
   ```
2. Clean up dead/ghost test scripts (remove references to deleted files like `test-simple.js`, `test-vlan-comprehensive.js`, `create-minecraft-vlan.js`, `test-network-query.js`, `test-cli-executor.ts`):
   ```json
   {
     "scripts": {
       "build": "tsc && chmod +x dist/server-v2.js",
       "start": "node dist/server-v2.js",
       "dev": "tsx src/server-v2.ts",
       "test": "vitest run",
       "test:watch": "vitest",
       "test:coverage": "vitest run --coverage",
       "test:integration": "tsx test-suite/firewall-rules.test.ts",
       "dashboard:dev": "cd dashboard && npm run dev",
       "dashboard:build": "cd dashboard && npm run build"
     }
   }
   ```

#### Step 5.3.4: Deprecate Legacy Monolith and Dead Code
1. Move `src/index.ts` to `src/index.monolith.legacy.ts` or remove it after verifying all tools are covered by plugins.
2. Delete `src/fix-phase1.ts`.
3. Update `README.md` and `SETUP.md` with instructions for running v2 via Stdio or SSE.

### 5.4 Acceptance Criteria & Verification
- Test run: `npm test` runs offline without network access and passes 100% of unit tests.
- Build run: `npm run build` generates `dist/server-v2.js`.
- Binary run: `node dist/server-v2.js --help` or execution runs cleanly.
- Regression verification: Existing Claude Desktop configurations continue functioning when invoking tools.

---

## Technical Reference & Safety Guidelines

### CRITICAL: Security Rules for Implementing Agents
1. **Never use naive `startsWith` for shell commands**: Always tokenize command arguments into argv arrays when invoking shell or SSH commands. Reject command separators (`;`, `&&`, `||`, `|`, `$(...)`).
2. **Never overwrite `/conf/config.xml` directly with `xml2js`**: XML attributes must be preserved and atomic transactions must be respected. Use native REST API or configuration scripts.
3. **Never hardcode private subnets or storage IPs**: No hardcoded references to `10.0.6.0/24`, `10.0.0.14`, or `"dmz" -> opt1` in shared utilities or tool handlers.
4. **Always batch service reconfigurations**: When an operation affects multiple entities (e.g. blocking multiple domains or creating multiple rules), defer `reconfigure` or `filter/apply` until all items are committed.
5. **No tool alias prefix spamming**: Register tools under their single canonical names. Let the MCP server request handler normalize incoming namespace prefixes.

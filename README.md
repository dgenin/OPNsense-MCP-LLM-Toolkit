# OPNsense MCP/LLM Toolkit

Configure your OPNsense firewall using natural language with any MCP-compatible LLM.

<p align="center">
  <img src="docs/images/cover.png" alt="OPNsense User Guide Cover" width="400"/>
</p>

## What This Is

A complete toolkit that lets you use Claude, Cursor, OpenCode, or other LLMs to configure OPNsense firewalls through conversation. Includes an enhanced MCP server with additional tools for WireGuard, PF states, gateways, and aliases.

```
"Create a guest VLAN that can access the internet but not my LAN"
"Forward port 443 to my web server at 192.168.1.50"  
"Show me all firewall rules blocking traffic"
"Check WireGuard tunnel status"
```

---

## Quick Start

1. **Get API credentials** from OPNsense (System > Access > Users > API keys)
2. **Install and build the MCP server**:
   ```bash
   cd opnsense-mcp-server
   npm install
   npm run build
   ```
3. **Add MCP server** to your LLM client config (e.g., `claude_desktop_config.json`):
   ```json
   {
     "mcpServers": {
       "opnsense": {
         "command": "node",
         "args": ["/path/to/opnsense-mcp-server/dist/server-v2.js"],
         "env": {
           "TRANSPORT": "stdio",
           "OPNSENSE_HOST": "https://192.168.1.1",
           "OPNSENSE_API_KEY": "your_key",
           "OPNSENSE_API_SECRET": "your_secret",
           "OPNSENSE_VERIFY_SSL": "false"
         }
       }
     }
   }
   ```
4. **Add the system prompt** from `llm/SYSTEM_PROMPT.md` to your LLM's instructions
5. **Start chatting** - "Test my OPNsense connection"

**Full setup instructions:** [SETUP.md](SETUP.md)

---

## Architecture: v2.0 Modular Plugin System & Dual Transports

OPNsense MCP Server v2.0 features a completely modular plugin architecture:
- **Dual Transports**:
  - **Stdio Transport**: Optimized for desktop LLM hosts (Claude Desktop, Cursor, OpenCode).
  - **SSE Transport**: Multi-session HTTP/SSE server with real-time event streaming (`/sse/events`) for browser clients and the built-in React Dashboard (`npm run dashboard:build`).
- **Domain Plugin Registry**:
  - `core-firewall`: Aliases, rule management, filter reload.
  - `core-network`: Interfaces, VLANs, ARP table lookup without hardcoded fallbacks.
  - `core-nat`: Port forwards, outbound NAT rules, 1:1 mappings.
  - `vpn-wireguard` & `vpn-openvpn`: Server and client management, cryptographic keypair generation, active sessions.
  - `security-ids` & `security-cert`: Suricata IDS/IPS alerts, Let's Encrypt / ACME certificates, expiry monitors.
  - `routing-frr`: BGP status/neighbors, OSPF adjacencies, system routing table diagnostics.
  - `traffic-shaper`: Bandwidth pipes, priority queues, shaping rules, and QoS reload.
  - `backup-system`: Secure local config backups and restores with path traversal protection.
  - `monitoring-system`: System metrics collection (CPU, memory, load average) streamed over the internal EventBus.

---

## User Guide Preview

The toolkit includes a comprehensive 78-page PDF guide covering everything from initial setup to advanced configurations.

<p align="center">
  <img src="docs/images/table-of-contents.png" alt="Table of Contents" width="45%"/>
  <img src="docs/images/system-requirements.png" alt="System Requirements" width="45%"/>
</p>

<p align="center">
  <img src="docs/images/firewall-rules.png" alt="Firewall Rules Documentation" width="60%"/>
</p>

<p align="center">
  <a href="docs/OPNsense_User_Guide.pdf"><strong>Download Full PDF Guide</strong></a>
</p>

---

## What's Included

| Directory/File | Purpose |
|----------------|---------|
| `opnsense-mcp-server/` | Enhanced MCP server with WireGuard, PF states, gateway, alias tools |
| `llm/SYSTEM_PROMPT.md` | Copy-paste prompt for your LLM |
| `llm/OPNSENSE_KNOWLEDGE.md` | Detailed reference (MCP tools, workflows, patterns) |
| `docs/OPNsense_User_Guide.pdf` | 78-page human-readable guide |
| `SETUP.md` | Step-by-step setup instructions |

## MCP Server Features

Enhanced from the base opnsense-mcp-server with:
- **WireGuard tools** - Tunnel status, peer management
- **PF state tools** - View/clear packet filter states
- **Gateway tools** - Monitor gateway status and failover
- **Alias tools** - Manage firewall aliases
- **SSH support** - Direct CLI access for advanced operations

---

## How It Works

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│   You       │────>│   LLM       │────>│  OPNsense   │
│  (natural   │     │ (with MCP   │     │  (firewall) │
│  language)  │<────│  tools)     │<────│             │
└─────────────┘     └─────────────┘     └─────────────┘
                          │
                    MCP Server +
                    Knowledge Base
```

The LLM uses:
- **MCP tools** to execute commands on OPNsense (API + SSH)
- **Knowledge files** to understand OPNsense concepts and best practices
- **System prompt** to follow safety guidelines (backup first, explain changes, etc.)

---

## Requirements

- OPNsense firewall with API access enabled
- LLM client with MCP support (Claude Desktop, Cursor, OpenCode, Continue.dev)
- Node.js 18+

## Project Structure

```
OPNsense-MCP-LLM-Toolkit/
├── README.md
├── SETUP.md                     # Setup instructions
├── opnsense-mcp-server/         # Enhanced MCP server
│   ├── src/                     # Server source code
│   ├── package.json
│   └── README.md                # Server-specific docs
├── llm/
│   ├── SYSTEM_PROMPT.md         # LLM instructions
│   └── OPNSENSE_KNOWLEDGE.md    # Reference material
├── docs/
│   ├── OPNsense_User_Guide.pdf  # Full PDF guide
│   └── images/                  # Preview images
└── src/
    └── opnsense_user_guide.py   # PDF generator
```

---

## License

MIT

---

*Not affiliated with the OPNsense project. OPNsense is a trademark of Deciso B.V.*

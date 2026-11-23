import { createServer, Server as HttpServer, IncomingMessage, ServerResponse } from "http";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { TransportOptions } from "./types.js";

export interface SSEConnection {
  transport: SSEServerTransport;
  sessionId: string;
  server?: Server;
  createdAt: Date;
}

export type FallbackHandler = (
  req: IncomingMessage,
  res: ServerResponse
) => void | Promise<void>;

export class SSETransportServer {
  private server: HttpServer | null = null;
  private port: number;
  private host: string;
  private corsOrigin: string;
  private connections: Map<string, SSEConnection> = new Map();
  private onConnectionCallback:
    | ((transport: Transport) => Promise<Server | void>)
    | null = null;
  private fallbackHandler: FallbackHandler | null = null;

  constructor(
    options: TransportOptions = {},
    fallbackHandler?: FallbackHandler
  ) {
    this.port = options.port || 3000;
    this.host = options.host || "0.0.0.0";
    this.corsOrigin = options.corsOrigin || "*";
    if (fallbackHandler) {
      this.fallbackHandler = fallbackHandler;
    }
  }

  setFallbackHandler(handler: FallbackHandler): void {
    this.fallbackHandler = handler;
  }

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = createServer(async (req, res) => {
        // Set CORS headers
        res.setHeader("Access-Control-Allow-Origin", this.corsOrigin);
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

        // Handle preflight
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }

        const url = new URL(req.url || "/", `http://${req.headers.host || 'localhost'}`);

        // Handle SSE connection establishment
        if (req.method === "GET" && url.pathname === "/sse") {
          await this.handleSSEConnection(req, res);
        }
        // Handle message posts
        else if (req.method === "POST" && url.pathname === "/messages") {
          await this.handlePostMessage(req, res);
        }
        // Health check endpoint
        else if (req.method === "GET" && url.pathname === "/health") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              status: "healthy",
              transport: "sse",
              port: this.port,
              connections: this.connections.size,
            }),
          );
        }
        // Fallback handler if configured
        else if (this.fallbackHandler) {
          try {
            await this.fallbackHandler(req, res);
          } catch (err) {
            console.error("Error in fallback handler:", err);
            if (!res.headersSent) {
              res.writeHead(500);
              res.end("Internal Server Error");
            }
          }
        } else {
          res.writeHead(404);
          res.end("Not Found");
        }
      });

      this.server.on("error", reject);
      this.server.listen(this.port, this.host, () => {
        console.log(
          `SSE MCP Server listening on http://${this.host}:${this.port}`,
        );
        console.log(`- SSE endpoint: http://${this.host}:${this.port}/sse`);
        console.log(
          `- Messages endpoint: http://${this.host}:${this.port}/messages`,
        );
        console.log(`- Health check: http://${this.host}:${this.port}/health`);
        resolve();
      });
    });
  }

  private async handleSSEConnection(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      // Create a new isolated transport for this SSE connection
      const transport = new SSEServerTransport("/messages", res);

      // Extract session ID from the transport
      const sessionId = transport.sessionId || this.extractSessionId(transport);

      if (!sessionId) {
        throw new Error("Failed to obtain sessionId from SSEServerTransport");
      }

      const connection: SSEConnection = {
        transport,
        sessionId,
        createdAt: new Date(),
      };
      this.connections.set(sessionId, connection);
      console.log(`New SSE connection established: ${sessionId}`);

      // Notify that a new connection is ready
      // The callback can create an isolated Server instance and call server.connect(transport)
      if (this.onConnectionCallback) {
        const server = await this.onConnectionCallback(transport);
        if (server) {
          connection.server = server as Server;
        }
      }

      // Clean up on connection close
      req.on("close", async () => {
        const conn = this.connections.get(sessionId);
        if (conn) {
          if (conn.server) {
            try {
              await conn.server.close();
            } catch (error) {
              console.error(`Error closing server for session ${sessionId}:`, error);
            }
          }
          this.connections.delete(sessionId);
          console.log(`SSE connection closed: ${sessionId}`);
        }
      });
    } catch (error) {
      console.error("Error handling SSE connection:", error);
      if (!res.headersSent) {
        res.writeHead(500);
        res.end("Internal Server Error");
      }
    }
  }

  private async handlePostMessage(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || 'localhost'}`);
      const sessionId = url.searchParams.get("sessionId");

      if (!sessionId) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Missing sessionId parameter" }));
        return;
      }

      const connection = this.connections.get(sessionId);
      if (!connection) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid sessionId" }));
        return;
      }

      // Route post message directly to this connection's isolated transport
      await connection.transport.handlePostMessage(req, res);
    } catch (error) {
      console.error("Error handling POST message:", error);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal server error" }));
      }
    }
  }

  private extractSessionId(transport: SSEServerTransport): string | null {
    try {
      return transport.sessionId || (transport as any)._sessionId || null;
    } catch {
      return null;
    }
  }

  onConnection(
    callback: (transport: Transport) => Promise<Server | void>,
  ): void {
    this.onConnectionCallback = callback;
  }

  getConnectionCount(): number {
    return this.connections.size;
  }

  getConnection(sessionId: string): SSEConnection | undefined {
    return this.connections.get(sessionId);
  }

  getAllConnections(): SSEConnection[] {
    return Array.from(this.connections.values());
  }

  // Get the first available transport (for backward compatibility)
  getTransport(): Transport {
    const firstConnection = this.connections.values().next().value;
    if (!firstConnection) {
      throw new Error(
        "No SSE connections available. Waiting for client connection...",
      );
    }
    return firstConnection.transport;
  }

  async stop(): Promise<void> {
    return new Promise((resolve) => {
      // Close all active connections and isolated servers
      for (const connection of this.connections.values()) {
        try {
          if (connection.server) {
            connection.server.close().catch((err) => {
              console.error("Error closing session server:", err);
            });
          }
          connection.transport.close();
        } catch (error) {
          console.error("Error closing connection transport:", error);
        }
      }
      this.connections.clear();

      if (this.server) {
        this.server.close(() => {
          console.log("SSE MCP Server stopped");
          resolve();
        });
      } else {
        resolve();
      }
    });
  }
}

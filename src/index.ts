#!/usr/bin/env node
/**
 * Grist MCP Server — enables LLMs to create and manage Grist applications.
 *
 * Usage:
 *   grist-mcp              # stdio transport (default)
 *   grist-mcp --http 3000  # Streamable HTTP transport on port 3000
 *
 * Environment variables:
 *   GRIST_API_URL  — Base URL of the Grist instance (required)
 *   GRIST_API_KEY  — API key for authentication (required)
 *   GRIST_DOC_ID   — Default document ID (optional)
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { GristClient } from "./grist-client.js";
import { registerTools } from "./tools.js";
import { registerUITools } from "./ui-tools.js";
import { registerResources } from "./resources.js";
import { registerPrompts } from "./prompts.js";

function createServer(): McpServer {
  const apiUrl = process.env.GRIST_API_URL;
  const apiKey = process.env.GRIST_API_KEY;

  if (!apiUrl) {
    console.error("Error: GRIST_API_URL environment variable is required.");
    process.exit(1);
  }
  if (!apiKey) {
    console.error("Error: GRIST_API_KEY environment variable is required.");
    process.exit(1);
  }

  const client = new GristClient(apiUrl, apiKey);

  const server = new McpServer({
    name: "grist-mcp",
    version: "0.1.0",
  });

  registerTools(server, client);
  registerUITools(server, client);
  registerResources(server, client);
  registerPrompts(server);

  return server;
}

async function runStdio(server: McpServer): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function runHttp(server: McpServer, port: number): Promise<void> {
  // Dynamic import to avoid requiring express when using stdio
  const { StreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/streamableHttp.js"
  );
  const http = await import("node:http");

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => crypto.randomUUID() });
  await server.connect(transport);

  const httpServer = http.createServer(async (req, res) => {
    // Health check
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    // MCP endpoint
    if (req.url === "/mcp") {
      await transport.handleRequest(req, res);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  httpServer.listen(port, () => {
    console.error(`Grist MCP server listening on http://localhost:${port}/mcp`);
  });
}

async function main(): Promise<void> {
  const server = createServer();
  const args = process.argv.slice(2);

  const httpIndex = args.indexOf("--http");
  if (httpIndex !== -1) {
    const port = parseInt(args[httpIndex + 1] || "3000", 10);
    await runHttp(server, port);
  } else {
    await runStdio(server);
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});

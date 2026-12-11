import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AetherPayClient, type ClientOptions } from './client.js';
import { buildTools, type Payer } from './tools.js';

export { AetherPayClient, ApiError } from './client.js';
export type { ClientOptions } from './client.js';
export { buildTools } from './tools.js';
export type { Payer, ToolDef, ToolResult } from './tools.js';

export const DEFAULT_API_URL = 'https://api.ericacfo.com';

/** An MCP server exposing the AetherPay vault tools for one agent key. */
export function createServer(opts: ClientOptions, payer?: Payer): McpServer {
  const server = new McpServer({ name: 'aetherpay', version: '0.2.0' });
  for (const t of buildTools(new AetherPayClient(opts), payer)) {
    server.registerTool(
      t.name,
      { title: t.title, description: t.description, inputSchema: t.input },
      (args: Record<string, unknown>) => t.run(args),
    );
  }
  return server;
}

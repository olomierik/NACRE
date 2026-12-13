import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AetherPayClient, type ClientOptions } from './client.js';
import { buildPublicTools, buildTools, type Payer } from './tools.js';

export { AetherPayClient, ApiError } from './client.js';
export type { ClientOptions } from './client.js';
export { buildGuaranteeTools, buildPublicTools, buildTools } from './tools.js';
export type { GuaranteeView, Payer, ToolDef, ToolResult } from './tools.js';

export const DEFAULT_API_URL = 'https://api.privex.world';

/**
 * An MCP server with the public tools (payable x402 services, guarantee lookups, reliability
 * scores and payout claims) and, when `opts.apiKey` is set, the agent's budget and vault tools.
 */
export function createServer(opts: ClientOptions, payer?: Payer): McpServer {
  const server = new McpServer({ name: 'privex', version: '0.4.0' });
  const client = new AetherPayClient(opts);
  const tools = [...buildPublicTools(client), ...(opts.apiKey ? buildTools(client, payer) : [])];
  for (const t of tools) {
    server.registerTool(
      t.name,
      { title: t.title, description: t.description, inputSchema: t.input },
      (args: Record<string, unknown>) => t.run(args),
    );
  }
  return server;
}

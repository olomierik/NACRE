#!/usr/bin/env node
/**
 * aetherpay-mcp: stdio MCP server.
 *
 *   AETHERPAY_AGENT_KEY=ap_ak_… npx aetherpay-mcp
 *
 * Claude Code:  claude mcp add aetherpay --env AETHERPAY_AGENT_KEY=ap_ak_… -- npx aetherpay-mcp
 * stdout carries the protocol; messages go to stderr. The key is never printed.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer, DEFAULT_API_URL } from './index.js';

const apiKey = process.env.AETHERPAY_AGENT_KEY ?? '';
if (!apiKey) {
  process.stderr.write('aetherpay-mcp: set AETHERPAY_AGENT_KEY to an agent API key\n');
  process.exit(1);
}
const baseUrl = process.env.AETHERPAY_API_URL ?? DEFAULT_API_URL;
if (!/^https:\/\//.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(baseUrl)) {
  process.stderr.write('aetherpay-mcp: AETHERPAY_API_URL must use https\n');
  process.exit(1);
}

const server = createServer({ baseUrl, apiKey });
await server.connect(new StdioServerTransport());
process.stderr.write(`aetherpay-mcp: connected to ${baseUrl}\n`);

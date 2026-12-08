import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from './mcp.mjs';
import { createBridgeClient } from './bridge-client.mjs';

export async function serveMcp(req, res, payload, home, port) {
  const server = createMcpServer(createBridgeClient({home, port, timeoutMs: 60_000}));
  const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
  res.once('close', () => { void server.close().catch(() => {}); });
  await server.connect(transport);
  await transport.handleRequest(req, res, payload);
}

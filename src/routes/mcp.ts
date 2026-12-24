import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Router } from 'express';
import { buildMcpServer } from '../mcp/server.js';
import { userForToken } from '../domain/users.js';
import { bearer } from './http.js';

export const mcp = Router();
const rpcError = (code: number, message: string) => ({ jsonrpc: '2.0', error: { code, message }, id: null });

// Browser-based clients such as MCP Inspector need CORS. This is safe because /mcp ignores cookies.
mcp.use((req, res, next) => {
  res.set({ 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-expose-headers': 'mcp-session-id, www-authenticate' });
  if (req.method === 'OPTIONS') return void res.sendStatus(204);
  next();
});

/** Stateless: each request builds a server bound to the token's user. All state lives in the database. */
mcp.post('/', async (req, res) => {
  const token = bearer(req);
  const user = token && userForToken(token);
  if (!user) return void res.status(401).set('www-authenticate', 'Bearer realm="twiggy"').json(rpcError(-32001, 'Send a valid Twiggy token as "Authorization: Bearer <token>".'));
  const server = buildMcpServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport as never);
  await transport.handleRequest(req, res, req.body);
});
mcp.all('/', (_req, res) => { res.status(405).set('allow', 'POST').json(rpcError(-32000, 'Use POST. This server keeps no sessions.')); });

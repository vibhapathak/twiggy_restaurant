import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { seedCatalogue } from './db.js';
import { simulatorTick } from './domain/orders.js';
import { getUser, seedDemoUsers } from './domain/users.js';
import { setMcpUrl } from './agent/genie.js';
import { api } from './routes/api.js';
import { errorHandler } from './routes/http.js';
import { mcp } from './routes/mcp.js';

export async function start(port = config.port) {
  seedCatalogue();
  seedDemoUsers();

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => { res.set({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY' }); next(); });
  app.use(express.json({ limit: '200kb' }));
  app.get('/health', (_req, res) => { res.json({ ok: true, model_configured: Boolean(config.gemini.apiKey), model: config.gemini.baseUrl.includes('googleapis.com') ? config.gemini.model : 'stub' }); });
  app.use('/mcp', mcp);
  app.use('/api', api);
  app.use('/api', (_req, res) => { res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such endpoint.' } }); });
  const web = resolve('dist/web');
  if (existsSync(web)) {
    app.use(express.static(web));
    app.get(/.*/, (_req, res) => { res.sendFile(resolve(web, 'index.html')); });
  }
  app.use(errorHandler);

  const server = app.listen(port);
  await new Promise<void>((ready, fail) => { server.once('listening', ready); server.once('error', fail); });
  const actual = (server.address() as AddressInfo).port;
  setMcpUrl(`http://127.0.0.1:${actual}/mcp`);
  const timer = setInterval(() => { try { simulatorTick(getUser); } catch (error) { console.error('[simulator]', error); } }, 1000);
  return { port: actual, close: () => { clearInterval(timer); server.closeAllConnections(); server.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { port } = await start();
  console.log(`Twiggy is running on http://localhost:${port}`);
  if (!config.gemini.apiKey) console.log('GEMINI_API_KEY is not set: the shop and MCP server work, Genie chat does not.');
}

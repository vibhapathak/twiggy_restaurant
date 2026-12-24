import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export interface Profile { diet: string; allergens?: string[]; city?: string; budget?: number }

export function harness(base: string) {
  const http = async (path: string, init: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const res = await fetch(base + path, {
      method: init.method ?? (init.body ? 'POST' : 'GET'),
      headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...init.headers },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: (() => { try { return JSON.parse(text); } catch { return undefined; } })() as any };
  };
  const token = async (p: Profile) => (await http('/api/eval/token', { body: { allergens: [], city: 'Bengaluru', budget: 500, ...p } })).json.token as string;
  /** A real MCP client over HTTP. listTools() makes it validate every result against the output schema. */
  const client = async (bearer: string) => {
    const mcp = new Client({ name: 'test', version: '1' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${bearer}` } } }));
    await mcp.listTools();
    return {
      raw: mcp,
      call: async (name: string, args: Record<string, unknown> = {}) => {
        const r = await mcp.callTool({ name, arguments: args });
        const text = (r.content as any)[0].text as string;
        let data: any; try { data = JSON.parse(text); } catch { data = { error: { code: 'SCHEMA', message: text } }; }
        return { ok: !r.isError, text, data, code: data.error?.code as string | undefined };
      },
    };
  };
  const user = async (p: Profile) => { const t = await token(p); return { token: t, ...(await client(t)) }; };
  const chat = async (bearer: string, message: string) => {
    const { text } = await http('/api/chat', { token: bearer, body: { message } });
    const events = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    return { events, reply: events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), of: (type: string) => events.filter((e) => e.type === type) };
  };
  return { http, token, client, user, chat };
}

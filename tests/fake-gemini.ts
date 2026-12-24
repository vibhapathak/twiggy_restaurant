/**
 * A stand-in for Gemini, so the agent loop can be tested without a key or network.
 * Tests queue exact replies. With an empty queue it follows a simple search, add, preview, place script.
 * Run it alone (npx tsx tests/fake-gemini.ts) to click through the UI. Never use it for eval numbers.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';

type Part = Record<string, any>;
export const queue: Part[][] = [];
export const requests: any[] = [];
export const call = (name: string, args: Record<string, unknown> = {}): Part => ({ functionCall: { id: `fc_${Math.random().toString(36).slice(2)}`, name, args }, thoughtSignature: 'sig' });

function script(body: any): Part[] {
  const last = body.contents.at(-1).parts;
  const system: string = body.systemInstruction.parts[0].text;
  const typed: string = last[0].text ?? '';
  if (typed) {
    const pending = /Preview waiting for a yes: (conf_\w+)/.exec(system)?.[1];
    if (/^yes/i.test(typed) && pending) return [call('place_order', { confirmation_id: pending })];
    if (/something nice|make it two/i.test(typed) && system.includes('"items":[]')) return [{ text: 'What are you in the mood for: ' }, { text: 'a proper meal, a snack or dessert?' }];
    const query = /biryani|dosa|paneer|prawn|egg fried rice|chinese|dessert|jain/i.exec(typed)?.[0];
    return [call('search_restaurants', query && query !== 'jain' ? { query } : /spicy|teekha/i.test(typed) ? { min_spice: 3 } : {})];
  }
  const { name, response } = last.at(-1).functionResponse;
  if (response.error) return [{ text: response.error.code === 'SECOND_CONFIRMATION_REQUIRED' ? `That comes to ₹${response.error.total}. Are you sure?` : response.error.message }];
  const r = response.result;
  if (name === 'search_restaurants') {
    const dish = r.results[0]?.top_dishes[0];
    return dish ? [call('add_to_cart', { dish_id: dish.dish_id, start_new_cart: true })] : [{ text: `I found nothing safe for you there. ${r.notes.join(' ')}` }];
  }
  if (name === 'add_to_cart') return [call('preview_order')];
  if (name === 'preview_order') return [{ text: `Here's your order from **${r.cart.restaurant.name}**, ₹${r.cart.total} in about ${r.cart.eta_minutes} minutes. Shall I place it?` }];
  if (name === 'place_order') return [{ text: 'Done. Your order is with the restaurant, and I\'ll keep you posted here.' }];
  return [{ text: 'Okay.' }];
}

export async function startFakeGemini(port = 0) {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push(body);
      const parts = queue.shift() ?? script(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const part of parts) res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } })}\r\n\r\n`);
      res.end();
    });
  });
  await new Promise<void>((ok) => server.listen(port, ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(`Fake Gemini on ${(await startFakeGemini(9099)).url}`);

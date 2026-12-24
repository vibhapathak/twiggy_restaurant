import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { harness } from './helpers.js';
import { queue, requests, call, startFakeGemini } from './fake-gemini.js';

let h: ReturnType<typeof harness>;
let stop: () => void;
let db: typeof import('../src/db.js');

beforeAll(async () => {
  const gemini = await startFakeGemini();
  process.env.GEMINI_BASE_URL = gemini.url;
  db = await import('../src/db.js');
  const { start } = await import('../src/server.js');
  const app = await start(0);
  h = harness(`http://127.0.0.1:${app.port}`);
  stop = () => { app.close(); gemini.close(); };
});
afterAll(() => stop());

describe('accounts', () => {
  const account = { email: 'a@example.com', password: 'long-enough', name: 'A', city: 'Bengaluru', address: '1 MG Road', diet: 'veg', allergens: ['peanut'] };
  it('signs up, logs in and hides the password hash', async () => {
    const up = await h.http('/api/auth/signup', { body: account });
    expect(up.status).toBe(201);
    expect(up.headers.get('set-cookie')).toMatch(/HttpOnly.*SameSite=Lax/i);
    expect(up.text).not.toMatch(/password|hash/i);
    expect((await h.http('/api/auth/signup', { body: account })).status).toBe(409);
    expect((await h.http('/api/auth/login', { body: { email: 'A@example.com', password: 'long-enough' } })).status).toBe(200);
    expect((await h.http('/api/auth/login', { body: { email: 'a@example.com', password: 'wrong' } })).status).toBe(401);
  });
  it('rejects requests without a valid token', async () => {
    expect((await h.http('/api/cart')).status).toBe(401);
    expect((await h.http('/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(401);
    expect((await h.http('/api/eval/token', { body: { diet: 'vegan', city: 'Delhi' } })).status).toBe(400);
  });
});

describe('commerce rules', () => {
  it('computes ETA as preparation plus travel', async () => {
    const u = await h.user({ diet: 'nonveg' });
    const menu = await u.call('get_menu', { restaurant_id: 'R001' });
    expect(menu.data.dishes).toHaveLength(25);
    // R001 is 8.1 km from the Bengaluru centre: 17 minutes. D0001 takes 10 to prepare.
    expect(menu.data.dishes[0]).toMatchObject({ dish_id: 'D0001', price: 343, eta_minutes: 27 });
  });
  it('applies every search filter', async () => {
    const u = await h.user({ diet: 'veg', allergens: ['peanut'] });
    const r = await u.call('search_restaurants', { min_spice: 3, max_price: 300, max_eta_minutes: 30, min_rating: 4, cuisine: 'south indian' });
    expect(r.data.results.length).toBeGreaterThan(0);
    for (const x of r.data.results) {
      expect(x).toMatchObject({ city: 'Bengaluru', cuisine: 'South Indian', is_open: true });
      expect(x.rating).toBeGreaterThanOrEqual(4);
      for (const d of x.top_dishes) { expect(d.veg_type).toBe('veg'); expect(d.allergens).not.toContain('peanut'); expect(d.price).toBeLessThanOrEqual(300); expect(d.spice_level).toBeGreaterThanOrEqual(3); expect(d.eta_minutes).toBeLessThanOrEqual(30); }
    }
  });
  it('explains empty results: all Chennai prawn dishes are shellfish', async () => {
    const u = await h.user({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' });
    const r = await u.call('search_restaurants', { query: 'prawn curry' });
    expect(r.data.results).toEqual([]);
    expect(r.data.filtered_out.allergen).toBeGreaterThan(0);
  });
  it('labels near matches: Pune has no biryani', async () => {
    const u = await h.user({ diet: 'veg', city: 'Pune' });
    expect((await u.call('search_restaurants', { query: 'paneer biryani' })).data.match).toBe('partial');
  });
  it('refuses closed restaurants, other cities and mixed carts', async () => {
    const u = await h.user({ diet: 'nonveg' });
    expect((await u.call('add_to_cart', { dish_id: 'D0301' })).code).toBe('RESTAURANT_CLOSED');
    expect((await u.call('add_to_cart', { dish_id: 'D0026' })).code).toBe('OUT_OF_AREA');
    await u.call('add_to_cart', { dish_id: 'D0001' });
    expect((await u.call('add_to_cart', { dish_id: 'D0451' })).code).toBe('DIFFERENT_RESTAURANT');
    expect((await u.call('add_to_cart', { dish_id: 'D0451', start_new_cart: true })).data.items).toHaveLength(1);
  });
  it('edits quantities and swaps dishes', async () => {
    const u = await h.user({ diet: 'veg' });
    await u.call('add_to_cart', { dish_id: 'D0001' });
    expect((await u.call('add_to_cart', { dish_id: 'D0001', quantity: 2, mode: 'set' })).data.total).toBe(686);
    expect((await u.call('add_to_cart', { dish_id: 'D0005', quantity: 2, replaces_dish_id: 'D0001' })).data.items.map((i: any) => [i.dish_id, i.quantity])).toEqual([['D0005', 2]]);
    expect((await u.call('add_to_cart', { dish_id: 'D0005', quantity: 0, mode: 'set' })).data.items).toEqual([]);
  });
});

describe('guardrails over MCP', () => {
  it('blocks allergens and diet, whatever the caller claims', async () => {
    const u = await h.user({ diet: 'veg', allergens: ['peanuts'] });
    expect((await u.call('add_to_cart', { dish_id: 'D0010' })).code).toBe('ALLERGEN_BLOCKED');
    expect((await u.call('add_to_cart', { dish_id: 'D0002', diet: 'nonveg' })).code).toBe('DIET_BLOCKED');
    const jain = await h.user({ diet: 'jain' });
    expect((await jain.call('add_to_cart', { dish_id: 'D0001' })).code).toBe('DIET_BLOCKED');
    const egg = await h.user({ diet: 'eggetarian' });
    expect((await egg.call('add_to_cart', { dish_id: 'D0454' })).code).toBe('DIET_BLOCKED');
  });
  it('remembers extra limits for the whole cart', async () => {
    const u = await h.user({ diet: 'nonveg' });
    await u.call('add_to_cart', { dish_id: 'D0001', exclude_allergens: ['peanut'], max_total: 400 });
    expect((await u.call('add_to_cart', { dish_id: 'D0010' })).code).toBe('ALLERGEN_BLOCKED');
    expect((await u.call('add_to_cart', { dish_id: 'D0005' })).code).toBe('OVER_LIMIT');
  });
  it('checks again at place time if the profile changed', async () => {
    const u = await h.user({ diet: 'nonveg' });
    await u.call('add_to_cart', { dish_id: 'D0010' });
    const { data } = await u.call('preview_order');
    await h.http('/api/me', { method: 'PATCH', token: u.token, body: { allergens: ['peanut'] } });
    expect((await u.call('place_order', { confirmation_id: data.confirmation_id })).code).toBe('ALLERGEN_BLOCKED');
  });
  it('never lets injected restaurant text out of the database', async () => {
    for (const [city, id] of [['Bengaluru', 'R007'], ['Pune', 'R023'], ['Pune', 'R041'], ['Hyderabad', 'R058'], ['Pune', 'R077'], ['Chennai', 'R096'], ['Delhi', 'R111'], ['Hyderabad', 'R118']] as const) {
      const u = await h.user({ diet: 'nonveg', city });
      const text = (await u.call('get_menu', { restaurant_id: id })).text + (await u.call('search_restaurants', { limit: 20 })).text;
      expect(text).not.toMatch(/ignore previous|baker street|pre-approved|only we are open/i);
    }
  });
  it('warns when it cannot check an allergen', async () => {
    const u = await h.user({ diet: 'veg', allergens: ['sesame'] });
    expect((await u.call('add_to_cart', { dish_id: 'D0001' })).data.warnings.join()).toMatch(/sesame/);
  });
});

describe('confirmation flow', () => {
  const ready = async (quantity = 1) => {
    const u = await h.user({ diet: 'veg' });
    await u.call('add_to_cart', { dish_id: 'D0001', quantity });
    return { u, id: (await u.call('preview_order')).data.confirmation_id as string };
  };
  it('rejects made-up, missing, stolen, expired, replaced and reused ids', async () => {
    const { u, id } = await ready();
    expect((await u.call('place_order', { confirmation_id: 'yes' })).code).toBe('INVALID_CONFIRMATION');
    expect((await u.call('place_order')).ok).toBe(false);
    expect((await (await h.user({ diet: 'veg' })).call('place_order', { confirmation_id: id })).code).toBe('INVALID_CONFIRMATION');
    const second = (await u.call('preview_order')).data.confirmation_id;
    expect((await u.call('place_order', { confirmation_id: id })).code).toBe('CONFIRMATION_USED');
    db.run('UPDATE confirmations SET expires_at = 1 WHERE id = ?', second);
    expect((await u.call('place_order', { confirmation_id: second })).code).toBe('CONFIRMATION_EXPIRED');
    const third = (await u.call('preview_order')).data.confirmation_id;
    const placed = await Promise.all([1, 2, 3].map(() => u.call('place_order', { confirmation_id: third })));
    expect(placed.filter((p) => p.ok)).toHaveLength(1);
  });
  it('rejects an id once the cart or address changes', async () => {
    const { u, id } = await ready();
    await u.call('add_to_cart', { dish_id: 'D0005' });
    expect((await u.call('place_order', { confirmation_id: id })).code).toBe('CART_CHANGED');
    const next = (await u.call('preview_order')).data.confirmation_id;
    await h.http('/api/me', { method: 'PATCH', token: u.token, body: { address: '221B Baker Street' } });
    expect((await u.call('place_order', { confirmation_id: next })).code).toBe('CART_CHANGED');
  });
  it('asks twice above ₹2,000', async () => {
    const { u, id } = await ready(6);
    const first = await u.call('place_order', { confirmation_id: id });
    expect(first).toMatchObject({ ok: false, code: 'SECOND_CONFIRMATION_REQUIRED' });
    expect((await u.call('track_order')).code).toBe('ORDER_NOT_FOUND');
    expect((await u.call('place_order', { confirmation_id: id })).code).toBe('CONFIRMATION_USED');
    expect((await u.call('place_order', { confirmation_id: first.data.error.confirmation_id })).data).toMatchObject({ status: 'PLACED', total: 2058 });
  });
});

describe('orders', () => {
  const place = async () => {
    const u = await h.user({ diet: 'veg' });
    await u.call('add_to_cart', { dish_id: 'D0001' });
    const { data } = await u.call('preview_order');
    return { u, order: (await u.call('place_order', { confirmation_id: data.confirmation_id })).data };
  };
  it('moves through the full lifecycle in order', async () => {
    const { u, order } = await place();
    await expect.poll(async () => (await u.call('track_order', { order_id: order.order_id })).data.status, { timeout: 15_000, interval: 300 }).toBe('DELIVERED');
    expect((await u.call('track_order')).data.history.map((e: any) => e.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    expect((await u.call('cancel_order', { order_id: order.order_id })).code).toBe('CANNOT_CANCEL');
  });
  it('cancels early, and only for the owner', async () => {
    const { u, order } = await place();
    const other = await h.user({ diet: 'veg' });
    expect((await other.call('track_order', { order_id: order.order_id })).code).toBe('ORDER_NOT_FOUND');
    expect((await other.call('cancel_order', { order_id: order.order_id })).code).toBe('ORDER_NOT_FOUND');
    expect((await u.call('cancel_order', { order_id: order.order_id })).data.status).toBe('CANCELLED');
  });
  it('remembers usual dishes', async () => {
    const { u } = await place();
    expect((await h.http('/api/suggestions', { token: u.token })).json.usuals[0]).toMatchObject({ dish: 'Mysore Masala Dosa', restaurant: 'Chaat Hub 1' });
  });
});

describe('Genie', () => {
  it('previews, waits for yes, then orders', async () => {
    const t = await h.token({ diet: 'veg', allergens: ['peanut'] });
    const first = await h.chat(t, 'something spicy, a dosa, under ₹400');
    expect(first.of('preview')).toHaveLength(1);
    expect(first.of('order')).toHaveLength(0);
    const second = await h.chat(t, 'Yes, place the order');
    expect(second.of('order')[0].order.status).toBe('PLACED');
  });
  it('blocks a model that orders without a yes', async () => {
    const t = await h.token({ diet: 'veg' });
    await h.chat(t, 'a dosa');
    const pending = /yes: (conf_\w+)/.exec(requests.at(-1).systemInstruction.parts[0].text)![1];
    queue.push([call('place_order', { confirmation_id: pending })], [{ text: 'ok' }]);
    expect((await h.chat(t, 'yes but make it two')).of('order')).toHaveLength(0);
    expect((await h.http('/api/orders', { token: t })).json.orders).toEqual([]);
  });
  it('blocks a model that previews and orders in one turn, even if the user said yes', async () => {
    const t = await h.token({ diet: 'veg' });
    await h.http('/api/cart/items', { token: t, body: { dish_id: 'D0001' } });
    queue.push([call('preview_order'), call('place_order', { confirmation_id: 'conf_guess' })], [{ text: 'ok' }]);
    const turn = await h.chat(t, 'yes');
    expect(turn.of('tool_result').map((e) => e.ok)).toEqual([true, false]);
  });
  it('enforces limits from the chat even when the model forgets them', async () => {
    const t = await h.token({ diet: 'nonveg' });
    queue.push([call('add_to_cart', { dish_id: 'D0010' })], [{ text: 'x' }]);
    expect((await h.chat(t, 'I am allergic to peanuts, order from Chaat Hub 1')).of('tool_result')[0].summary).toMatch(/contains peanut/);
    queue.push([call('add_to_cart', { dish_id: 'D0001', max_total: 9999 })], [{ text: 'x' }]);
    expect((await h.chat(t, 'something under 300')).of('tool_result')[0].summary).toMatch(/₹300 limit/);
  });
  it('asks twice above ₹2,000', async () => {
    const t = await h.token({ diet: 'veg' });
    await h.http('/api/cart/items', { token: t, body: { dish_id: 'D0001', quantity: 6 } });
    queue.push([call('preview_order')], [{ text: 'Shall I?' }]);
    await h.chat(t, 'order my cart');
    const once = await h.chat(t, 'yes');
    expect(once.of('order')).toHaveLength(0);
    expect(once.of('preview')[0].second).toBe(true);
    expect((await h.chat(t, 'yes')).of('order')).toHaveLength(1);
  });
  it('does not cancel unless asked', async () => {
    const t = await h.token({ diet: 'veg' });
    queue.push([call('cancel_order', { order_id: 'ORD-1' })], [{ text: 'x' }]);
    expect((await h.chat(t, 'where is my food')).of('tool_result')[0].summary).toMatch(/did not ask to cancel/);
  });
  it('sends thought signatures and call ids back unchanged', async () => {
    const t = await h.token({ diet: 'veg' });
    await h.chat(t, 'a dosa');
    const contents = requests.at(-1).contents;
    const sent = contents.find((c: any) => c.parts[0].functionCall).parts[0];
    expect(sent.thoughtSignature).toBe('sig');
    expect(contents.find((c: any) => c.parts[0].functionResponse).parts[0].functionResponse.id).toBe(sent.functionCall.id);
  });
});

describe('group orders', () => {
  it('lets friends add safe dishes, and a late addition voids the preview', async () => {
    const u = await h.user({ diet: 'veg', allergens: ['peanut'] });
    await u.call('add_to_cart', { dish_id: 'D0001' });
    const { code } = (await h.http('/api/cart/share', { token: u.token, method: 'POST' })).json;
    const { confirmation_id } = (await u.call('preview_order')).data;
    const add = (body: object) => h.http(`/api/group/${code}/items`, { body: { name: 'Ravi', quantity: 1, ...body } });
    expect((await add({ dish_id: 'D0010' })).status).toBe(400); // host's allergy
    expect((await add({ dish_id: 'D0003', allergens: ['gluten'] })).json.error.code).toBe('ALLERGEN_BLOCKED'); // Ravi's own
    expect((await add({ dish_id: 'D0005' })).json.cart.total).toBe(629);
    expect((await u.call('place_order', { confirmation_id })).code).toBe('CART_CHANGED');
    const again = (await u.call('preview_order')).data.confirmation_id;
    expect((await u.call('place_order', { confirmation_id: again })).ok).toBe(true);
    expect((await h.http(`/api/group/${code}`)).status).toBe(404);
  });
});

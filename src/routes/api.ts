import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { AppError } from '../errors.js';
import { addToCart, cartByShareCode, clearCart, shareCart, viewCart } from '../domain/cart.js';
import { getMenu, searchRestaurants } from '../domain/catalogue.js';
import { subscribe } from '../domain/events.js';
import { suggestions } from '../domain/memory.js';
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from '../domain/orders.js';
import { DIETS } from '../domain/types.js';
import { createUser, getUser, issueToken, login, revokeToken, updateProfile } from '../domain/users.js';
import { latestConversation, newConversation, runTurn, transcript } from '../agent/genie.js';
import { COOKIE, cookieOptions, errorBody, openSse, parse, rateLimit, requireAuth } from './http.js';

export const api = Router();

const diet = z.enum(DIETS);
const allergens = z.array(z.string().max(40)).max(20);
const profileShape = {
  name: z.string().max(60), city: z.string().max(40), address: z.string().max(200), diet, allergens,
  budget: z.number().int().min(50).max(100_000), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
};
const profilePatch = z.object(profileShape).partial();
const signup = profilePatch.extend({ city: profileShape.city, diet, email: z.email().max(200), password: z.string().min(8, 'Use at least 8 characters').max(200) });
const ip = (req: Request) => req.ip ?? 'unknown';

// --- Accounts ---
api.post('/auth/signup', (req, res) => {
  rateLimit(`auth:${ip(req)}`, 20, 60);
  const { email, password, ...profile } = parse(signup, req.body);
  const user = createUser(profile, { email, password });
  res.cookie(COOKIE, issueToken(user.id, 'session', 30), { ...cookieOptions, maxAge: 30 * 86_400_000 }).status(201).json({ user });
});
api.post('/auth/login', (req, res) => {
  rateLimit(`auth:${ip(req)}`, 20, 60);
  const { email, password } = parse(z.object({ email: z.string().max(200), password: z.string().max(200) }), req.body);
  const user = login(email, password);
  res.cookie(COOKIE, issueToken(user.id, 'session', 30), { ...cookieOptions, maxAge: 30 * 86_400_000 }).json({ user });
});
api.post('/auth/logout', (req, res) => { revokeToken(requireAuth(req).token); res.clearCookie(COOKIE, cookieOptions).json({ ok: true }); });
api.get('/me', (req, res) => { res.json({ user: requireAuth(req).user }); });
api.patch('/me', (req, res) => { res.json({ user: updateProfile(requireAuth(req).user, parse(profilePatch, req.body)) }); });
api.post('/me/mcp-token', (req, res) => { res.status(201).json({ token: issueToken(requireAuth(req).user.id, 'mcp', 60) }); });

// --- Required by the hackathon's automated tests ---
api.post('/eval/token', (req, res) => {
  rateLimit(`eval:${ip(req)}`, 300, 60);
  const profile = parse(z.object({ diet, allergens: allergens.default([]), city: z.string(), budget: z.number().min(0).default(500).transform(Math.round) }), req.body);
  const user = createUser({ ...profile, name: 'Eval user' });
  res.json({ token: issueToken(user.id, 'eval', 45) });
});

// --- Commerce ---
const number = z.coerce.number().optional();
const searchQuery = z.object({
  query: z.string().max(100).optional(), cuisine: z.string().max(40).optional(), diet: diet.optional(),
  exclude_allergens: z.string().optional().transform((s) => s?.split(',')),
  min_spice: number, max_spice: number, max_price: number, min_rating: number, max_eta_minutes: number,
  sort_by: z.enum(['best', 'rating', 'price', 'eta']).optional(), limit: z.coerce.number().int().min(1).max(20).optional(),
});
const addBody = z.object({
  dish_id: z.string(), quantity: z.number().int().min(0).max(20).optional(), mode: z.enum(['add', 'set']).optional(),
  replaces_dish_id: z.string().optional(), start_new_cart: z.boolean().optional(), exclude_allergens: allergens.optional(),
  diet: diet.optional(), max_total: z.number().int().min(0).optional(),
});
api.get('/restaurants', (req, res) => { res.json(searchRestaurants(requireAuth(req).user, parse(searchQuery, req.query))); });
api.get('/restaurants/:id/menu', (req, res) => { res.json(getMenu(requireAuth(req).user, req.params.id)); });
api.get('/cart', (req, res) => { res.json(viewCart(requireAuth(req).user)); });
api.post('/cart/items', (req, res) => { res.json(addToCart(requireAuth(req).user, parse(addBody, req.body))); });
api.delete('/cart', (req, res) => { res.json(clearCart(requireAuth(req).user)); });
api.post('/orders/preview', (req, res) => { res.json(previewOrder(requireAuth(req).user)); });
api.post('/orders', (req, res) => { res.status(201).json(placeOrder(requireAuth(req).user, parse(z.object({ confirmation_id: z.string() }), req.body).confirmation_id)); });
api.get('/orders', (req, res) => { res.json({ orders: listOrders(requireAuth(req).user) }); });
api.get('/orders/:id', (req, res) => { res.json(trackOrder(requireAuth(req).user, req.params.id)); });
api.post('/orders/:id/cancel', (req, res) => { res.json(cancelOrder(requireAuth(req).user, req.params.id)); });
api.get('/suggestions', (req, res) => { res.json(suggestions(requireAuth(req).user)); });

// --- Genie chat ---
api.get('/chat', (req, res) => { res.json({ messages: transcript(latestConversation(requireAuth(req).user).id) }); });
api.post('/chat/new', (req, res) => { newConversation(requireAuth(req).user); res.json({ messages: [] }); });
api.post('/chat', async (req, res) => {
  const { user, token } = requireAuth(req);
  const { message } = parse(z.object({ message: z.string().trim().min(1).max(1000) }), req.body);
  rateLimit(`chat:${user.id}`, 30, 60);
  rateLimit('chat:everyone', config.chatTurnsPerDay, 86_400);
  const send = openSse(res);
  try { await runTurn(user, token, message, send); }
  catch (error) { send({ type: 'error', ...errorBody(error).body.error }); }
  res.end();
});
/** Order status and cart changes, pushed as they happen. */
api.get('/events', (req, res) => {
  const { user } = requireAuth(req);
  const send = openSse(res);
  send({ type: 'cart', data: viewCart(user) });
  res.on('close', subscribe(user.id, send));
});

// --- Group orders. The link is the permission: friends can add dishes, only the host can order. ---
const hostOf = (code: string) => getUser(cartByShareCode(code).user_id)!;
function groupView(code: string) {
  const cart = cartByShareCode(code);
  const host = hostOf(code);
  const { restaurant, dishes } = getMenu(host, cart.restaurant_id!, { diet: cart.extra_diet ?? undefined, exclude_allergens: JSON.parse(cart.avoid_allergens) });
  const { items, total, max_total } = viewCart(host);
  return { host: host.name, restaurant, dishes, cart: { items, total, max_total } };
}
api.post('/cart/share', (req, res) => { res.json({ code: shareCart(requireAuth(req).user) }); });
api.get('/group/:code', (req, res) => { rateLimit(`group:${ip(req)}`, 120, 60); res.json(groupView(req.params.code)); });
api.post('/group/:code/items', (req, res) => {
  rateLimit(`group:${ip(req)}`, 120, 60);
  const body = parse(z.object({
    name: z.string().trim().min(1, 'Enter your name').max(30).regex(/^[\p{L}\p{M}\p{N} .'-]+$/u, 'Use letters and numbers only'),
    dish_id: z.string(), quantity: z.number().int().min(0).max(10), diet: diet.optional(), allergens: allergens.default([]),
  }), req.body);
  const cart = cartByShareCode(req.params.code);
  // A guest stays inside the restaurant the host picked.
  if (!getMenu(hostOf(req.params.code), cart.restaurant_id!).dishes.some((d) => d.dish_id === body.dish_id) && body.quantity > 0)
    throw new AppError('DISH_NOT_AVAILABLE', 'That dish is not available in this group order.');
  addToCart(hostOf(req.params.code), { dish_id: body.dish_id, quantity: body.quantity, mode: 'set' }, { name: body.name, diet: body.diet, allergens: body.allergens });
  res.json(groupView(req.params.code));
});

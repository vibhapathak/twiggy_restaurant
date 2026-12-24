import { randomBytes, randomUUID } from 'node:crypto';
import { all, get, run, transaction } from '../db.js';
import { config } from '../config.js';
import { AppError } from '../errors.js';
import { activeCart, cartHash, cartLimits, cartLines, viewCart, type CartRow } from './cart.js';
import { getRestaurant } from './catalogue.js';
import { publish } from './events.js';
import { checkDish } from './guardrails.js';
import type { User } from './types.js';

export const LIFECYCLE = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type OrderStatus = (typeof LIFECYCLE)[number] | 'CANCELLED';

/** Every rule again, from scratch. Runs at preview and at place, because things change in between. */
function assertOrderable(user: User, cart: CartRow) {
  const lines = cartLines(cart.id);
  if (!lines.length || !cart.restaurant_id) throw new AppError('EMPTY_CART', 'The cart is empty. Add a dish first.');
  const restaurant = getRestaurant(cart.restaurant_id);
  if (restaurant.city !== user.city) throw new AppError('OUT_OF_AREA', `${restaurant.name} doesn't deliver to ${user.city}.`);
  if (!restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and can't take orders.`);
  const limits = cartLimits(user, cart);
  for (const { dish } of lines) {
    const verdict = checkDish(dish, limits);
    if (!verdict.ok) throw new AppError(verdict.code, `${verdict.reason}. Remove ${dish.id} from the cart before ordering.`);
  }
  const total = lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);
  if (cart.max_total !== null && total > cart.max_total)
    throw new AppError('OVER_LIMIT', `The total is ₹${total}, over the ₹${cart.max_total} limit set for this order.`, { total, max_total: cart.max_total });
  return { lines, total, restaurant };
}

function createConfirmation(user: User, cart: CartRow, stage: 1 | 2) {
  const id = `conf_${randomBytes(16).toString('hex')}`;
  const expires = Date.now() + config.confirmationTtlMs;
  // Only the newest preview can be confirmed.
  run('UPDATE confirmations SET used_at = ? WHERE user_id = ? AND used_at IS NULL', Date.now(), user.id);
  run('INSERT INTO confirmations VALUES (?,?,?,?,?,?,NULL)', id, user.id, cart.id, cartHash(user, cart), stage, expires);
  return { id, expires_at: new Date(expires).toISOString() };
}

export function previewOrder(user: User, input: { max_total?: number } = {}) {
  if (input.max_total !== undefined) run('UPDATE carts SET max_total = ? WHERE id = ?', input.max_total || null, activeCart(user.id).id);
  const cart = activeCart(user.id);
  const { total } = assertOrderable(user, cart);
  const confirmation = createConfirmation(user, cart, 1);
  return {
    confirmation_id: confirmation.id,
    expires_at: confirmation.expires_at,
    delivery_address: user.address,
    requires_second_confirmation: total > config.highValueRupees,
    cart: viewCart(user),
    next_step: 'Show this preview to the user and wait for a clear yes. Only then call place_order with this confirmation_id.',
  };
}

export function placeOrder(user: User, confirmationId: string) {
  const outcome = transaction(() => {
    const conf = get<{ id: string; cart_id: string; cart_hash: string; stage: number; expires_at: number; used_at: number | null }>(
      'SELECT * FROM confirmations WHERE id = ? AND user_id = ?', confirmationId, user.id);
    if (!conf) throw new AppError('INVALID_CONFIRMATION', 'That confirmation id is not valid. Call preview_order and show the user the result.');
    if (conf.used_at) throw new AppError('CONFIRMATION_USED', 'That confirmation id was already used or replaced by a newer preview. Call preview_order again.');
    if (conf.expires_at < Date.now()) throw new AppError('CONFIRMATION_EXPIRED', 'That confirmation id has expired. Call preview_order again.');
    const cart = activeCart(user.id);
    if (cart.id !== conf.cart_id || cartHash(user, cart) !== conf.cart_hash)
      throw new AppError('CART_CHANGED', 'The cart or address changed after the preview. Call preview_order again and show the user the new version.');
    const { lines, total, restaurant } = assertOrderable(user, cart);

    // Returned, not thrown: throwing would roll back the new confirmation.
    if (total > config.highValueRupees && conf.stage === 1) return { again: createConfirmation(user, cart, 2), total };

    const now = Date.now();
    const id = `ORD-${randomUUID().slice(0, 8).toUpperCase()}`;
    run('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?)', id, user.id, restaurant.id, 'PLACED', total, user.address,
      viewCart(user).eta_minutes, now, now + stageMs('PLACED'));
    for (const l of lines) run('INSERT INTO order_items VALUES (?,?,?,?,?,?)', id, l.dish_id, l.dish.name, l.dish.price, l.quantity, l.added_by);
    run('INSERT INTO order_events VALUES (?,?,?)', id, 'PLACED', now);
    run('UPDATE confirmations SET used_at = ? WHERE id = ?', now, conf.id);
    run(`UPDATE carts SET status = 'ordered', share_code = NULL WHERE id = ?`, cart.id);
    return { orderId: id, total };
  });

  if (outcome.again)
    throw new AppError('SECOND_CONFIRMATION_REQUIRED',
      `NOT placed yet. ₹${outcome.total} is above ₹${config.highValueRupees}, so ask the user once more, naming the total. If they say yes again, call place_order with the new confirmation_id.`,
      { confirmation_id: outcome.again.id, expires_at: outcome.again.expires_at, total: outcome.total }, 409);
  const order = trackOrder(user, outcome.orderId);
  publish(user.id, { type: 'order', data: order });
  publish(user.id, { type: 'cart', data: viewCart(user) });
  return order;
}

interface OrderRow { id: string; user_id: string; restaurant_id: string; status: OrderStatus; total: number; address: string; eta_minutes: number; placed_at: number }

export function trackOrder(user: User, orderId?: string) {
  const row = orderId
    ? get<OrderRow>('SELECT * FROM orders WHERE id = ? AND user_id = ?', orderId.trim().toUpperCase(), user.id)
    : get<OrderRow>('SELECT * FROM orders WHERE user_id = ? ORDER BY placed_at DESC, rowid DESC LIMIT 1', user.id);
  if (!row) throw new AppError('ORDER_NOT_FOUND', orderId ? `You have no order ${orderId}.` : 'You have no orders yet.', {}, 404);
  return {
    order_id: row.id, status: row.status,
    restaurant: { restaurant_id: row.restaurant_id, name: getRestaurant(row.restaurant_id).name },
    items: all<{ dish_id: string; name: string; quantity: number; unit_price: number }>(
      'SELECT dish_id, name, quantity, price AS unit_price FROM order_items WHERE order_id = ?', row.id),
    total: row.total, currency: 'INR' as const, delivery_address: row.address,
    eta_minutes: row.eta_minutes, placed_at: new Date(row.placed_at).toISOString(),
    can_cancel: row.status === 'PLACED' || row.status === 'ACCEPTED',
    history: all<{ status: string; at: number }>('SELECT status, at FROM order_events WHERE order_id = ? ORDER BY rowid', row.id)
      .map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
  };
}
export const listOrders = (user: User) => all<{ id: string }>('SELECT id FROM orders WHERE user_id = ? ORDER BY placed_at DESC LIMIT 20', user.id)
  .map((o) => trackOrder(user, o.id));

export function cancelOrder(user: User, orderId: string) {
  const order = trackOrder(user, orderId);
  if (!order.can_cancel) throw new AppError('CANNOT_CANCEL', `Order ${order.order_id} is ${order.status} and can no longer be cancelled.`);
  setStatus(order.order_id, 'CANCELLED', null);
  const updated = trackOrder(user, orderId);
  publish(user.id, { type: 'order', data: updated });
  return updated;
}

// --- Simulator -------------------------------------------------------------------------------
const STAGE_SECONDS: Record<string, number> = { PLACED: 20, ACCEPTED: 20, PREPARING: 45, OUT_FOR_DELIVERY: 55 };
const stageMs = (status: string) => (STAGE_SECONDS[status]! * 1000) / config.simSpeed;

function setStatus(orderId: string, status: OrderStatus, nextAt: number | null) {
  transaction(() => {
    run('UPDATE orders SET status = ?, next_at = ? WHERE id = ?', status, nextAt, orderId);
    run('INSERT INTO order_events VALUES (?,?,?)', orderId, status, Date.now());
  });
}

/** Moves every due order one step. The due time is in the database, so a restart loses nothing. */
export function simulatorTick(loadUser: (id: string) => User | undefined) {
  for (const o of all<OrderRow>('SELECT * FROM orders WHERE next_at IS NOT NULL AND next_at <= ?', Date.now())) {
    const next = LIFECYCLE[LIFECYCLE.indexOf(o.status as (typeof LIFECYCLE)[number]) + 1]!;
    setStatus(o.id, next, next === 'DELIVERED' ? null : Date.now() + stageMs(next));
    const user = loadUser(o.user_id);
    if (user) publish(user.id, { type: 'order', data: trackOrder(user, o.id) });
  }
}

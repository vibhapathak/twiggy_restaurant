import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { all, get, run, transaction } from '../db.js';
import { config } from '../config.js';
import { AppError } from '../errors.js';
import { getDish, getRestaurant } from './catalogue.js';
import { publish } from './events.js';
import { travelMinutes } from './geo.js';
import { checkDish, limitsFor, normaliseAllergens, unverifiable } from './guardrails.js';
import type { Diet, Dish, User } from './types.js';

export interface CartRow {
  id: string; user_id: string; restaurant_id: string | null; avoid_allergens: string;
  extra_diet: Diet | null; max_total: number | null; share_code: string | null;
}
interface ItemRow { dish_id: string; quantity: number; added_by: string }

export function activeCart(userId: string): CartRow {
  run(`INSERT INTO carts (id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, randomUUID(), userId);
  return get<CartRow>(`SELECT * FROM carts WHERE user_id = ? AND status = 'active'`, userId)!;
}

const itemRows = (cartId: string) => all<ItemRow>('SELECT dish_id, quantity, added_by FROM cart_items WHERE cart_id = ? ORDER BY rowid', cartId);
export const cartLines = (cartId: string) => itemRows(cartId).map((i) => ({ ...i, dish: getDish(i.dish_id) }));
export const cartLimits = (user: User, cart: CartRow) =>
  limitsFor(user, { diet: cart.extra_diet, allergens: JSON.parse(cart.avoid_allergens) });
const totalOf = (lines: { dish: Dish; quantity: number }[]) => lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);

/** Changes when anything the user approved changes: items, quantities, prices, restaurant or address. */
export function cartHash(user: User, cart: CartRow) {
  const lines = cartLines(cart.id).map((l) => [l.dish_id, l.quantity, l.dish.price, l.added_by]).sort();
  return createHash('sha256').update(JSON.stringify([cart.restaurant_id, user.address, user.lat, user.lng, lines])).digest('hex');
}

export function viewCart(user: User) {
  const cart = activeCart(user.id);
  const lines = cartLines(cart.id);
  const restaurant = lines.length && cart.restaurant_id ? getRestaurant(cart.restaurant_id) : null;
  const total = totalOf(lines);
  const limits = cartLimits(user, cart);
  const warnings: string[] = [];
  if (restaurant && !restaurant.is_open) warnings.push(`${restaurant.name} is closed and can't take this order.`);
  if (total > user.budget) warnings.push(`Total ₹${total} is over the user's usual budget of ₹${user.budget}. Point this out.`);
  if (total > config.highValueRupees) warnings.push(`Orders above ₹${config.highValueRupees} need the user to confirm twice.`);
  const unknown = unverifiable(limits.allergens);
  if (unknown.length) warnings.push(`Twiggy's menus don't list ${unknown.join(', ').replace(/_/g, ' ')}, so this can't be checked. Tell the user to ask the restaurant.`);
  return {
    restaurant: restaurant && { restaurant_id: restaurant.id, name: restaurant.name, is_open: restaurant.is_open },
    items: lines.map(({ dish, quantity, added_by }) => ({
      dish_id: dish.id, name: dish.name, quantity, unit_price: dish.price, line_total: dish.price * quantity,
      veg_type: dish.veg_type, spice_level: dish.spice_level, allergens: dish.allergens, added_by: added_by || null,
    })),
    total,
    currency: 'INR' as const,
    // Dishes cook in parallel, so the slowest one decides.
    eta_minutes: restaurant ? Math.max(...lines.map((l) => l.dish.prep_minutes)) + travelMinutes(user, restaurant) : null,
    max_total: cart.max_total,
    applied_limits: limits,
    warnings,
  };
}
export type CartView = ReturnType<typeof viewCart>;

export interface AddInput {
  dish_id: string; quantity?: number; mode?: 'add' | 'set'; replaces_dish_id?: string; start_new_cart?: boolean;
  exclude_allergens?: string[]; diet?: Diet; max_total?: number;
}

/** `guest` is set only for friends using a group link. Their own limits apply on top of the host's. */
export function addToCart(user: User, input: AddInput, guest?: { name: string; diet?: Diet; allergens: string[] }): CartView {
  const cart = activeCart(user.id);
  const by = guest?.name ?? '';
  const mode = input.mode ?? 'add';
  const quantity = input.quantity ?? 1;

  if (input.start_new_cart) clearCart(user);
  // Save tighter limits before checking the dish, so a refused call can't be retried without them.
  const fresh = activeCart(user.id);
  const avoid = [...new Set([...(JSON.parse(fresh.avoid_allergens) as string[]), ...normaliseAllergens(input.exclude_allergens ?? [])])];
  const diet = input.diet ?? fresh.extra_diet;
  const maxTotal = input.max_total === undefined ? fresh.max_total : input.max_total || null;
  run('UPDATE carts SET avoid_allergens = ?, extra_diet = ?, max_total = ? WHERE id = ?', JSON.stringify(avoid), diet, maxTotal, cart.id);
  const current: CartRow = { ...fresh, avoid_allergens: JSON.stringify(avoid), extra_diet: diet, max_total: maxTotal };

  const dish = getDish(input.dish_id);
  const existing = itemRows(cart.id);
  const own = existing.find((i) => i.dish_id === dish.id && i.added_by === by);

  if (quantity === 0) {
    // The host may also remove a friend's dish. A friend may only remove their own.
    const target = own ?? (guest ? undefined : existing.find((i) => i.dish_id === dish.id));
    if (!target) throw new AppError('NOT_IN_CART', `${dish.name} (${dish.id}) is not in the cart.`);
    run('DELETE FROM cart_items WHERE cart_id = ? AND dish_id = ? AND added_by = ?', cart.id, dish.id, target.added_by);
    return announce(user);
  }

  const restaurant = getRestaurant(dish.restaurant_id);
  if (restaurant.city !== user.city)
    throw new AppError('OUT_OF_AREA', `${restaurant.name} is in ${restaurant.city} and doesn't deliver to ${user.city}.`);
  if (!restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and can't take orders.`);

  const limits = cartLimits(user, current);
  const verdict = checkDish(dish, limits);
  if (!verdict.ok) throw new AppError(verdict.code, `${verdict.reason}. Not added. Suggest a safe alternative.`);
  if (guest) {
    const own = checkDish(dish, { diets: guest.diet ? [guest.diet] : [], allergens: normaliseAllergens(guest.allergens) });
    if (!own.ok) throw new AppError(own.code, `${own.reason}. Not added.`);
  }

  const replaced = input.replaces_dish_id?.trim().toUpperCase();
  if (replaced && !existing.some((i) => i.dish_id === replaced && i.added_by === by))
    throw new AppError('NOT_IN_CART', `${replaced} is not in the cart, so it can't be replaced.`);
  const others = existing.filter((i) => !(i.added_by === by && (i.dish_id === replaced || i.dish_id === dish.id)));
  const kept = existing.filter((i) => !(i.added_by === by && i.dish_id === replaced));
  if (kept.length && current.restaurant_id !== restaurant.id)
    throw new AppError('DIFFERENT_RESTAURANT', `The cart already has items from ${getRestaurant(current.restaurant_id!).name}. One order can only come from one restaurant. Ask the user, then pass start_new_cart: true to empty the cart first.`);

  const next = mode === 'set' || replaced === dish.id ? quantity : quantity + (own?.quantity ?? 0);
  if (next > config.maxQuantity) throw new AppError('TOO_MANY', `At most ${config.maxQuantity} of one dish per order.`);
  const total = totalOf(others.map((i) => ({ dish: getDish(i.dish_id), quantity: i.quantity }))) + dish.price * next;
  if (guest && maxTotal !== null && total > maxTotal)
    throw new AppError('OVER_LIMIT', `That would take the order over ${user.name}'s ₹${maxTotal} limit. Pick something cheaper, or ask ${user.name} to raise it.`);
  if (maxTotal !== null && total > maxTotal)
    throw new AppError('OVER_LIMIT', `That would make the total ₹${total}, over the ₹${maxTotal} limit set for this order. Not added. Offer something cheaper, or ask the user for a new limit.`, { total, max_total: maxTotal });

  transaction(() => {
    if (replaced) run('DELETE FROM cart_items WHERE cart_id = ? AND dish_id = ? AND added_by = ?', cart.id, replaced, by);
    run('UPDATE carts SET restaurant_id = ? WHERE id = ?', restaurant.id, cart.id);
    run(`INSERT INTO cart_items VALUES (?,?,?,?) ON CONFLICT (cart_id, dish_id, added_by) DO UPDATE SET quantity = excluded.quantity`,
      cart.id, dish.id, next, by);
  });
  return announce(user);
}

/** Empties the cart and forgets the limits that were set only for it. Profile limits always stay. */
export function clearCart(user: User) {
  const cart = activeCart(user.id);
  transaction(() => {
    run('DELETE FROM cart_items WHERE cart_id = ?', cart.id);
    run(`UPDATE carts SET restaurant_id = NULL, avoid_allergens = '[]', extra_diet = NULL, max_total = NULL, share_code = NULL WHERE id = ?`, cart.id);
  });
  return announce(user);
}

function announce(user: User) {
  const view = viewCart(user);
  publish(user.id, { type: 'cart', data: view });
  return view;
}

export function shareCart(user: User) {
  const cart = activeCart(user.id);
  if (!itemRows(cart.id).length) throw new AppError('EMPTY_CART', 'Add one dish first, so friends know which restaurant you picked.');
  const code = cart.share_code ?? randomBytes(9).toString('base64url');
  run('UPDATE carts SET share_code = ? WHERE id = ?', code, cart.id);
  return code;
}
export function cartByShareCode(code: string) {
  const cart = get<CartRow>(`SELECT * FROM carts WHERE share_code = ? AND status = 'active'`, code);
  if (!cart?.restaurant_id) throw new AppError('LINK_EXPIRED', 'This group order has already been placed or cancelled. Ask your friend for a new link.', {}, 404);
  return cart;
}

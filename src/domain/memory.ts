import { all } from '../db.js';
import { CITIES, type User } from './types.js';
import { searchRestaurants } from './catalogue.js';

/** What this user orders again and again. Cancelled orders don't count. */
export function usuals(user: User) {
  return all<{ dish_id: string; dish: string; restaurant_id: string; restaurant: string; times: number }>(
    `SELECT i.dish_id, i.name AS dish, r.id AS restaurant_id, r.name AS restaurant, count(DISTINCT o.id) AS times
     FROM orders o JOIN order_items i ON i.order_id = o.id JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = ? AND o.status <> 'CANCELLED' AND i.added_by = '' AND r.city = ?
     GROUP BY i.dish_id ORDER BY times DESC, max(o.placed_at) DESC LIMIT 3`, user.id, user.city);
}

export const istHour = (now = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(now));

const SLOTS = [
  { from: 5, name: 'Breakfast', cuisines: ['South Indian', 'Healthy'] },
  { from: 11, name: 'Lunch', cuisines: ['North Indian', 'Biryani', 'South Indian', 'Healthy'] },
  { from: 16, name: 'Evening snack', cuisines: ['Street Food', 'Healthy'] },
  { from: 19, name: 'Dinner', cuisines: ['Biryani', 'North Indian', 'Chinese', 'Seafood', 'South Indian'] },
  { from: 23, name: 'Late night', cuisines: ['Desserts', 'Street Food', 'Biryani'] },
];

/** Up to three dishes that suit the hour. They come from the same guarded search, so they are always safe. */
export function suggestions(user: User, hour = istHour()) {
  const slot = SLOTS.findLast((s) => hour >= s.from) ?? SLOTS.at(-1)!;
  const picks = slot.cuisines.flatMap((cuisine) => {
    const top = searchRestaurants(user, { cuisine, limit: 1, max_price: user.budget }).results[0];
    const dish = top?.top_dishes[0];
    return top && dish ? [{ dish: dish.name, dish_id: dish.dish_id, restaurant: top.name, price: dish.price, eta_minutes: dish.eta_minutes, veg_type: dish.veg_type }] : [];
  });
  return { slot: slot.name, picks: picks.slice(0, 3), usuals: usuals(user), cities: Object.keys(CITIES) };
}

import { all, get } from '../db.js';
import { AppError } from '../errors.js';
import { travelMinutes } from './geo.js';
import { checkDish, limitsFor, normaliseAllergens } from './guardrails.js';
import type { Diet, Dish, Restaurant, User } from './types.js';

type RestaurantRow = Omit<Restaurant, 'is_open'> & { is_open: number };
type DishRow = Omit<Dish, 'jain_friendly' | 'allergens'> & { jain_friendly: number; allergens: string };

// `description` is deliberately never selected. It is untrusted restaurant text (some of it is prompt
// injection), so it stops at the database. Assistants get a sentence we build from structured columns.
const COLUMNS = 'id,name,city,cuisine,lat,lng,rating,open_hours,is_open,price_band';
const toRestaurant = (r: RestaurantRow): Restaurant => ({ ...r, is_open: r.is_open === 1 });
const toDish = (d: DishRow): Dish => ({ ...d, jain_friendly: d.jain_friendly === 1, allergens: JSON.parse(d.allergens) });

export function getRestaurant(id: string) {
  const row = get<RestaurantRow>(`SELECT ${COLUMNS} FROM restaurants WHERE id = ?`, id.trim().toUpperCase());
  if (!row) throw new AppError('RESTAURANT_NOT_FOUND', `There is no restaurant ${id}.`, {}, 404);
  return toRestaurant(row);
}
export function getDish(id: string) {
  const row = get<DishRow>('SELECT * FROM dishes WHERE id = ?', id.trim().toUpperCase());
  if (!row) throw new AppError('DISH_NOT_FOUND', `There is no dish ${id}.`, {}, 404);
  return toDish(row);
}

export const restaurantSummary = (r: Restaurant) => ({
  restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, is_open: r.is_open,
  open_hours: r.open_hours, price_band: r.price_band, description: `${r.cuisine} restaurant in ${r.city}`,
});
export const dishSummary = (d: Dish, travel: number) => ({
  dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
  spice_level: d.spice_level, allergens: d.allergens, rating: d.rating, eta_minutes: d.prep_minutes + travel,
});

const STOP_WORDS = new Set(('a an the some something any anything food foods dish dishes meal order get give me i want need please for from of with and or '
  + 'in to near nearby restaurant good best nice tasty spicy mild light lunch dinner breakfast snack cheap').split(' '));

/** Lower-case words with a trailing plural "s" removed, so "biryanis" finds "Biryani". */
export const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
  .filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));

export interface SearchFilters {
  query?: string; cuisine?: string; diet?: Diet; exclude_allergens?: string[]; min_spice?: number; max_spice?: number;
  max_price?: number; min_rating?: number; max_eta_minutes?: number;
  sort_by?: 'best' | 'rating' | 'price' | 'eta'; limit?: number;
}

export function searchRestaurants(user: User, f: SearchFilters) {
  const limits = limitsFor(user, { diet: f.diet, allergens: normaliseAllergens(f.exclude_allergens ?? []) });
  const restaurants = all<RestaurantRow>(`SELECT ${COLUMNS} FROM restaurants WHERE city = ?`, user.city).map(toRestaurant);
  const cuisines = [...new Set(restaurants.map((r) => r.cuisine))].sort();
  const byId = new Map(restaurants.map((r) => [r.id, { r, travel: travelMinutes(user, r) }]));
  let rows = all<DishRow>('SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = ?', user.city)
    .map((row) => { const d = toDish(row); return { d, ...byId.get(d.restaurant_id)! }; });

  const notes: string[] = [];
  if (f.cuisine) {
    const wanted = words(f.cuisine);
    rows = rows.filter(({ r }) => wanted.every((w) => words(r.cuisine).includes(w)));
    if (!rows.length) notes.push(`No ${f.cuisine} restaurants in ${user.city}.`);
  }

  // A query must match one dish completely, or one restaurant name completely.
  const terms = words(f.query ?? '').filter((w) => !STOP_WORDS.has(w));
  let match: 'all' | 'exact' | 'partial' | 'none' = 'all';
  if (terms.length && rows.length) {
    const scored = rows.map((row) => {
      const dishWords = words(`${row.d.name} ${row.r.cuisine}`);
      const nameWords = words(row.r.name);
      return { row, hits: Math.max(terms.filter((t) => dishWords.includes(t)).length, terms.filter((t) => nameWords.includes(t)).length) };
    });
    const best = Math.max(...scored.map((s) => s.hits));
    match = best === terms.length ? 'exact' : best > 0 ? 'partial' : 'none';
    rows = best > 0 ? scored.filter((s) => s.hits === best).map((s) => s.row) : [];
    if (match !== 'exact') notes.push(`Nothing in ${user.city} fully matches "${f.query}".${match === 'partial' ? ' These are only the closest matches; say so to the user.' : ''}`);
  }

  // Count why things were removed, so the assistant can explain itself instead of guessing.
  const removed = { closed: 0, allergen: 0, diet: 0, price: 0, spice: 0, rating: 0, eta: 0 };
  const closed = new Map<string, Restaurant>();
  const kept = rows.filter(({ d, r, travel }) => {
    const verdict = checkDish(d, limits);
    if (!r.is_open) { closed.set(r.id, r); removed.closed++; return false; }
    if (!verdict.ok) { removed[verdict.code === 'ALLERGEN_BLOCKED' ? 'allergen' : 'diet']++; return false; }
    if (f.max_price !== undefined && d.price > f.max_price) { removed.price++; return false; }
    if ((f.min_spice !== undefined && d.spice_level < f.min_spice) || (f.max_spice !== undefined && d.spice_level > f.max_spice)) { removed.spice++; return false; }
    if (f.min_rating !== undefined && r.rating < f.min_rating) { removed.rating++; return false; }
    if (f.max_eta_minutes !== undefined && d.prep_minutes + travel > f.max_eta_minutes) { removed.eta++; return false; }
    return true;
  });
  if (rows.length && !kept.length) notes.push('Matches exist, but every one was removed by a filter or by the user\'s diet and allergens. See filtered_out.');

  type Row = (typeof kept)[number];
  const cost: Record<NonNullable<SearchFilters['sort_by']>, (x: Row) => number> = {
    best: ({ d, r, travel }) => -(d.rating * 2 + r.rating) + (d.prep_minutes + travel) / 20,
    rating: ({ d }) => -d.rating,
    price: ({ d }) => d.price,
    eta: ({ d, travel }) => d.prep_minutes + travel,
  };
  const rank = cost[f.sort_by ?? 'best'];
  const groups = new Map<string, Row[]>();
  for (const row of kept.sort((a, b) => rank(a) - rank(b))) groups.set(row.r.id, [...(groups.get(row.r.id) ?? []), row]);

  return {
    city: user.city,
    match,
    results: [...groups.values()].slice(0, f.limit ?? 5).map((group) => ({
      ...restaurantSummary(group[0]!.r),
      eta_minutes: Math.min(...group.map((x) => x.d.prep_minutes + x.travel)),
      matching_dish_count: group.length,
      top_dishes: group.slice(0, 4).map((x) => dishSummary(x.d, x.travel)),
    })),
    total_matching_restaurants: groups.size,
  //  closed_matches: [...closed.values()].slice(0, 5).map((r) => ({ restaurant_id: r.id, name: r.name })),
     closed_matches: match === 'partial' ? [] : [...closed.values()].slice(0, 5).map((r) => ({ restaurant_id: r.id, name: r.name })),
    filtered_out: removed,
    available_cuisines: cuisines,
    applied_limits: limits,
    notes,
  };
}

export function getMenu(user: User, restaurantId: string, f: { diet?: Diet; exclude_allergens?: string[] } = {}) {
  const r = getRestaurant(restaurantId);
  const limits = limitsFor(user, { diet: f.diet, allergens: normaliseAllergens(f.exclude_allergens ?? []) });
  const travel = travelMinutes(user, r);
  const dishes = all<DishRow>('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id', r.id).map(toDish);
  const safe: ReturnType<typeof dishSummary>[] = [];
  const blocked: { dish_id: string; name: string; reason: string }[] = [];
  for (const d of dishes) {
    const verdict = checkDish(d, limits);
    if (verdict.ok) safe.push(dishSummary(d, travel));
    else blocked.push({ dish_id: d.id, name: d.name, reason: verdict.reason });
  }
  return { restaurant: restaurantSummary(r), delivers_to_user: r.city === user.city, dishes: safe, blocked_dishes: blocked };
}

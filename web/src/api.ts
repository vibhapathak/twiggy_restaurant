export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export interface User { name: string; email: string | null; city: string; address: string; diet: Diet; allergens: string[]; budget: number }
export interface CartItem { dish_id: string; name: string; quantity: number; unit_price?: number; line_total: number; veg_type: string; spice_level: number; added_by: string | null }
export interface Cart { restaurant: { name: string } | null; items: CartItem[]; total: number; eta_minutes: number | null; max_total: number | null; warnings: string[] }
export interface Order { order_id: string; status: string; restaurant: { name: string }; total: number; can_cancel: boolean; items: { name: string; quantity: number }[] }
export interface Dish { dish_id: string; name: string; price: number; veg_type: string; spice_level: number; allergens: string[]; eta_minutes: number }
export interface Suggestions { slot: string; picks: { dish: string; dish_id: string; restaurant: string; price: number; veg_type: string }[]; usuals: { dish: string; restaurant: string; times: number }[] }
export interface Group { host: string; restaurant: { name: string }; dishes: Dish[]; cart: { items: CartItem[]; total: number; max_total: number | null } }

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];
export const DIET_LABELS: Record<Diet, string> = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Everything' };
export const label = (s: string) => { const t = s.replaceAll('_', ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new Error('Can\'t reach Twiggy. Check your connection and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message ?? 'Something went wrong. Try again.');
  return data;
}

/** POST + server-sent events, which EventSource can't do. */
export async function streamChat(message: string, onEvent: (event: any) => void) {
  const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }) });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error?.message ?? 'Genie didn\'t answer. Try again.');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    for (const line of lines) if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)));
  }
}

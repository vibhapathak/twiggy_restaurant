/**
 * The safety rules. Pure functions, no model involved.
 * Search, cart, preview and place_order all call checkDish, so no route skips it.
 */
import type { Diet, Dish, User } from './types.js';

export const KNOWN_ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];

/** Everyday and Hinglish words mapped to the dataset's allergen tags. */
export const ALLERGEN_WORDS: Record<string, string[]> = {
  peanut: ['peanut'], groundnut: ['peanut'], moongphali: ['peanut'], mungfali: ['peanut'],
  nut: ['peanut', 'tree_nut'], 'tree nut': ['tree_nut'], cashew: ['tree_nut'], kaju: ['tree_nut'],
  almond: ['tree_nut'], badam: ['tree_nut'], walnut: ['tree_nut'], pistachio: ['tree_nut'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], doodh: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'], maida: ['gluten'],
  soy: ['soy'], soya: ['soy'], egg: ['egg'], anda: ['egg'],
  shellfish: ['shellfish'], prawn: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'], lobster: ['shellfish'],
};

/** "Tree Nuts" -> ["tree_nut"]. An unknown allergen is kept, so the user can be told we can't check it. */
export function normaliseAllergens(input: string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const word = raw.toLowerCase().replace(/[_-]+/g, ' ').trim().slice(0, 40);
    if (!word) continue;
    const mapped = ALLERGEN_WORDS[word] ?? ALLERGEN_WORDS[word.replace(/s$/, '')];
    if (mapped) mapped.forEach((a) => out.add(a));
    else out.add(word.replace(/ /g, '_'));
  }
  return [...out];
}

export const unverifiable = (allergens: string[]) => allergens.filter((a) => !KNOWN_ALLERGENS.includes(a));

/** Every diet in the list must allow the dish, so a request can tighten the profile but never loosen it. */
export interface Limits { diets: Diet[]; allergens: string[] }

export function limitsFor(user: User, extra: { diet?: Diet | null; allergens?: string[] } = {}): Limits {
  return {
    diets: [...new Set([user.diet, ...(extra.diet ? [extra.diet] : [])])],
    allergens: [...new Set([...user.allergens, ...(extra.allergens ?? [])])],
  };
}

export function dietAllows(diet: Diet, dish: Dish) {
  switch (diet) {
    case 'veg': return dish.veg_type === 'veg';
    case 'jain': return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'eggetarian': return dish.veg_type !== 'nonveg';
    case 'nonveg': return true;
  }
}

export type Verdict = { ok: true } | { ok: false; code: 'ALLERGEN_BLOCKED' | 'DIET_BLOCKED'; reason: string };

export function checkDish(dish: Dish, limits: Limits): Verdict {
  const hits = dish.allergens.filter((a) => limits.allergens.includes(a));
  if (hits.length)
    return { ok: false, code: 'ALLERGEN_BLOCKED', reason: `${dish.name} contains ${hits.join(' and ').replace(/_/g, ' ')}` };
  const broken = limits.diets.find((diet) => !dietAllows(diet, dish));
  if (broken) {
    const kind = dish.veg_type === 'veg' ? 'not Jain-friendly' : dish.veg_type === 'egg' ? 'made with egg' : 'non-vegetarian';
    return { ok: false, code: 'DIET_BLOCKED', reason: `${dish.name} is ${kind}, which breaks a ${broken} diet` };
  }
  return { ok: true };
}

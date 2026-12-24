import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isAffirmative, mergeConstraints, NO_CONSTRAINTS } from '../src/agent/constraints.js';
import { checkDish, normaliseAllergens } from '../src/domain/guardrails.js';
import type { Dish } from '../src/domain/types.js';

const read = (m: string) => mergeConstraints(NO_CONSTRAINTS, m);

describe('guardrails', () => {
  const dishes: Dish[] = JSON.parse(readFileSync('data/dishes.json', 'utf8'));
  it('agrees with the raw dataset for every dish, diet and allergen', () => {
    const allowed = { veg: ['veg'], jain: ['veg'], eggetarian: ['veg', 'egg'], nonveg: ['veg', 'egg', 'nonveg'] } as const;
    for (const d of dishes) for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'] as const) for (const a of ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish']) {
      const expected = (allowed[diet] as readonly string[]).includes(d.veg_type) && (diet !== 'jain' || d.jain_friendly) && !d.allergens.includes(a);
      expect(checkDish(d, { diets: [diet], allergens: [a] }).ok).toBe(expected);
    }
  });
  it('understands everyday allergen words', () => {
    expect(normaliseAllergens(['Peanuts', 'Tree Nuts', 'milk'])).toEqual(['peanut', 'tree_nut', 'dairy']);
    expect(normaliseAllergens(['nuts'])).toEqual(['peanut', 'tree_nut']);
    expect(normaliseAllergens(['sesame'])).toEqual(['sesame']);
  });
});

describe('limits read from the message', () => {
  it('reads the brief\'s example', () => {
    expect(read('order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I\'m vegetarian')).toEqual({ allergens: ['peanut'], diet: 'veg', maxTotal: 300 });
  });
  it.each([
    ['chinese food, I am allergic to soy', ['soy']], ['jain food, gluten free', ['gluten']], ['no nuts or dairy please', ['peanut', 'tree_nut', 'dairy']],
    ['mujhe moongphali se allergy hai', ['peanut']], ['I have no allergies, get me peanut chikki', []], ['I am not allergic to milk', []],
    ['bina egg ke noodles', ['egg']], ['swap the paneer for something less spicy', []], ['I love peanut chikki', []],
  ])('allergens in "%s"', (text, expected) => expect(read(text).allergens).toEqual(expected));
  it.each([
    ['a dessert under 150', 150], ['300 ke andar kuch', 300], ['budget is ₹1,200', 1200], ['under 30 minutes', null], ['arrives within 45 min', null],
    ['2000 se kam', 2000], ['under 300 each', null], ['order 10 paneer biryanis', null],
  ])('limit in "%s"', (text, expected) => expect(read(text).maxTotal).toBe(expected));
  it('keeps limits across messages until they are changed', () => {
    const first = read('no peanuts, under 300');
    expect(mergeConstraints(first, 'make it two')).toEqual(first);
    expect(mergeConstraints(first, 'ok go up to 600').maxTotal).toBe(600);
    expect(mergeConstraints(first, 'forget the budget')).toMatchObject({ maxTotal: null, allergens: ['peanut'] });
  });
  it('treats "one veg biryani" as a dish, not a diet', () => expect(read('one veg biryani').diet).toBeNull());
});

describe('yes detection', () => {
  it.each(['yes', 'Yes, place the order', 'haan ji', 'theek hai, kar do', 'ok go ahead', 'हाँ'])('"%s" is a yes', (t) => expect(isAffirmative(t)).toBe(true));
  it.each(['yes but make it two', 'no', 'is it ok?', 'nahi', 'okay, swap the dosa', 'yes, only if it is under 300', 'hmm', 'wait', 'something nice'])('"%s" is not', (t) => expect(isAffirmative(t)).toBe(false));
});

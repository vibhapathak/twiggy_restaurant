/**
 * Reads hard limits and yes/no answers out of the user's own words, without the model.
 * The agent adds these limits to every tool call, so a forgetful or tricked model can't drop them.
 */
import { ALLERGEN_WORDS, normaliseAllergens } from '../domain/guardrails.js';
import type { Diet } from '../domain/types.js';

export interface Constraints { allergens: string[]; diet: Diet | null; maxTotal: number | null }
export const NO_CONSTRAINTS: Constraints = { allergens: [], diet: null, maxTotal: null };

const ALL = Object.keys(ALLERGEN_WORDS).sort((a, b) => b.length - a.length).map((w) => w.replace(' ', '[ _-]?')).join('|');
// "no prawns" may be about taste, but "no peanuts / dairy / gluten" is always worth enforcing.
const TAGS = 'peanut|groundnut|moongphali|mungfali|tree[ _-]?nut|nut|dairy|milk|lactose|gluten|wheat|soya?|egg|shellfish';
const list = (w: string) => `(?:${w})s?(?:\\s*(?:,|/|&|\\bor\\b|\\band\\b)\\s*(?:no\\s+)?(?:${w})s?)*`;
const AVOID = [
  new RegExp(`\\b(?:no|without|avoid|skip|bina|minus|free of|don'?t (?:eat|have|want)|can'?t (?:eat|have))\\s+(?:any\\s+)?(${list(TAGS)})\\b`, 'g'),
  new RegExp(`\\b(${TAGS})s?[ -]free\\b`, 'g'),
  new RegExp(`\\b(${list(TAGS)})\\s+(?:nahi|nahin|mat)\\b`, 'g'),
];
const find = (text: string, source: string) => [...text.matchAll(new RegExp(`\\b(?:${source})s?\\b`, 'g'))].map((m) => m[0]);

function allergensIn(text: string) {
  const found: string[] = [];
  for (const clause of text.split(/[.;!?\n]|\bbut\b/)) {
    if (/allerg|intoleran/.test(clause) && !/\b(?:not|no|never|without)\b[^,]{0,12}(?:allerg|intoleran)/.test(clause)) found.push(...find(clause, ALL));
    for (const pattern of AVOID) for (const m of clause.matchAll(pattern)) found.push(...find(m[1]!, TAGS));
  }
  return normaliseAllergens(found);
}

function dietIn(text: string): Diet | null {
  if (/\bjain\b/.test(text)) return 'jain';
  if (/\beggetarian\b/.test(text)) return 'eggetarian';
  // Only a statement about the person. "One veg biryani" is a dish, not a diet.
  if (/\b(?:i'?m|i am|we'?re|we are|main|mein|hum)\s+(?:an?\s+)?(?:pure\s+|strictly\s+)?veg(?:etarian)?\b/.test(text)) return 'veg';
  if (/\b(?:only|pure|strictly)\s+veg(?:etarian)?\b|\bveg(?:etarian)?\s+only\b/.test(text)) return 'veg';
  return null;
}

/** undefined: nothing said. null: the user lifted the limit. */
function maxTotalIn(text: string): number | null | undefined {
  if (/\b(?:no|ignore|forget|remove)\s+(?:the\s+|my\s+)?(?:budget|limit|price limit)|\b(?:go|going) over\b|over (?:the |my )?(?:budget|limit|that) is (?:fine|ok)|(?:budget|limit|price).{0,12}(?:doesn'?t|does not) matter/.test(text)) return null;
  const amount = '(?:₹|rs\\.?|inr)?\\s*(\\d{1,2},\\d{3}|\\d{2,5})(?![\\d,]*\\s*(?:min|m\\b|hour|hr|km|kcal|cal|%|people|each|per|a piece))(?!\\d)';
  const m = text.match(new RegExp(`(?:under|below|within|less than|not more than|max(?:imum)?(?: of)?|up ?to|budget(?: is| of|:)?|limit(?: is| of| to|:)?)\\s*${amount}`))
    ?? text.match(new RegExp(`${amount}\\s*(?:rupees|rs)?\\s*(?:ke andar|se kam|tak\\b|or less|max\\b)`));
  const value = m && Number(m[1]!.replace(',', ''));
  return value && value >= 50 ? value : undefined;
}

export function mergeConstraints(before: Constraints, message: string): Constraints {
  const text = message.toLowerCase().replace(/’/g, "'");
  const maxTotal = maxTotalIn(text);
  return {
    allergens: [...new Set([...before.allergens, ...allergensIn(text)])],
    diet: dietIn(text) ?? before.diet,
    maxTotal: maxTotal === undefined ? before.maxTotal : maxTotal,
  };
}

/** A clear yes, and nothing else. "Yes, but make it two" is an edit, so it needs a new preview. */
export function isAffirmative(message: string) {
  const text = message.toLowerCase().replace(/’/g, "'").trim();
  if (text.split(/\s+/).length > 12 || text.includes('?')) return false;
  if (/\b(?:no|nope|not|don'?t|nahi|nahin|mat|but|instead|change|swap|replace|remove|add|make it|wait|cancel|stop|ruko?|what|how|why|if|under|only)\b|नहीं|मत|रुको/.test(text)) return false;
  return /\b(?:yes|yeah|yep|yup|ya|ok|okay|sure|confirm|confirmed|go ahead|place (?:it|the order|order|my order)|order it|do it|haa?n|haa?nji|ji|the+k hai|thik hai|kar ?do|bilkul|proceed)\b|हाँ|हां|जी|ठीक है|कर दो/.test(text);
}

export const asksToCancel = (message: string) => /\bcancel|\bstop (?:the|my) order|\bradd\b|nahi chahiye|रद्द|कैंसल/i.test(message);

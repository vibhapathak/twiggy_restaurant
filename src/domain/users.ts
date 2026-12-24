import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { get, run } from '../db.js';
import { AppError } from '../errors.js';
import { distanceKm } from './geo.js';
import { normaliseAllergens } from './guardrails.js';
import { CITIES, type Diet, type User } from './types.js';

type UserRow = Omit<User, 'allergens'> & { allergens: string; password_hash: string | null };
const toUser = ({ password_hash: _hidden, allergens, ...row }: UserRow): User => ({ ...row, allergens: JSON.parse(allergens) });

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
}
function passwordMatches(password: string, stored: string) {
  const [salt = '', hash = ''] = stored.split(':');
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}
const DUMMY_HASH = hashPassword('nobody');

export interface ProfileInput {
  name?: string; city?: string; address?: string; diet?: Diet; allergens?: string[]; budget?: number;
  lat?: number; lng?: number;
}

function resolveCity(input: string) {
  const alias: Record<string, string> = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai' };
  const wanted = input.trim().toLowerCase();
  const city = Object.keys(CITIES).find((c) => c.toLowerCase() === wanted) ?? alias[wanted];
  if (!city) throw new AppError('UNKNOWN_CITY', `Twiggy delivers in ${Object.keys(CITIES).join(', ')}.`);
  return city;
}

/** Without a pinned location we use the city centre. A pin must be near the chosen city. */
function resolveLocation(city: string, lat?: number, lng?: number) {
  const centre = CITIES[city]!;
  if (lat === undefined || lng === undefined) return centre;
  if (distanceKm(centre, { lat, lng }) > 40) throw new AppError('OUTSIDE_CITY', `That location is not in ${city}.`);
  return { lat, lng };
}

export function createUser(profile: ProfileInput & { city: string; diet: Diet }, login?: { email: string; password: string }): User {
  const email = login?.email.trim().toLowerCase() ?? null;
  if (email && get('SELECT 1 FROM users WHERE email = ?', email))
    throw new AppError('EMAIL_TAKEN', 'An account with this email already exists. Log in instead.', {}, 409);
  const city = resolveCity(profile.city);
  const { lat, lng } = resolveLocation(city, profile.lat, profile.lng);
  const id = randomUUID();
  run('INSERT INTO users VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', id, email, login ? hashPassword(login.password) : null,
    profile.name?.trim() || 'Twiggy user', city, profile.address?.trim() || `${city} city centre`, lat, lng,
    profile.diet, JSON.stringify(normaliseAllergens(profile.allergens ?? [])), profile.budget ?? 500, Date.now());
  return getUser(id)!;
}

export function getUser(id: string) {
  const row = get<UserRow>('SELECT id,email,password_hash,name,city,address,lat,lng,diet,allergens,budget FROM users WHERE id = ?', id);
  return row && toUser(row);
}

export function updateProfile(user: User, patch: ProfileInput) {
  const city = patch.city ? resolveCity(patch.city) : user.city;
  const moved = city !== user.city || patch.lat !== undefined;
  const { lat, lng } = moved ? resolveLocation(city, patch.lat, patch.lng) : user;
  run('UPDATE users SET name=?, city=?, address=?, lat=?, lng=?, diet=?, allergens=?, budget=? WHERE id=?',
    patch.name?.trim() || user.name, city, patch.address?.trim() || user.address, lat, lng, patch.diet ?? user.diet,
    JSON.stringify(patch.allergens ? normaliseAllergens(patch.allergens) : user.allergens), patch.budget ?? user.budget, user.id);
  return getUser(user.id)!;
}

export function login(email: string, password: string) {
  const row = get<{ id: string; password_hash: string | null }>('SELECT id, password_hash FROM users WHERE email = ?', email.trim().toLowerCase());
  // Hash even when the email is unknown, so response time doesn't reveal which emails exist.
  const ok = passwordMatches(password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) throw new AppError('BAD_LOGIN', 'Email or password is wrong.', {}, 401);
  return getUser(row.id)!;
}

/** We store only a hash, so a leaked database does not leak working tokens. */
export function issueToken(userId: string, kind: 'session' | 'mcp' | 'eval', days: number) {
  const token = `twg_${randomBytes(32).toString('base64url')}`;
  run('INSERT INTO tokens VALUES (?,?,?,?)', sha256(token), userId, kind, Date.now() + days * 86_400_000);
  return token;
}
export function userForToken(token: string) {
  const row = get<{ user_id: string }>('SELECT user_id FROM tokens WHERE token_hash = ? AND expires_at > ?', sha256(token), Date.now());
  return row && getUser(row.user_id);
}
export const revokeToken = (token: string) => void run('DELETE FROM tokens WHERE token_hash = ?', sha256(token));

export function seedDemoUsers() {
  const demos = [
    { email: 'veg@twiggy.demo', name: 'Asha', city: 'Bengaluru', address: '12 Church Street, Bengaluru', diet: 'veg' as const, allergens: ['peanut'] },
    { email: 'nonveg@twiggy.demo', name: 'Kabir', city: 'Mumbai', address: '4 Linking Road, Mumbai', diet: 'nonveg' as const, allergens: [] },
  ];
  for (const { email, ...profile } of demos)
    if (!get('SELECT 1 FROM users WHERE email = ?', email)) createUser(profile, { email, password: 'genie-demo-2026' });
}

import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const num = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) ? value : fallback;
};

export const config = {
  port: num('PORT', 8787),
  dbPath: process.env.DB_PATH ?? 'storage/twiggy.db',
  secureCookies: process.env.NODE_ENV === 'production',

  gemini: {
    apiKey: process.env.GEMINI_API_KEY ?? '',
    model: process.env.GEMINI_MODEL ?? 'gemini-3.8-flash',
    fallbackModel: process.env.GEMINI_FALLBACK_MODEL ?? '',
    baseUrl: process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta',
    //thinkingLevel: process.env.GEMINI_THINKING_LEVEL ?? 'low',
    thinkingLevel: process.env.GEMINI_THINKING_LEVEL ?? ((process.env.GEMINI_MODEL ?? '').startsWith('gemini-2') ? '' : 'low'),
  },

  /** Orders above this need a second, separate confirmation. */
  highValueRupees: 2000,
  confirmationTtlMs: num('CONFIRMATION_TTL_SECONDS', 600) * 1000,
  maxQuantity: 20,
  /** 1 = a full delivery takes about 2 minutes 20 seconds. Higher is faster. */
  simSpeed: num('SIM_SPEED', 1),
  /** Protects the Gemini bill, because /api/eval/token is public. */
  chatTurnsPerDay: num('CHAT_TURNS_PER_DAY', 1500),
};

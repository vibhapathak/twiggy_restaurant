import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], testTimeout: 20_000, env: { DB_PATH: ':memory:', GEMINI_API_KEY: 'test', SIM_SPEED: '40', GEMINI_THINKING_LEVEL: 'low' } },
});

/**
 * tests/e2e/tier5-comprehensive/vitest.e2e.config.ts
 *
 * Standalone Vitest configuration for the Tier 5 + Category V E2E suite.
 * Deliberately does NOT import root vite.config.ts (avoiding TTS auto-spawn & dist closeBundle plugins)
 * and matches ONLY `tests/e2e/tier5-comprehensive/**\/*.e2e.ts` so root `npx vitest run` never picks up E2E tests.
 */

/// <reference types="vitest" />
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../..');

export default defineConfig({
  root: repoRoot,
  plugins: [react() as unknown as never],
  test: {
    environment: 'node',
    include: ['tests/e2e/tier5-comprehensive/**/*.e2e.ts'],
    testTimeout: 180_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
    sequence: {
      concurrent: false,
    },
  },
});

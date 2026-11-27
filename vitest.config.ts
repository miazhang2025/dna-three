import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    // Parity tests load a ~49 MB DNA and run thousands of evaluations.
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});

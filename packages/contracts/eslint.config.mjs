import base from '../../eslint.config.mjs';

// Hardhat writes artifacts/ and cache/ (types for the tests come from artifacts/*.d.ts).
export default [
  { ignores: ['artifacts/**', 'cache/**', 'scripts/**'] },
  ...base,
  {
    // node:test's describe/it return promises the runner itself awaits.
    files: ['test/**/*.ts'],
    rules: { '@typescript-eslint/no-floating-promises': 'off' },
  },
];

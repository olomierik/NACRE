import globals from 'globals';
import base from '../../eslint.config.mjs';

export default [
  ...base,
  { ignores: ['.next/**', 'next-env.d.ts'] },
  {
    files: ['**/*.tsx', 'components/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
];

import nextVitals from 'eslint-config-next/core-web-vitals';
import globals from 'globals';
import { base } from '../../eslint.config.mjs';

const config = [
  ...nextVitals,
  ...base,
  {
    languageOptions: { globals: { ...globals.browser } },
  },
];

export default config;

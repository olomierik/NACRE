import nextVitals from 'eslint-config-next/core-web-vitals';
import globals from 'globals';
import { base } from '../../eslint.config.mjs';

const config = [
  ...nextVitals,
  ...base,
  {
    languageOptions: { globals: { ...globals.browser } },
    // Lets the Next plugin find the app when ESLint runs from the repo root (pre-commit).
    settings: { next: { rootDir: import.meta.dirname } },
  },
];

export default config;

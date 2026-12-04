import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import { base } from '../../eslint.config.mjs';

const config = [
  { ignores: ['.expo/**', '.expo-export/**', 'android/**', 'ios/**'] },
  ...base,
  reactHooks.configs.flat['recommended-latest'],
  { languageOptions: { globals: { ...globals.browser } } },
];

export default config;

import { getRandomValues } from 'expo-crypto';
import { installRandom, missingGlobals } from './lib/runtime';

installRandom(globalThis, getRandomValues);
const missing = missingGlobals(globalThis);
if (missing.length > 0) {
  throw new Error(`This device's JavaScript runtime lacks ${missing.join(', ')}.`);
}

/**
 * What the wallet code needs from the JavaScript runtime. React Native's engine (Hermes)
 * provides TextEncoder and TextDecoder; Expo's own runtime builds on them
 * (expo@58.1.1 src/winter/TextDecoderStream.ts). It has no WebCrypto, so
 * crypto.getRandomValues comes from expo-crypto (the OS's secure random generator).
 * If anything is missing the app refuses to start rather than create weak keys.
 */
type RandomFill = <T extends Uint8Array | Uint16Array | Uint32Array>(array: T) => T;

interface RuntimeGlobals {
  crypto?: { getRandomValues?: unknown };
  TextEncoder?: unknown;
  TextDecoder?: unknown;
}

export function installRandom(target: RuntimeGlobals, getRandomValues: RandomFill): void {
  if (typeof target.crypto?.getRandomValues === 'function') return;
  const crypto = target.crypto ?? {};
  Object.defineProperty(crypto, 'getRandomValues', {
    value: getRandomValues,
    configurable: false,
    writable: false,
  });
  target.crypto = crypto;
}

/** Names of required globals that are missing (empty when the runtime is usable). */
export function missingGlobals(target: RuntimeGlobals): string[] {
  const missing: string[] = [];
  if (typeof target.crypto?.getRandomValues !== 'function') missing.push('crypto.getRandomValues');
  if (typeof target.TextEncoder !== 'function') missing.push('TextEncoder');
  if (typeof target.TextDecoder !== 'function') missing.push('TextDecoder');
  return missing;
}

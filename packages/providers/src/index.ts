import { openAICompatAdapter } from './openai-compat.js';
import type { AdapterKind, ProviderAdapter } from './types.js';

export * from './errors.js';
export { buildBody, openAICompatAdapter } from './openai-compat.js';
export * from './types.js';

const ADAPTERS: Partial<Record<AdapterKind, ProviderAdapter>> = {
  openai_compat: openAICompatAdapter,
};

/** The adapter for a provider's API format. Anthropic and Gemini arrive in M3b. */
export function getAdapter(kind: AdapterKind): ProviderAdapter | null {
  return ADAPTERS[kind] ?? null;
}

import { anthropicAdapter } from './anthropic.js';
import { geminiAdapter } from './gemini.js';
import { openAICompatAdapter } from './openai-compat.js';
import type { AdapterKind, ProviderAdapter } from './types.js';

export * from './errors.js';
export { buildGeminiBody, decodeCallId, encodeCallId, geminiAdapter } from './gemini.js';
export { anthropicAdapter, buildClaudeBody, JSON_OBJECT_INSTRUCTION } from './anthropic.js';
export { canonicalChunk, canonicalCompletion, canonicalUsage } from './canonical.js';
export { buildBody, openAICompatAdapter } from './openai-compat.js';
export * from './types.js';

const ADAPTERS: Partial<Record<AdapterKind, ProviderAdapter>> = {
  openai_compat: openAICompatAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
};

/** The adapter for a provider's API format. */
export function getAdapter(kind: AdapterKind): ProviderAdapter | null {
  return ADAPTERS[kind] ?? null;
}

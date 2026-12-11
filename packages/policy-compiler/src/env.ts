/**
 * Picks a provider from environment variables, so deployments switch LLMs without code
 * changes:
 *
 *   POLICY_LLM_PROVIDER = anthropic | openai | xai | local | heuristic
 *   POLICY_LLM_MODEL    = model id (required for openai, xai and local)
 *   POLICY_LLM_BASE_URL = override the API base URL (OpenAI-compatible providers)
 *   ANTHROPIC_API_KEY / OPENAI_API_KEY / XAI_API_KEY / POLICY_LLM_API_KEY
 *
 * With no POLICY_LLM_PROVIDER: Anthropic if ANTHROPIC_API_KEY is set, otherwise the
 * offline heuristic parser.
 */
import { AnthropicProvider } from './providers/anthropic.js';
import { HeuristicProvider } from './providers/heuristic.js';
import { localProvider, openAIProvider, xaiProvider } from './providers/openai-compatible.js';
import type { LLMProvider } from './providers/types.js';

export const PROVIDER_NAMES = ['anthropic', 'openai', 'xai', 'local', 'heuristic'] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

type Env = Record<string, string | undefined>;

export function providerFromEnv(env: Env = process.env): LLMProvider {
  const name = (
    env.POLICY_LLM_PROVIDER ?? (env.ANTHROPIC_API_KEY ? 'anthropic' : 'heuristic')
  ).toLowerCase();
  const model = env.POLICY_LLM_MODEL?.trim() || undefined;
  const baseUrl = env.POLICY_LLM_BASE_URL?.trim() || undefined;
  const key = (specific: string | undefined) => specific ?? env.POLICY_LLM_API_KEY;
  const need = (what: string, v: string | undefined): string => {
    if (!v) throw new Error(`POLICY_LLM_PROVIDER=${name} needs ${what}`);
    return v;
  };

  switch (name) {
    case 'anthropic': {
      const apiKey = key(env.ANTHROPIC_API_KEY);
      return new AnthropicProvider({ ...(apiKey ? { apiKey } : {}), ...(model ? { model } : {}) });
    }
    case 'openai':
      return openAIProvider({
        apiKey: need('OPENAI_API_KEY', key(env.OPENAI_API_KEY)),
        model: need('POLICY_LLM_MODEL', model),
        ...(baseUrl ? { baseUrl } : {}),
      });
    case 'xai':
    case 'grok':
      return xaiProvider({
        apiKey: need('XAI_API_KEY', key(env.XAI_API_KEY)),
        model: need('POLICY_LLM_MODEL', model),
        ...(baseUrl ? { baseUrl } : {}),
      });
    case 'local': {
      const apiKey = env.POLICY_LLM_API_KEY;
      return localProvider({
        model: need('POLICY_LLM_MODEL', model),
        ...(baseUrl ? { baseUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
      });
    }
    case 'heuristic':
      return new HeuristicProvider();
    default:
      throw new Error(
        `Unknown POLICY_LLM_PROVIDER "${name}" (expected ${PROVIDER_NAMES.join(', ')})`,
      );
  }
}

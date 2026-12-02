import type { FastifyBaseLogger } from 'fastify';

/**
 * Outbound notifications to account owners. Supabase sends auth emails; product emails
 * (like this) need a transactional email provider — until one is chosen, notifications
 * are written to the log (never including secrets).
 */
export interface Notifier {
  providerKeyInvalid(input: {
    email: string;
    accountId: string;
    providerName: string;
    last4: string;
  }): Promise<void>;
}

export function logNotifier(log: FastifyBaseLogger): Notifier {
  return {
    providerKeyInvalid({ email, accountId, providerName, last4 }) {
      log.warn(
        { notification: 'provider_key_invalid', to: email, accountId, providerName, last4 },
        `notify: ${providerName} key …${last4} was rejected`,
      );
      return Promise.resolve();
    },
  };
}

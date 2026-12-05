import type { FastifyBaseLogger } from 'fastify';
import type { EmailSender } from './email.js';

/**
 * Outbound notifications to account owners. Supabase sends auth emails; product emails go
 * through `EmailSender` (Resend) when RESEND_API_KEY is set, otherwise they are only
 * written to the log. Never includes secrets: keys appear as their last 4 characters,
 * payout addresses are public.
 *
 * Notifications never fail the request that triggered them: send errors are logged.
 */
export interface Notifier {
  providerKeyInvalid(input: {
    email: string;
    accountId: string;
    credentialId: string;
    providerName: string;
    last4: string;
  }): Promise<void>;
  payoutAddressChanged(input: {
    email: string;
    minerId: string;
    displayName: string;
    from: string | null;
    to: string | null;
    changedAt: Date;
    /** Payouts to the new address wait until then (PAYOUT_ADDRESS_HOLD_HOURS). */
    holdUntil: Date | null;
  }): Promise<void>;
  /** A GPU listing's paid time ends soon (M19). */
  listingFeeDue(input: {
    email: string;
    listingId: string;
    modelSlug: string;
    paidThrough: Date;
  }): Promise<void>;
}

export interface Rendered {
  subject: string;
  text: string;
  idempotencyKey: string;
}

const utc = (d: Date): string => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export function renderProviderKeyInvalid(
  input: Parameters<Notifier['providerKeyInvalid']>[0],
  webOrigin: string,
): Rendered {
  return {
    subject: `Your ${input.providerName} key was rejected`,
    text: [
      `${input.providerName} rejected the key ending in …${input.last4} that you saved in Erica CFO Labs.`,
      '',
      'Requests that need this key will fail until you replace it or test it again. We do not',
      'switch to a paid platform key without your say.',
      '',
      `Update it here: ${webOrigin}/dashboard/provider-keys`,
    ].join('\n'),
    idempotencyKey: `provider-key-invalid/${input.credentialId}/${Date.now()}`,
  };
}

export function renderPayoutAddressChanged(
  input: Parameters<Notifier['payoutAddressChanged']>[0],
  webOrigin: string,
): Rendered {
  const lines = [
    `The payout address for your miner "${input.displayName}" was changed on ${utc(input.changedAt)}.`,
    '',
    `Old address: ${input.from ?? '(none)'}`,
    `New address: ${input.to ?? '(removed)'}`,
    '',
  ];
  if (input.to && input.holdUntil) {
    lines.push(
      `For your safety, no payout goes to the new address before ${utc(input.holdUntil)}.`,
      '',
    );
  } else if (!input.to) {
    lines.push('Payouts are paused until you set an address.', '');
  }
  lines.push(
    "If you didn't make this change, sign in now, set your own address again and reply to",
    'this email. Changing the address restarts the hold, so nothing is sent in the meantime.',
    '',
    `Miner console: ${webOrigin}/dashboard/miner`,
  );
  return {
    subject: 'Your payout address was changed',
    text: lines.join('\n'),
    idempotencyKey: `payout-address-changed/${input.minerId}/${input.changedAt.getTime()}`,
  };
}

export function renderListingFeeDue(
  input: Parameters<Notifier['listingFeeDue']>[0],
  webOrigin: string,
): Rendered {
  return {
    subject: 'Your GPU listing needs its monthly fee',
    text: [
      `Your marketplace listing for ${input.modelSlug} is paid until ${utc(input.paidThrough)}.`,
      '',
      'After that it stops getting requests until the next month is paid. Pay the listing fee',
      'from the miner console; it takes a few minutes to settle on Robinhood Chain.',
      '',
      `Miner console: ${webOrigin}/dashboard/miner`,
    ].join('\n'),
    idempotencyKey: `listing-fee-due/${input.listingId}/${String(input.paidThrough.getTime())}`,
  };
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
    payoutAddressChanged({ email, minerId, to }) {
      log.warn(
        { notification: 'payout_address_changed', to: email, minerId, address: to },
        'notify: payout address changed',
      );
      return Promise.resolve();
    },
    listingFeeDue({ email, listingId, paidThrough }) {
      log.info(
        { notification: 'listing_fee_due', to: email, listingId, paidThrough },
        'notify: listing fee due',
      );
      return Promise.resolve();
    },
  };
}

/** Sends real emails; on failure it logs (without the message body) and carries on. */
export function emailNotifier(
  sender: EmailSender,
  log: FastifyBaseLogger,
  webOrigin: string,
): Notifier {
  const origin = webOrigin.replace(/\/$/, '');
  async function deliver(kind: string, to: string, msg: Rendered): Promise<void> {
    try {
      await sender.send({ to, ...msg });
      log.info({ notification: kind }, 'notify: email sent');
    } catch (e) {
      log.error(
        { notification: kind, err: e instanceof Error ? e.message : 'unknown' },
        'notify: email failed',
      );
    }
  }
  return {
    providerKeyInvalid: (input) =>
      deliver('provider_key_invalid', input.email, renderProviderKeyInvalid(input, origin)),
    payoutAddressChanged: (input) =>
      deliver('payout_address_changed', input.email, renderPayoutAddressChanged(input, origin)),
    listingFeeDue: (input) =>
      deliver('listing_fee_due', input.email, renderListingFeeDue(input, origin)),
  };
}

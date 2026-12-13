/**
 * Alert channels: AetherPay events as short human messages for Slack, Discord and Telegram.
 * The channel target (a Slack/Discord incoming-webhook URL, or a Telegram bot token and chat
 * id) is a secret: stored encrypted, never shown again after saving.
 */
import { BRAND } from './brand.js';
import type { WebhookEventType } from './webhooks.js';

export const ALERT_FORMATS = ['slack', 'discord', 'telegram'] as const;
export type AlertFormat = (typeof ALERT_FORMATS)[number];

/** Events worth waking someone up for; the default selection for a new channel. */
export const DEFAULT_ALERT_EVENTS: readonly WebhookEventType[] = [
  'approval.requested',
  'guarantee.breached',
  'guarantee.under_bonded',
  'dispute.raised',
  'payment.denied',
  'agent.paused',
];

export type AlertTarget = { url: string } | { token: string; chatId: string };

const SLACK = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{10,200}$/;
const DISCORD =
  /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{20,200}$/;
const TG_TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/;
const TG_CHAT = /^-?\d{3,20}$|^@[A-Za-z0-9_]{5,40}$/;

/** Validates what the user pasted; returns the target and a redacted label, or an error. */
export function parseAlertTarget(
  format: AlertFormat,
  input: { url?: string; token?: string; chatId?: string },
): { target: AlertTarget; label: string } | { error: string } {
  if (format === 'telegram') {
    const token = (input.token ?? '').trim();
    const chatId = (input.chatId ?? '').trim();
    if (!TG_TOKEN.test(token)) return { error: 'That does not look like a Telegram bot token.' };
    if (!TG_CHAT.test(chatId)) return { error: 'Chat id is a number (or @channelname).' };
    return { target: { token, chatId }, label: `Telegram chat ${chatId}` };
  }
  const url = (input.url ?? '').trim();
  const re = format === 'slack' ? SLACK : DISCORD;
  if (!re.test(url)) {
    return {
      error:
        format === 'slack'
          ? 'Paste a Slack incoming-webhook URL (https://hooks.slack.com/services/…).'
          : 'Paste a Discord webhook URL (https://discord.com/api/webhooks/…).',
    };
  }
  return {
    target: { url },
    label: `${format === 'slack' ? 'Slack' : 'Discord'} webhook …${url.slice(-4)}`,
  };
}

function str(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

/** One-line description of an event, for people. */
export function alertText(type: string, data: Record<string, unknown>, deskUrl: string): string {
  const vault = str(data.vaultName) ? `vault "${str(data.vaultName)}"` : 'a vault';
  const usd = str(data.usd) ? `$${str(data.usd)}` : '';
  let line: string;
  switch (type) {
    case 'approval.requested':
      line = `Approval needed: ${usd || 'a payment'} to ${str(data.host)} from ${vault}.`;
      break;
    case 'guarantee.breached':
      line = `Guarantee broken: ${str(data.guaranteeName) || str(data.guaranteeId)} missed ${str(data.breaches) || 'its promise'} in epoch ${str(data.epoch)}${usd ? `; ${usd} owed to buyers` : ''}.`;
      break;
    case 'guarantee.under_bonded':
      line = `Bond below its floor: ${str(data.guaranteeName) || str(data.guaranteeId)} holds $${str(data.bondUsd)}, minimum $${str(data.minBondUsd)}. The bonded badge is off until it is topped up.`;
      break;
    case 'dispute.raised':
      line = `Dispute raised on ${str(data.guaranteeName) || str(data.guaranteeId)}, epoch ${str(data.epoch)}: payouts wait for the arbitrator.`;
      break;
    case 'dispute.resolved':
      line = `Dispute on ${str(data.guaranteeName) || str(data.guaranteeId)}, epoch ${str(data.epoch)} resolved: ${str(data.outcome)}.`;
      break;
    case 'payout.claimable':
      line = `Payout ready: ${usd} from ${str(data.guaranteeName) || str(data.guaranteeId)}, epoch ${str(data.epoch)}.`;
      break;
    case 'payment.denied':
      line = `Payment blocked${usd ? ` (${usd})` : ''}${str(data.host) ? ` to ${str(data.host)}` : ''}: ${str(data.reason) || str(data.denyCode)}`;
      break;
    case 'payment.authorized':
      line = `Payment approved${usd ? ` (${usd})` : ''}${str(data.host) ? ` to ${str(data.host)}` : ''}.`;
      break;
    case 'agent.paused':
      line = `Agent ${str(data.agentName) || str(data.agentId)} was paused.`;
      break;
    case 'agent.resumed':
      line = `Agent ${str(data.agentName) || str(data.agentId)} was resumed.`;
      break;
    case 'webhook.test':
      line = `Test alert from ${BRAND}: this channel works.`;
      break;
    default:
      line = `${BRAND} event: ${type}`;
  }
  return `${line}\n${deskUrl}`;
}

/** The HTTP request that delivers `text` to a channel. */
export function alertRequest(
  format: AlertFormat,
  target: AlertTarget,
  text: string,
): { url: string; body: string } {
  if (format === 'telegram') {
    if (!('token' in target)) throw new Error('Alert target does not match its format');
    return {
      url: `https://api.telegram.org/bot${target.token}/sendMessage`,
      body: JSON.stringify({ chat_id: target.chatId, text, disable_web_page_preview: true }),
    };
  }
  if (!('url' in target)) throw new Error('Alert target does not match its format');
  return {
    url: target.url,
    body: JSON.stringify(format === 'slack' ? { text } : { content: text.slice(0, 1900) }),
  };
}

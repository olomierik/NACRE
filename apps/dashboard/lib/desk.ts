/**
 * Desk sections inside a project, in sidebar order. Plain data (no 'use client'), so server
 * pages such as /go/[section] can read it; the sidebar adds the icons. "desk" is what a vault
 * owner or API provider uses day to day; "dev" is the developer console (keys, webhooks, policies…).
 */
export const DESK_SECTIONS = [
  { key: '', href: '', label: 'Overview', group: 'desk' },
  { key: 'vaults', href: '/vaults', label: 'Vaults', group: 'desk' },
  { key: 'guarantees', href: '/guarantees', label: 'Guarantees', group: 'desk' },
  { key: 'connect', href: '/connect', label: 'Connect Claude', group: 'desk' },
  { key: 'skills', href: '/skills', label: 'Skills I sell', group: 'desk' },
  { key: 'transactions', href: '/transactions', label: 'Activity', group: 'desk' },
  { key: 'approvals', href: '/approvals', label: 'Approvals', group: 'desk' },
  { key: 'alerts', href: '/alerts', label: 'Alerts', group: 'desk' },
  { key: 'plan', href: '/plan', label: 'Plan', group: 'desk' },
  { key: 'agents', href: '/agents', label: 'Agents', group: 'dev' },
  { key: 'keys', href: '/keys', label: 'API keys', group: 'dev' },
  { key: 'policies', href: '/policies', label: 'Policies', group: 'dev' },
  { key: 'webhooks', href: '/webhooks', label: 'Webhooks', group: 'dev' },
  { key: 'listings', href: '/listings', label: 'Marketplace listing', group: 'dev' },
  { key: 'facilitators', href: '/facilitators', label: 'Facilitators', group: 'dev' },
  { key: 'settings', href: '/settings', label: 'Settings', group: 'dev' },
] as const;

export type DeskKey = (typeof DESK_SECTIONS)[number]['key'];

export function isDeskKey(key: string): key is DeskKey {
  return DESK_SECTIONS.some((d) => d.key === key);
}

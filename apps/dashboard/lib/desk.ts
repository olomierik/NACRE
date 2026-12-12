/**
 * Desk sections inside a project, in sidebar order. Plain data (no 'use client'), so server
 * pages such as /go/[section] can read it; the sidebar adds the icons.
 */
export const DESK_SECTIONS = [
  { key: '', href: '', label: 'Overview' },
  { key: 'vaults', href: '/vaults', label: 'Vaults' },
  { key: 'agents', href: '/agents', label: 'Agents' },
  { key: 'transactions', href: '/transactions', label: 'Transactions' },
  { key: 'approvals', href: '/approvals', label: 'Approvals' },
  { key: 'policies', href: '/policies', label: 'Policies' },
  { key: 'keys', href: '/keys', label: 'API keys' },
  { key: 'webhooks', href: '/webhooks', label: 'Webhooks' },
  { key: 'facilitators', href: '/facilitators', label: 'Facilitators' },
  { key: 'settings', href: '/settings', label: 'Settings' },
] as const;

export type DeskKey = (typeof DESK_SECTIONS)[number]['key'];

export function isDeskKey(key: string): key is DeskKey {
  return DESK_SECTIONS.some((d) => d.key === key);
}

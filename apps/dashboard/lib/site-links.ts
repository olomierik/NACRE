interface SiteLink {
  label: string;
  href: string;
  text: string;
}
type SiteMenu = { label: string; href: string } | { label: string; links: SiteLink[] };

/** The public pages' top menu. The footer shows the same links in columns. */
export const SITE_MENUS: SiteMenu[] = [
  {
    label: 'Products',
    links: [
      { label: 'Skills marketplace', href: '/skills', text: 'AI skills with public test results' },
      { label: 'Claude connector', href: '/go/connect', text: 'One link gives Claude every skill' },
      { label: 'Spending limits', href: '/go/vaults', text: 'Caps your AI agents cannot raise' },
      { label: 'API marketplace', href: '/services', text: 'APIs an agent can pay per call' },
      { label: 'Bonded APIs', href: '/guarantees', text: 'APIs backed by money. Testnet pilot' },
    ],
  },
  {
    label: 'Build',
    links: [
      { label: 'Sell a skill', href: '/go/skills', text: 'Keep 85% of every paid use' },
      { label: 'List an API', href: '/go/listings', text: 'Get found by paying agents' },
      { label: 'Developers', href: '/developers', text: 'Connector, MCP server and REST API' },
    ],
  },
  { label: 'Pricing', href: '/pricing' },
  {
    label: 'More',
    links: [
      { label: 'Agent leaderboard', href: '/leaderboard', text: 'Public records of real agents' },
      { label: 'Stats', href: '/stats', text: 'Usage, counted in the open' },
      { label: 'Status', href: '/status', text: 'Is everything working right now?' },
      { label: 'Payouts', href: '/payouts', text: 'Money owed by a bonded API' },
    ],
  },
];

/**
 * Public incident log for /status, newest first. Add an entry for anything users could
 * notice (an outage, wrong data, a failed deploy), with what happened and what was fixed.
 */
export interface Incident {
  date: string;
  title: string;
  summary: string;
}

export const INCIDENTS: readonly Incident[] = [
  {
    date: '2026-12-12',
    title: 'Desk links returned an error page',
    summary:
      'The sidebar links that open a section of your desk (/go/vaults and others) failed for every visitor because a server page imported data from a browser-only module. Fixed the same day; no data was affected.',
  },
];

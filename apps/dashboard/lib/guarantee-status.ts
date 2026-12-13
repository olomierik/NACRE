export const STATUS_TONE = {
  DRAFT: 'neutral',
  ACTIVE: 'good',
  UNDER_BONDED: 'critical',
  PAUSED: 'warning',
} as const;

export const STATUS_TEXT = {
  DRAFT: 'Draft',
  ACTIVE: 'Bonded',
  UNDER_BONDED: 'Under-bonded',
  PAUSED: 'Paused',
} as const;

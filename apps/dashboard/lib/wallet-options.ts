/** Public settings (they ship in the page), kept apart so server pages can read them too. */
const PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? '';

export const WALLETCONNECT_PROJECT_ID = PROJECT_ID;
/** Whether phone wallets can connect. */
export const PHONE_WALLETS = /^[0-9a-f]{32}$/.test(PROJECT_ID);
/** Whether people can sign in with Google or an email. */
export const PRIVY = Boolean(process.env.NEXT_PUBLIC_PRIVY_APP_ID);

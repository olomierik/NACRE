/**
 * Logos for markets and price chains, shown next to each asset.
 *
 * - Coins: CoinGecko's image CDN, URLs taken from its /coins/markets API
 *   (https://docs.coingecko.com/reference/coins-markets).
 * - Stock tokens and the Robinhood Chain mark: Financial Modeling Prep's public company
 *   logo images (https://financialmodelingprep.com/image-stock/<TICKER>.png); each one was
 *   checked by eye, including the private companies ANT (Anthropic) and SPCX (SpaceX).
 * The dashboard serves them through its image proxy, so visitors do not call these hosts.
 */
import { ARBITRUM_CHAIN_ID, MARKET_SEEDS, ROBINHOOD_CHAIN_ID } from './markets.js';

const CG = 'https://coin-images.coingecko.com/coins/images';

const COIN_LOGOS: Readonly<Record<string, string>> = {
  BTC: `${CG}/1/large/bitcoin.png`,
  ETH: `${CG}/279/large/ethereum.png`,
  LINK: `${CG}/877/large/Chainlink_Logo_500.png`,
  ENA: `${CG}/36530/large/ethena.png`,
  SOL: `${CG}/4128/large/solana.png`,
  XRP: `${CG}/44/large/xrp-symbol-white-128.png`,
  BNB: `${CG}/825/large/bnb-icon2_2x.png`,
  ADA: `${CG}/975/large/cardano.png`,
  AVAX: `${CG}/12559/large/Avalanche_Circle_RedWhite_Trans.png`,
  DOT: `${CG}/12171/large/polkadot.jpg`,
  LTC: `${CG}/2/large/litecoin.png`,
  UNI: `${CG}/12504/large/uniswap-logo.png`,
  AAVE: `${CG}/12645/large/aave-token-round.png`,
  NEAR: `${CG}/10365/large/near.jpg`,
  ATOM: `${CG}/1481/large/cosmos_hub.png`,
  SUI: `${CG}/26375/large/sui-ocean-square.png`,
  TON: `${CG}/17980/large/Gram_Circular_Badge.png`,
};

const stockLogo = (ticker: string) => `https://financialmodelingprep.com/image-stock/${ticker}.png`;

export interface PriceChainInfo {
  id: number;
  name: string;
  logo: string;
  explorer: string;
}

export const PRICE_CHAINS: Readonly<Record<number, PriceChainInfo>> = {
  [ROBINHOOD_CHAIN_ID]: {
    id: ROBINHOOD_CHAIN_ID,
    name: 'Robinhood Chain',
    logo: stockLogo('HOOD'),
    explorer: 'https://explorer.mainnet.chain.robinhood.com',
  },
  [ARBITRUM_CHAIN_ID]: {
    id: ARBITRUM_CHAIN_ID,
    name: 'Arbitrum One',
    logo: `${CG}/16547/large/arb.jpg`,
    explorer: 'https://arbiscan.io',
  },
};

/** Hosts the logo URLs live on (for the dashboard's image proxy allow-list). */
export const LOGO_HOSTS = ['coin-images.coingecko.com', 'financialmodelingprep.com'] as const;

/** The logo for a market symbol, or null if we have none. */
export function marketLogo(symbol: string): string | null {
  const m = MARKET_SEEDS.find((s) => s.symbol === symbol);
  if (!m) return null;
  return m.kind === 'crypto' ? (COIN_LOGOS[symbol] ?? null) : stockLogo(symbol);
}
